#!/usr/bin/env python3
"""
최후의 아파트 1만 · Supabase 실제 DB 연결 스모크 테스트 (비파괴)

  python3 tests/supabase_smoke.py

하는 일
  1) config.js 에서 읽은 url / anonKey 로 REST 엔드포인트를 직접 두드려 본다.
     - apikey 만 / apikey + Authorization: Bearer 두 방식의 상태 코드를 비교
       (sb_publishable_... 키는 Bearer 로 보내면 401 이 날 수 있음)
  2) Playwright 로 사이트를 띄워 실제 브라우저가 Supabase 에 보내는 헤더를 캡처한다.
     - apikey 헤더 존재, Authorization: Bearer <publishable> 미전송
     - 401 응답 0건 (401 이 나면 db.js 키 처리 문제)
  3) units 테이블·lookup_unit RPC 준비 여부를 판정해 요약 출력.
     (데이터 생성/수정은 하지 않음 — 조회와 입력검증 단계에서 거부되는 호출만.
      실행 전/후 행 수를 비교해 비파괴임을 증명한다. 운영 중 실제 신청이 있어도 통과)
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

_LIBS = '/workspace/.chromedeps/root/usr/lib/x86_64-linux-gnu'
if os.path.isdir(_LIBS):
    os.environ['LD_LIBRARY_PATH'] = _LIBS + (':' + os.environ.get('LD_LIBRARY_PATH', '') if os.environ.get('LD_LIBRARY_PATH') else '')

from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SHOTS = Path(__file__).resolve().parent / 'shots'
SHOTS.mkdir(parents=True, exist_ok=True)

RESULTS = []


def check(name, cond, detail=''):
    ok = bool(cond)
    RESULTS.append((name, ok, detail))
    print(('  PASS  ' if ok else '  FAIL  ') + name + (('  · ' + str(detail)) if detail else ''))
    return ok


def load_config():
    src = (ROOT / 'assets' / 'js' / 'config.js').read_text(encoding='utf-8')
    backend = re.search(r"backend:\s*'([^']*)'", src).group(1)
    url = re.search(r"url:\s*'([^']*)'", src).group(1)
    anon = re.search(r"anonKey:\s*'([^']*)'", src).group(1)
    return backend, url.rstrip('/'), anon


def http(method, url, headers, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace')
    except Exception as e:  # noqa: BLE001
        return 0, str(e)


def probe(base, anon):
    print('\n[1] REST 엔드포인트 직접 확인')
    # 비파괴 증명용 기준선 — 테스트 전 공개 노출 행 수
    s0, b0 = http('GET', base + '/rest/v1/units?select=id', {'apikey': anon})
    try:
        baseline = len(json.loads(b0)) if s0 == 200 else None
    except json.JSONDecodeError:
        baseline = None
    print('   기준선 행 수      →', s0, 'rows=%s' % baseline)
    sel = '/rest/v1/units?select=unit_code,status&limit=5'
    s1, b1 = http('GET', base + sel, {'apikey': anon})
    s2, b2 = http('GET', base + sel, {'apikey': anon, 'Authorization': 'Bearer ' + anon})
    print('   apikey only            →', s1, b1[:160].replace('\n', ' '))
    print('   apikey + Bearer        →', s2, b2[:160].replace('\n', ' '))
    check('apikey 헤더만으로 인증 통과 (401 아님)', s1 != 401, 'status=%s' % s1)
    check('apikey + Bearer 조합도 401 아님', s2 != 401, 'status=%s' % s2)

    table_ok = s1 == 200
    rpc_status, rpc_body = http(
        'POST', base + '/rest/v1/rpc/lookup_unit',
        {'apikey': anon, 'Content-Type': 'application/json'},
        {'p_handle': '@__smoke_nonexistent__'})
    print('   rpc lookup_unit(없는아이디) →', rpc_status, rpc_body[:200].replace('\n', ' '))
    rpc_ok = rpc_status not in (404,) and 'PGRST202' not in rpc_body
    notfound_ok = rpc_status == 400 and 'NOT_FOUND' in rpc_body
    check('lookup_unit RPC 배포됨', rpc_ok, 'status=%s' % rpc_status)
    if rpc_ok:
        check('없는 아이디 → NOT_FOUND (조회만, 테스트 데이터 0건 유지)', notfound_ok,
              'status=%s body=%s' % (rpc_status, rpc_body[:120]))

    # 쓰기 RPC 검증 — 입력 검증 단계에서 거부되는 요청만 보냄 (행 생성 없음)
    def rpc(fn, args):
        return http('POST', base + '/rest/v1/rpc/' + fn,
                    {'apikey': anon, 'Content-Type': 'application/json'}, args)

    s, b = rpc('apply_unit', {'p_dong': 'Z', 'p_floor': 1, 'p_unit': 1,
                              'p_handle': '@__smoke__', 'p_role': '검증'})
    check('apply_unit 입력검증 (없는 동 Z → INVALID_UNIT)', s == 400 and 'INVALID_UNIT' in b, 'status=%s' % s)
    s, b = rpc('apply_unit', {'p_dong': 'A', 'p_floor': 1, 'p_unit': 1,
                              'p_handle': 'x', 'p_role': '검증'})
    check('apply_unit 입력검증 (잘못된 아이디 → INVALID_HANDLE)', s == 400 and 'INVALID_HANDLE' in b, 'status=%s' % s)
    s, b = rpc('admin_stats', {'p_key': '__wrong_key__'})
    check('admin_stats 잘못된 키 → ADMIN_DENIED', s == 400 and 'ADMIN_DENIED' in b, 'status=%s' % s)
    s, b = rpc('admin_list', {'p_key': '__wrong_key__', 'p_status': 'ALL'})
    check('admin_list 잘못된 키 → ADMIN_DENIED', s == 400 and 'ADMIN_DENIED' in b, 'status=%s' % s)

    # 위 호출 뒤에도 행 수가 그대로인지 확인 (비파괴 증명)
    s, b = http('GET', base + '/rest/v1/units?select=id', {'apikey': anon})
    if s == 200 and baseline is not None:
        try:
            after = len(json.loads(b))
            check('테스트가 데이터를 만들지 않음 (전후 행 수 동일)', after == baseline,
                  'before=%s after=%s' % (baseline, after))
        except json.JSONDecodeError:
            check('테스트가 데이터를 만들지 않음 (전후 행 수 동일)', False, b[:80])
    return table_ok, rpc_ok, notfound_ok


def serve(port):
    proc = subprocess.Popen([sys.executable, '-m', 'http.server', str(port), '--bind', '127.0.0.1'],
                            cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(60):
        try:
            with urllib.request.urlopen('http://127.0.0.1:%d/index.html' % port, timeout=0.5):
                return proc
        except Exception:  # noqa: BLE001
            time.sleep(0.15)
    proc.terminate()
    raise RuntimeError('static server did not start')


def browser_check(base_url, sb_host):
    print('\n[2] 브라우저(Playwright) 실제 요청 확인')
    seen = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--no-sandbox'])
        ctx = browser.new_context(viewport={'width': 390, 'height': 844})
        page = ctx.new_page()

        def on_request(req):
            if sb_host in req.url:
                seen.append((req.method, req.url, dict(req.headers)))

        page.on('request', on_request)
        page.goto(base_url + '/index.html', wait_until='domcontentloaded')
        page.wait_for_function("document.body.dataset.ready === '1'", timeout=20000)
        page.wait_for_timeout(600)
        backend = page.evaluate('window.DB && window.DB.backend')
        adapter = page.evaluate('window.DB && window.DB.adapterId')
        toast = page.locator('#toast').inner_text() if page.locator('#toast').count() else ''
        cells = page.locator('button.unit').count()
        # 기본 구간(로열 90~100F) 110칸 → 저층(1~49F)으로 전환해 재렌더도 확인
        page.click('button.zone-btn[data-zone="low"]')
        page.wait_for_timeout(300)
        cells_low = page.locator('button.unit').count()
        page.screenshot(path=str(SHOTS / 'supabase-index-390.png'))

        # 관리자 콘솔도 같은 백엔드로 뜨는지 (틀린 비밀번호 → 거부 문구)
        admin = ctx.new_page()
        admin.goto(base_url + '/admin.html', wait_until='domcontentloaded')
        admin.wait_for_function("document.body.dataset.ready === '1'", timeout=20000)
        admin_ready = admin.evaluate("window.DB && window.DB.backend")
        gate_visible = admin.locator('input[type="password"]').count() > 0
        if gate_visible:
            admin.fill('input[type="password"]', 'definitely-wrong-key')
            admin.keyboard.press('Enter')
            admin.wait_for_timeout(1500)
        admin_text = admin.inner_text('body')
        admin.screenshot(path=str(SHOTS / 'supabase-admin-390.png'))

        # db.js 어댑터를 직접 호출해 오류 코드까지 확인
        res = page.evaluate("""async () => {
          const out = {};
          try { const u = await DB.listUnits(); out.list = {ok: true, n: u.length}; }
          catch (e) { out.list = {ok: false, code: e.code, msg: DB.errorMessage(e)}; }
          try { await DB.lookup('@__smoke_nonexistent__'); out.lookup = {ok: true}; }
          catch (e) { out.lookup = {ok: false, code: e.code, msg: DB.errorMessage(e)}; }
          return out;
        }""")
        ctx.close()
        browser.close()

    print('   backend/adapter :', backend, '/', adapter)
    print('   toast           :', toast.strip()[:120])
    print('   DB.listUnits    :', json.dumps(res['list'], ensure_ascii=False))
    print('   DB.lookup       :', json.dumps(res['lookup'], ensure_ascii=False))

    check('config.js backend=supabase 로딩', backend == 'supabase' and adapter == 'supabase',
          '%s/%s' % (backend, adapter))
    check('supabase 요청에 apikey 헤더 포함', bool(seen) and all('apikey' in h for _, _, h in seen),
          '요청 %d건' % len(seen))
    bad = [(m, u, h.get('authorization')) for m, u, h in seen
           if h.get('authorization') and 'sb_publishable_' in h.get('authorization', '')]
    check('Authorization: Bearer <publishable> 미전송', not bad, '위반 %d건' % len(bad))
    check('DB.listUnits 실데이터 로드', res['list'].get('ok'), json.dumps(res['list'], ensure_ascii=False))
    check('DB.lookup 없는 아이디 → NOT_FOUND 코드', res['lookup'].get('code') == 'NOT_FOUND',
          json.dumps(res['lookup'], ensure_ascii=False))
    check('연결 오류 토스트 없음', 'Could not find' not in toast and 'permission denied' not in toast,
          toast.strip()[:80])
    check('admin.html 도 supabase 로 로딩', admin_ready == 'supabase', str(admin_ready))
    check('관리자 틀린 비밀번호 → 거부 문구', '비밀번호가 맞지 않습니다' in admin_text,
          admin_text.replace('\n', ' ')[:80])
    check('로열 구간 그리드 렌더 (11층×10 = 110칸)', cells == 110, 'cells=%d' % cells)
    check('구간 전환 재렌더 (저층 49층×10 = 490칸)', cells_low == 490, 'cells=%d' % cells_low)
    return res, cells


def main():
    backend, sb_url, anon = load_config()
    print('config.js  backend=%s  url=%s  key=%s…' % (backend, sb_url, anon[:22]))
    sb_host = re.sub(r'^https?://', '', sb_url).split('/')[0]

    table_ok, rpc_ok, notfound_ok = probe(sb_url, anon)

    port = 8771
    srv = serve(port)
    try:
        res, cells = browser_check('http://127.0.0.1:%d' % port, sb_host)
    finally:
        srv.terminate()

    print('\n[3] 판정')
    print('   units 테이블 :', 'OK' if table_ok else 'MISSING (schema.sql 미실행)')
    print('   lookup_unit  :', 'OK' if rpc_ok else 'MISSING (schema.sql 미실행)')
    app_ok = bool(table_ok and rpc_ok and notfound_ok and res['list'].get('ok') and not res['lookup'].get('ok', False))
    print('   실제 앱 연결 :', 'OK' if app_ok else 'blocked — DB 스키마 없음')

    passed = sum(1 for _, ok, _ in RESULTS if ok)
    print('\n%d/%d PASS' % (passed, len(RESULTS)))
    return 0 if passed == len(RESULTS) else 1


if __name__ == '__main__':
    sys.exit(main())
