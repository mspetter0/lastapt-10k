#!/usr/bin/env python3
"""
최후의 아파트 1만 · 로컬 서버 (표준 라이브러리만 사용)

  python3 server/local_server.py            # http://localhost:8081
  python3 server/local_server.py --port 9000

- 정적 파일: 이 저장소 루트(index.html, admin.html, assets/...)
- API: POST /api  {"action": "...", ...}
- 저장: server/data.json  (JSON 파일 1개, 원자적 쓰기)
- 관리자 비밀번호: server/config.json 의 adminKey (또는 환경변수 LASTAPT_ADMIN_KEY)
"""
import json
import os
import random
import re
import secrets
import sys
import threading
import uuid
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER_DIR = os.path.join(ROOT, 'server')
DATA_PATH = os.environ.get('LASTAPT_DATA', os.path.join(SERVER_DIR, 'data.json'))
CONFIG_PATH = os.environ.get('LASTAPT_CONFIG', os.path.join(SERVER_DIR, 'config.json'))

DONGS = list('ABCDEFGHIJ')
FLOORS = 100
UNITS_PER_FLOOR = 10
HANDLE_RE = re.compile(r'^@[a-z0-9._]{2,30}$')

MESSAGES = {
    'UNIT_TAKEN': '이미 신청·입주된 호수입니다. 다른 창문을 골라 주세요.',
    'HANDLE_TAKEN': '이미 이 아이디로 신청된 세대가 있습니다. 「내 입주권」에서 확인해 주세요.',
    'INVALID_HANDLE': '인스타그램 아이디를 확인해 주세요. @ 포함 영문·숫자·._ 2~30자입니다.',
    'INVALID_ROLE': '아파트 역할을 2~60자로 적어 주세요.',
    'INVALID_UNIT': '존재하지 않는 호수입니다.',
    'NOT_FOUND': '해당 아이디로 신청된 입주권이 없습니다.',
    'ADMIN_DENIED': '관리자 비밀번호가 맞지 않습니다.',
    'IP_LIMIT': '같은 인터넷에서 최근 24시간 신청이 너무 많았습니다. 24시간 뒤에 다시 시도해 주세요.',
    'NETWORK': '저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.',
}

_lock = threading.Lock()


class ApiError(Exception):
    def __init__(self, code, message=None):
        super().__init__(message or MESSAGES.get(code, code))
        self.code = code
        self.message = message or MESSAGES.get(code, code)


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def load_config():
    cfg = {'adminKey': 'lastapt1010', 'port': 8081}
    try:
        with open(CONFIG_PATH, 'r', encoding='utf-8') as f:
            cfg.update(json.load(f))
    except FileNotFoundError:
        pass
    env_key = os.environ.get('LASTAPT_ADMIN_KEY')
    if env_key:
        cfg['adminKey'] = env_key
    return cfg


def load_db():
    try:
        with open(DATA_PATH, 'r', encoding='utf-8') as f:
            db = json.load(f)
        db.setdefault('units', [])
        db.setdefault('seq', 0)
        db.setdefault('apply_attempts', [])
        return db
    except (FileNotFoundError, json.JSONDecodeError):
        return {'seq': 0, 'units': [], 'apply_attempts': []}


def save_db(db):
    os.makedirs(os.path.dirname(DATA_PATH), exist_ok=True)
    tmp = DATA_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(db, f, ensure_ascii=False, indent=1)
    os.replace(tmp, DATA_PATH)


def normalize_handle(raw):
    h = re.sub(r'\s+', '', str(raw or '').strip().lower())
    if not h:
        return ''
    if not h.startswith('@'):
        h = '@' + h
    return h


def normalize_role(raw):
    return re.sub(r'\s+', ' ', str(raw or '')).strip()


def grade_of(floor):
    # 저장용 등급 — 기존 units.grade(ROYAL/MIDDLE/BASE) 스키마·데이터 호환용.
    # 화면 표시는 프런트엔드 DB.tierOf(floor) 4단계(ROYAL/HIGH/MIDDLE/LOW)가 담당한다.
    if floor >= 90:
        return 'ROYAL'
    if floor >= 50:
        return 'MIDDLE'
    return 'BASE'


def validate_application(payload):
    try:
        dong = str(payload.get('dong', '')).strip().upper()
        floor = int(payload.get('floor'))
        unit = int(payload.get('unit'))
    except (TypeError, ValueError):
        raise ApiError('INVALID_UNIT')
    if dong not in DONGS or not (1 <= floor <= FLOORS) or not (1 <= unit <= UNITS_PER_FLOOR):
        raise ApiError('INVALID_UNIT')
    handle = normalize_handle(payload.get('handle'))
    if not HANDLE_RE.match(handle):
        raise ApiError('INVALID_HANDLE')
    role = normalize_role(payload.get('role'))
    if not (2 <= len(role) <= 60):
        raise ApiError('INVALID_ROLE')
    return {
        'dong': dong, 'floor': floor, 'unit': unit,
        'unit_code': '%s-%d-%d' % (dong, floor, unit),
        'grade': grade_of(floor),
        'handle': handle, 'role': role,
    }


def dong_counts(units):
    """동별 살아있는 세대(PENDING+CONFIRMED) 수 — 관리자 랜덤 배정 화면용."""
    counts = {d: 0 for d in DONGS}
    for u in units:
        if u.get('status') in ('PENDING', 'CONFIRMED') and u.get('dong') in counts:
            counts[u['dong']] += 1
    return counts


def normalize_assignment(payload):
    """관리자 대리 배정 입력값 정리·검증 (db.js 의 normalizeAssignment 와 같은 규칙)."""
    handle = normalize_handle(payload.get('handle'))
    if not HANDLE_RE.match(handle):
        raise ApiError('INVALID_HANDLE')
    role = normalize_role(payload.get('role'))
    if not (2 <= len(role) <= 60):
        raise ApiError('INVALID_ROLE')
    status = str(payload.get('status') or 'CONFIRMED').strip().upper()
    if status not in ('PENDING', 'CONFIRMED'):
        raise ApiError('INVALID_STATUS')
    dong = str(payload.get('dong') or '').strip().upper()
    if dong and dong not in DONGS:
        raise ApiError('INVALID_DONG')
    try:
        min_floor = int(payload.get('minFloor', 1))
        max_floor = int(payload.get('maxFloor', FLOORS))
    except (TypeError, ValueError):
        raise ApiError('INVALID_FLOOR')
    if not (1 <= min_floor <= max_floor <= FLOORS):
        raise ApiError('INVALID_FLOOR')
    return {'handle': handle, 'role': role, 'status': status, 'dong': dong,
            'min_floor': min_floor, 'max_floor': max_floor}


def normalize_resident_edit(payload):
    """관리자 입주민 정보 수정 입력값 정리·검증 (db.js 의 normalizeResidentEdit 와 같은 규칙)."""
    rid = str(payload.get('id') or '').strip()
    if not rid:
        raise ApiError('NOT_FOUND')
    role = normalize_role(payload.get('role'))
    if not (2 <= len(role) <= 60):
        raise ApiError('INVALID_ROLE')
    code = str(payload.get('unit_code') or '').strip().upper()
    return {'id': rid, 'role': role, 'unit_code': code}


def require_admin(payload, headers):
    key = headers.get('x-admin-key') or payload.get('key') or payload.get('password') or ''
    if not secrets.compare_digest(str(key), str(load_config().get('adminKey', ''))):
        raise ApiError('ADMIN_DENIED')


def active(units):
    return [u for u in units if u.get('status') != 'REVOKED']


def parse_iso(value):
    try:
        return datetime.fromisoformat(str(value).replace('Z', '+00:00'))
    except (TypeError, ValueError):
        return None


def ip_max_per_day():
    """같은 IP에서 최근 24시간 동안 허용할 성공 신청 수. 0 이면 제한 없음.
    config.json 의 applyMaxPerDay → 환경변수 LASTAPT_IP_LIMIT 순서로 적용됩니다."""
    limit = 3
    try:
        limit = int(load_config().get('applyMaxPerDay', 3))
    except (TypeError, ValueError):
        pass
    env = os.environ.get('LASTAPT_IP_LIMIT')
    if env is not None and env != '':
        try:
            limit = int(env)
        except ValueError:
            pass
    return limit


def recent_attempts(db, ip, hours=24):
    cutoff = datetime.now(timezone.utc) - timedelta(hours=hours)
    out = []
    for a in db.get('apply_attempts', []):
        at = parse_iso(a.get('created_at'))
        if at is not None and at > cutoff and a.get('ip') == ip:
            out.append(a)
    return out


def handle_action(action, payload, headers, client_ip=''):
    cfg = load_config()

    if action == 'list':
        with _lock:
            db = load_db()
        return [u for u in db['units'] if u.get('status') != 'REVOKED']

    if action == 'apply':
        v = validate_application(payload)
        limit = ip_max_per_day()
        with _lock:
            db = load_db()
            act = active(db['units'])
            if any(u['unit_code'] == v['unit_code'] for u in act):
                raise ApiError('UNIT_TAKEN')
            if any(u['handle'] == v['handle'] for u in act):
                raise ApiError('HANDLE_TAKEN')
            # 같은 IP 연속 신청 제한 — 최근 24시간 성공 신청 기준
            if client_ip and limit > 0:
                attempts = recent_attempts(db, client_ip)
                if len(attempts) >= limit:
                    raise ApiError('IP_LIMIT')
            rec = {
                'id': 'ap_' + uuid.uuid4().hex[:12],
                'status': 'PENDING',
                'resident_no': None,
                'created_at': now_iso(),
                'confirmed_at': None,
                'revoked_at': None,
            }
            rec.update(v)
            db['units'].append(rec)
            if client_ip:
                # 7일 지난 기록은 정리
                cutoff = datetime.now(timezone.utc) - timedelta(days=7)
                db['apply_attempts'] = [
                    a for a in db.get('apply_attempts', [])
                    if (parse_iso(a.get('created_at')) or datetime.min.replace(tzinfo=timezone.utc)) > cutoff
                ]
                db['apply_attempts'].append({
                    'ip': client_ip, 'handle': v['handle'],
                    'unit_code': v['unit_code'], 'created_at': now_iso(),
                })
            save_db(db)
        return rec

    if action == 'quota':
        limit = ip_max_per_day()
        with _lock:
            db = load_db()
        used = len(recent_attempts(db, client_ip)) if client_ip else None
        remaining = None
        if used is not None and limit > 0:
            remaining = max(0, limit - used)
        return {'ip': client_ip or None, 'limit': limit, 'used': used, 'remaining': remaining}

    if action == 'lookup':
        h = normalize_handle(payload.get('handle'))
        if not HANDLE_RE.match(h):
            raise ApiError('INVALID_HANDLE')
        with _lock:
            db = load_db()
        act = [u for u in db['units'] if u['handle'] == h and u.get('status') != 'REVOKED']
        if act:
            return sorted(act, key=lambda u: u['created_at'])[-1]
        revoked = [u for u in db['units'] if u['handle'] == h]
        if revoked:
            return sorted(revoked, key=lambda u: u['created_at'])[-1]
        raise ApiError('NOT_FOUND')

    if action == 'admin.login':
        require_admin(payload, headers)
        return {'ok': True, 'backend': 'local'}

    if action in ('admin.list', 'admin.pending', 'admin.approved', 'admin.stats'):
        require_admin(payload, headers)
        with _lock:
            db = load_db()
        units = db['units']
        if action == 'admin.stats':
            return {
                'total': len(units),
                'confirmed': sum(1 for u in units if u['status'] == 'CONFIRMED'),
                'pending': sum(1 for u in units if u['status'] == 'PENDING'),
                'revoked': sum(1 for u in units if u['status'] == 'REVOKED'),
            }
        status = payload.get('status') or ('PENDING' if action == 'admin.pending' else 'ALL')
        rows = units if status == 'ALL' else [u for u in units if u['status'] == status]
        return sorted(rows, key=lambda u: u['created_at'], reverse=True)

    if action == 'admin.approve':
        require_admin(payload, headers)
        ids = payload.get('ids') or []
        out = []
        with _lock:
            db = load_db()
            for u in db['units']:
                if u['id'] in ids and u['status'] == 'PENDING':
                    u['status'] = 'CONFIRMED'
                    u['confirmed_at'] = now_iso()
                    db['seq'] = int(db.get('seq', 0)) + 1
                    u['resident_no'] = '10K-%04d' % db['seq']
                    out.append(dict(u))
            save_db(db)
        return out

    if action == 'admin.assign':
        require_admin(payload, headers)
        v = normalize_assignment(payload)
        with _lock:
            db = load_db()
            units = db['units']
            alive = [u for u in units if u.get('status') in ('PENDING', 'CONFIRMED')]
            # 1인 1세대 — 이미 있으면 기존 세대를 그대로 돌려준다.
            for u in alive:
                if u.get('handle') == v['handle']:
                    return {'ok': False, 'code': 'HANDLE_TAKEN', 'existing': dict(u)}
            counts = dong_counts(units)
            if v['dong']:
                dong = v['dong']
            else:
                least = min(counts.values())
                dong = random.choice([d for d, c in counts.items() if c == least])
            taken = {u.get('unit_code') for u in alive}
            free = [
                (f, n)
                for f in range(v['min_floor'], v['max_floor'] + 1)
                for n in range(1, UNITS_PER_FLOOR + 1)
                if '%s-%d-%d' % (dong, f, n) not in taken
            ]
            if not free:
                raise ApiError('NO_UNIT')
            floor, unit_no = random.choice(free)
            rec = {
                'id': 'ap_' + uuid.uuid4().hex[:12],
                'unit_code': '%s-%d-%d' % (dong, floor, unit_no),
                'dong': dong, 'floor': floor, 'unit': unit_no,
                'handle': v['handle'], 'role': v['role'],
                'grade': grade_of(floor), 'status': v['status'],
                'resident_no': None,
                'created_at': now_iso(),
                'confirmed_at': now_iso() if v['status'] == 'CONFIRMED' else None,
                'revoked_at': None,
            }
            if v['status'] == 'CONFIRMED':
                db['seq'] = int(db.get('seq', 0)) + 1
                rec['resident_no'] = '10K-%04d' % db['seq']
            units.append(rec)
            save_db(db)
        return {
            'ok': True, 'unit': rec, 'dong': dong,
            'dong_counts': dong_counts(units),
            'floor_range': [v['min_floor'], v['max_floor']],
        }

    if action == 'admin.update_resident':
        require_admin(payload, headers)
        v = normalize_resident_edit(payload)
        code = v['unit_code']
        with _lock:
            db = load_db()
            units = db['units']
            target = next((u for u in units if u['id'] == v['id']), None)
            if not target:
                raise ApiError('NOT_FOUND')
            if target.get('status') == 'REVOKED':
                raise ApiError('NOT_ACTIVE')
            from_code = target.get('unit_code')
            moved = False
            if code and code != from_code:
                parts = code.split('-')
                if (len(parts) != 3 or parts[0] not in DONGS
                        or not parts[1].isdigit() or not parts[2].isdigit()
                        or not (1 <= int(parts[1]) <= FLOORS)
                        or not (1 <= int(parts[2]) <= UNITS_PER_FLOOR)):
                    raise ApiError('INVALID_UNIT')
                if any(u.get('unit_code') == code and u['id'] != target['id']
                       and u.get('status') in ('PENDING', 'CONFIRMED') for u in units):
                    raise ApiError('UNIT_TAKEN')
                target['unit_code'] = code
                target['dong'] = parts[0]
                target['floor'] = int(parts[1])
                target['unit'] = int(parts[2])
                target['grade'] = grade_of(target['floor'])
                moved = True
            target['role'] = v['role']
            save_db(db)
        return {'ok': True, 'unit': dict(target), 'moved': moved, 'from_unit': from_code}

    if action == 'admin.revoke':
        require_admin(payload, headers)
        ids = payload.get('ids') or []
        mode = payload.get('mode') or 'revoke'
        with _lock:
            db = load_db()
            if mode == 'clear':
                db['units'] = [u for u in db['units'] if u['id'] not in ids]
            else:
                for u in db['units']:
                    if u['id'] in ids and u['status'] != 'REVOKED':
                        u['status'] = 'REVOKED'
                        u['revoked_at'] = now_iso()
            save_db(db)
        return {'ok': True, 'mode': mode, 'count': len(ids)}

    raise ApiError('UNKNOWN', '알 수 없는 action 입니다: %s' % action)


class Handler(SimpleHTTPRequestHandler):
    server_version = 'LastAptLocal/1.0'

    # 로컬 서버는 공개 배포용이 아닙니다. 정적 파일은 아래 경로만 서빙합니다.
    # (server/config.json 같은 비밀 파일이 그대로 내려가지 않도록)
    ALLOWED_PREFIXES = ('/assets/', '/game/characters/')
    ALLOWED_FILES = ('/', '/index.html', '/admin.html', '/robots.txt', '/.nojekyll', '/favicon.ico',
                     '/game', '/game/', '/game/index.html')

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def _is_public_file(self, path):
        if path in self.ALLOWED_FILES:
            return True
        return any(path.startswith(p) for p in self.ALLOWED_PREFIXES)

    def _client_ip(self):
        """로컬 서버(개발·테스트 전용)의 접속 IP. X-Forwarded-For 가 있으면 마지막 홉을 쓴다.
        (운영 Supabase 는 sb-forwarded-for 헤더로 같은 판단을 DB 안에서 합니다.)"""
        xff = self.headers.get('X-Forwarded-For')
        if xff:
            parts = [p.strip() for p in xff.split(',') if p.strip()]
            if parts:
                return parts[-1]
        return self.client_address[0] if self.client_address else ''

    # ---- 공통 ----
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, x-admin-key')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def _json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        path = self.path.split('?')[0]
        if path in ('/api', '/api/health'):
            self._json(200, {'ok': True, 'data': {'backend': 'local', 'units': len(load_db()['units'])}})
            return
        if not self._is_public_file(path):
            self._json(404, {'ok': False, 'error': {'code': 'NOT_FOUND', 'message': 'not found'}})
            return
        return super().do_GET()

    def do_POST(self):
        if self.path.split('?')[0] != '/api':
            self._json(404, {'ok': False, 'error': {'code': 'NOT_FOUND', 'message': 'not found'}})
            return
        try:
            length = int(self.headers.get('Content-Length') or 0)
            raw = self.rfile.read(length) if length else b'{}'
            payload = json.loads(raw.decode('utf-8') or '{}')
        except (ValueError, UnicodeDecodeError):
            self._json(400, {'ok': False, 'error': {'code': 'NETWORK', 'message': 'invalid json'}})
            return
        action = payload.get('action', '')
        try:
            data = handle_action(action, payload, self.headers, self._client_ip())
            self._json(200, {'ok': True, 'data': data})
        except ApiError as e:
            self._json(400, {'ok': False, 'error': {'code': e.code, 'message': e.message}})
        except Exception as e:  # noqa: BLE001 - 로컬 개발 서버
            self._json(500, {'ok': False, 'error': {'code': 'UNKNOWN', 'message': str(e)}})

    def log_message(self, fmt, *args):
        sys.stderr.write('[local] %s - %s\n' % (self.address_string(), fmt % args))


def main():
    cfg = load_config()
    port = int(os.environ.get('PORT') or cfg.get('port') or 8081)
    if '--port' in sys.argv:
        port = int(sys.argv[sys.argv.index('--port') + 1])
    os.makedirs(SERVER_DIR, exist_ok=True)
    httpd = ThreadingHTTPServer(('0.0.0.0', port), Handler)
    print('최후의 아파트 1만 · 로컬 서버')
    print('  http://localhost:%d/' % port)
    print('  관리자: http://localhost:%d/admin.html' % port)
    print('  데이터: %s' % DATA_PATH)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\n종료합니다.')


if __name__ == '__main__':
    main()
