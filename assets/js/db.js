/* ============================================================
   최후의 아파트 1만 · DB 어댑터
   ------------------------------------------------------------
   같은 인터페이스를 4가지 저장소가 구현합니다.
     MockAdapter     : localStorage          (서버 0)
     LocalAdapter    : server/local_server.py
     SupabaseAdapter : Supabase REST + RLS
     GasAdapter      : Google Apps Script + Sheets
   프런트엔드는 window.DB 만 알면 됩니다.
   ============================================================ */
(function (global) {
  'use strict';

  /* ---------------- 상수 ---------------- */
  var DONGS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  var FLOORS = 100;
  var UNITS_PER_FLOOR = 10;
  var TOTAL_UNITS = DONGS.length * FLOORS * UNITS_PER_FLOOR; // 10,000

  var DEFAULTS = {
    backend: 'mock',
    local: { baseUrl: '' },
    supabase: { url: '', anonKey: '' },
    gas: { url: '' },
    mock: { adminKey: 'lastapt1010', maxPerDay: 3 }
  };

  var CFG = global.LASTAPT_CONFIG || {};
  var CONFIG = {
    backend: CFG.backend || DEFAULTS.backend,
    local: Object.assign({}, DEFAULTS.local, CFG.local || {}),
    supabase: Object.assign({}, DEFAULTS.supabase, CFG.supabase || {}),
    gas: Object.assign({}, DEFAULTS.gas, CFG.gas || {}),
    mock: Object.assign({}, DEFAULTS.mock, CFG.mock || {})
  };
  // ?backend=... 오버라이드 (로컬 테스트용)
  try {
    var forced = new URLSearchParams(global.location ? global.location.search : '').get('backend');
    if (forced) CONFIG.backend = forced;
  } catch (e) { /* 구형 브라우저 무시 */ }

  /* ---------------- 오류 ---------------- */
  var MESSAGES = {
    UNIT_TAKEN: '이미 신청·입주된 호수입니다. 다른 창문을 골라 주세요.',
    HANDLE_TAKEN: '이미 이 아이디로 신청된 세대가 있습니다. 「내 입주권」에서 확인해 주세요.',
    INVALID_HANDLE: '인스타그램 아이디를 확인해 주세요. @ 포함 영문·숫자·._ 2~30자입니다.',
    INVALID_ROLE: '아파트 역할을 2~60자로 적어 주세요.',
    INVALID_UNIT: '존재하지 않는 호수입니다.',
    NOT_FOUND: '해당 아이디로 신청된 입주권이 없습니다.',
    ADMIN_DENIED: '관리자 비밀번호가 맞지 않습니다.',
    ADMIN_LOCKED: '비밀번호를 여러 번 틀려 잠시 잠겼습니다. 15분쯤 뒤에 다시 시도해 주세요.',
    NOT_PENDING: '이미 처리된 신청입니다. 목록을 새로고침해 주세요.',
    NOT_ACTIVE: '회수된 세대는 수정할 수 없습니다. 다시 입주시킨 뒤 수정해 주세요.',
    IP_LIMIT: '같은 인터넷에서 오늘 신청이 너무 많았습니다. 24시간 뒤에 다시 시도해 주세요.',
    INVALID_DONG: '존재하지 않는 동입니다.',
    INVALID_STATUS: '입주 처리 방식(정식·임시)을 확인해 주세요.',
    INVALID_FLOOR: '층 범위를 확인해 주세요. (1~100층)',
    NO_UNIT: '그 동의 해당 층 범위에 빈 호수가 없습니다. 다른 층 범위나 동을 골라 주세요.',
    ASSIGN_BUSY: '다른 신청과 겹쳐 배정하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
    NETWORK: '저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    CONFIG: '저장소 설정이 비어 있습니다. assets/js/config.js 를 확인해 주세요.',
    UNKNOWN: '알 수 없는 오류가 발생했습니다.'
  };

  function err(code, message) {
    var e = new Error(message || MESSAGES[code] || MESSAGES.UNKNOWN);
    e.code = code || 'UNKNOWN';
    return e;
  }
  function codeOfError(e) {
    if (!e) return 'UNKNOWN';
    if (e.code) return e.code;
    var m = String(e.message || '');
    var codes = Object.keys(MESSAGES);
    for (var i = 0; i < codes.length; i++) {
      if (m.indexOf(codes[i]) !== -1) return codes[i];
    }
    return 'UNKNOWN';
  }
  function messageOfError(e) {
    var code = codeOfError(e);
    return (e && e.message && e.message !== code) ? e.message : (MESSAGES[code] || MESSAGES.UNKNOWN);
  }

  /* ---------------- 공통 규칙 ---------------- */
  var HANDLE_RE = /^@[a-z0-9._]{2,30}$/;

  function normalizeHandle(raw) {
    var h = String(raw == null ? '' : raw).trim().toLowerCase().replace(/\s+/g, '');
    if (!h) return '';
    if (h.charAt(0) !== '@') h = '@' + h;
    return h;
  }
  function normalizeRole(raw) {
    return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  }
  /* 저장용 등급 — units.grade 컬럼(check: ROYAL/MIDDLE/BASE)과 기존 데이터 호환용.
     화면에 보이는 등급은 반드시 아래 tierOf(floor) 4단계를 쓴다. */
  function gradeOf(floor) {
    if (floor >= 90) return 'ROYAL';
    if (floor >= 50) return 'MIDDLE';
    return 'BASE';
  }

  /* 표시용 등급 4단계 — 로열 90~100F / 고층 65~89F / 중층 35~64F / 저층 1~34F */
  function tierOf(floor) {
    var f = parseInt(floor, 10);
    if (f >= 90) return 'ROYAL';
    if (f >= 65) return 'HIGH';
    if (f >= 35) return 'MIDDLE';
    return 'LOW';
  }
  var TIER_KEY = { ROYAL: 'royal', HIGH: 'high', MIDDLE: 'mid', LOW: 'low' };
  function tierKeyOf(floor) { return TIER_KEY[tierOf(floor)]; }
  var TIER_LABEL = { ROYAL: '로열', HIGH: '고층', MIDDLE: '중층', LOW: '저층' };
  var TIER_LINE = {
    ROYAL: 'ROYAL · 로열층 (90~100F)',
    HIGH: 'HIGH · 고층 (65~89F)',
    MIDDLE: 'MIDDLE · 중층 (35~64F)',
    LOW: 'LOW · 저층 (1~34F)'
  };
  var GRADE_LABEL = TIER_LABEL;
  var GRADE_LINE = TIER_LINE;
  function unitCode(dong, floor, unit) {
    return dong + '-' + floor + '-' + unit;
  }
  function unitText(dong, floor, unit) {
    return dong + '동 ' + floor + '층 ' + unit + '호';
  }
  function validateApplication(payload) {
    var p = payload || {};
    var dong = String(p.dong || '').trim().toUpperCase();
    var floor = parseInt(p.floor, 10);
    var unit = parseInt(p.unit, 10);
    if (DONGS.indexOf(dong) === -1 || !(floor >= 1 && floor <= FLOORS) || !(unit >= 1 && unit <= UNITS_PER_FLOOR)) {
      throw err('INVALID_UNIT');
    }
    var handle = normalizeHandle(p.handle);
    if (!HANDLE_RE.test(handle)) throw err('INVALID_HANDLE');
    var role = normalizeRole(p.role);
    if (role.length < 2 || role.length > 60) throw err('INVALID_ROLE');
    return {
      dong: dong, floor: floor, unit: unit,
      unit_code: unitCode(dong, floor, unit),
      grade: gradeOf(floor),
      handle: handle,
      role: role
    };
  }

  function uid() {
    return 'ap_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  }
  function nowIso() { return new Date().toISOString(); }

  /* ---------------- 관리자 랜덤 배정 공통 규칙 ---------------- */
  // 댓글로 직업·도구만 남긴 팔로워를 관리자가 바로 입주시키는 기능.
  //  · 동을 지정하지 않으면 살아있는 세대(PENDING+CONFIRMED)가 가장 적은 동(동률이면 랜덤)
  //  · 그 동의 빈 호실 중 하나를 랜덤 배정. 공개 apply_unit 과 달리 기기·IP 제한을 타지 않는다.
  var ASSIGN_STATUSES = ['PENDING', 'CONFIRMED'];

  function isAlive(u) { return u && (u.status === 'PENDING' || u.status === 'CONFIRMED'); }

  // 동별 살아있는 세대 수 — {A:13, B:2, …}
  function dongCounts(list) {
    var counts = {};
    DONGS.forEach(function (d) { counts[d] = 0; });
    (list || []).forEach(function (u) {
      if (isAlive(u) && counts[u.dong] != null) counts[u.dong] += 1;
    });
    return counts;
  }

  // 살아있는 세대가 가장 적은 동(들)
  function leastDongs(list) {
    var counts = dongCounts(list);
    var min = Math.min.apply(null, DONGS.map(function (d) { return counts[d]; }));
    return DONGS.filter(function (d) { return counts[d] === min; });
  }

  // 동을 고른다 — 지정이 있으면 그 동, 없으면 가장 적은 동 중 랜덤
  function chooseDong(list, dong) {
    var d = String(dong || '').trim().toUpperCase();
    if (d) {
      if (DONGS.indexOf(d) === -1) throw err('INVALID_DONG');
      return d;
    }
    var ties = leastDongs(list);
    return ties[Math.floor(Math.random() * ties.length)] || DONGS[0];
  }

  // 그 동·층 범위에서 비어 있는 (층, 호) 하나를 랜덤으로
  function pickRandomUnit(list, dong, minFloor, maxFloor) {
    var taken = {};
    (list || []).forEach(function (u) { if (isAlive(u)) taken[u.unit_code] = true; });
    var free = [];
    for (var f = minFloor; f <= maxFloor; f++) {
      for (var n = 1; n <= UNITS_PER_FLOOR; n++) {
        if (!taken[unitCode(dong, f, n)]) free.push({ floor: f, unit: n });
      }
    }
    if (!free.length) return null;
    return free[Math.floor(Math.random() * free.length)];
  }

  // 배정 입력값 정리·검증 — 모든 저장소가 같은 규칙을 쓴다.
  function normalizeAssignment(payload) {
    var p = payload || {};
    var handle = normalizeHandle(p.handle);
    if (!HANDLE_RE.test(handle)) throw err('INVALID_HANDLE');
    var role = normalizeRole(p.role);
    if (role.length < 2 || role.length > 60) throw err('INVALID_ROLE');
    var status = String(p.status || 'CONFIRMED').trim().toUpperCase();
    if (ASSIGN_STATUSES.indexOf(status) === -1) throw err('INVALID_STATUS');
    var dong = String(p.dong || '').trim().toUpperCase();
    if (dong && DONGS.indexOf(dong) === -1) throw err('INVALID_DONG');
    var minFloor = parseInt(p.minFloor, 10);
    var maxFloor = parseInt(p.maxFloor, 10);
    if (!(minFloor >= 1 && maxFloor <= FLOORS && minFloor <= maxFloor)) throw err('INVALID_FLOOR');
    return { handle: handle, role: role, status: status, dong: dong, minFloor: minFloor, maxFloor: maxFloor };
  }

  // 관리자 입주민 정보 수정 입력값 정리·검증 — 역할 변경 + 호실 이동 (모든 저장소 공통 규칙).
  var UNIT_CODE_RE = /^[A-J]-(100|[1-9][0-9]?)-(10|[1-9])$/;
  function normalizeResidentEdit(payload) {
    var p = payload || {};
    var id = String(p.id || '').trim();
    if (!id) throw err('NOT_FOUND');
    var role = normalizeRole(p.role);
    if (role.length < 2 || role.length > 60) throw err('INVALID_ROLE');
    var code = String(p.unitCode || '').trim().toUpperCase();
    if (code && !UNIT_CODE_RE.test(code)) throw err('INVALID_UNIT');
    return { id: id, role: role, unitCode: code };
  }

  /* ---------------- IP 제한 공통 ---------------- */
  // 같은 IP에서 최근 24시간 동안 성공한 신청 수. 0 이면 제한 없음.
  var IP_WINDOW_MS = 24 * 60 * 60 * 1000;
  function mockMaxPerDay() {
    var n = Number(CONFIG.mock.maxPerDay);
    return isFinite(n) && n >= 0 ? n : 3;
  }

  /* ---------------- 1) Mock (localStorage) ---------------- */
  var MockAdapter = {
    id: 'mock',
    key: '',
    _storageKey: 'lastapt10k.db.v1',
    _ipKey: 'lastapt10k.ip.v1',
    _read: function () {
      try {
        var raw = global.localStorage.getItem(this._storageKey);
        var db = raw ? JSON.parse(raw) : null;
        if (!db || !Array.isArray(db.units)) db = { seq: 0, units: [] };
        return db;
      } catch (e) { return { seq: 0, units: [] }; }
    },
    _write: function (db) {
      try { global.localStorage.setItem(this._storageKey, JSON.stringify(db)); } catch (e) { /* 쿼터 초과 등 */ }
    },
    _attempts: function () {
      try {
        var raw = global.localStorage.getItem(this._ipKey);
        var list = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(list)) return [];
        var since = Date.now() - IP_WINDOW_MS;
        return list.filter(function (t) { return typeof t === 'string' && Date.parse(t) > since; });
      } catch (e) { return []; }
    },
    _writeAttempts: function (list) {
      try { global.localStorage.setItem(this._ipKey, JSON.stringify(list)); } catch (e) { /* 쿼터 초과 등 */ }
    },
    init: function () { return Promise.resolve(); },
    listUnits: function () {
      var db = this._read();
      return Promise.resolve(db.units.filter(function (u) { return u.status !== 'REVOKED'; }));
    },
    apply: function (payload) {
      var self = this;
      return new Promise(function (resolve) {
        var v = validateApplication(payload);
        var db = self._read();
        var active = db.units.filter(function (u) { return u.status !== 'REVOKED'; });
        if (active.some(function (u) { return u.unit_code === v.unit_code; })) throw err('UNIT_TAKEN');
        if (active.some(function (u) { return u.handle === v.handle; })) throw err('HANDLE_TAKEN');
        var max = mockMaxPerDay();
        var attempts = self._attempts();
        if (max > 0 && attempts.length >= max) throw err('IP_LIMIT');
        var rec = Object.assign({ id: uid(), status: 'PENDING', resident_no: null, created_at: nowIso(), confirmed_at: null, revoked_at: null }, v);
        db.units.push(rec);
        self._write(db);
        attempts.push(nowIso());
        self._writeAttempts(attempts);
        resolve(Object.assign({}, rec));
      });
    },
    quota: function () {
      var max = mockMaxPerDay();
      var used = this._attempts().length;
      // 데모라 실제 IP 가 없다 — 안내 창에 '접속 IP mock'이 보이지 않도록 비워 둔다.
      return Promise.resolve({
        ip: '', limit: max, used: used,
        remaining: max > 0 ? Math.max(0, max - used) : null
      });
    },
    lookup: function (handle) {
      var h = normalizeHandle(handle);
      if (!HANDLE_RE.test(h)) return Promise.reject(err('INVALID_HANDLE'));
      var db = this._read();
      var active = db.units.filter(function (u) { return u.handle === h && u.status !== 'REVOKED'; });
      if (active.length) return Promise.resolve(Object.assign({}, active[active.length - 1]));
      var revoked = db.units.filter(function (u) { return u.handle === h; });
      if (revoked.length) return Promise.resolve(Object.assign({}, revoked[revoked.length - 1]));
      return Promise.reject(err('NOT_FOUND'));
    },
    adminLogin: function (password) {
      if (String(password || '') !== String(CONFIG.mock.adminKey || '')) return Promise.reject(err('ADMIN_DENIED'));
      this.key = String(password);
      return Promise.resolve({ ok: true });
    },
    adminList: function (status) {
      var db = this._read();
      var list = db.units.slice();
      if (status && status !== 'ALL') list = list.filter(function (u) { return u.status === status; });
      list.sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
      return Promise.resolve(list);
    },
    adminApprove: function (ids) {
      var self = this, db = self._read(), out = [];
      (ids || []).forEach(function (id) {
        var u = db.units.find(function (x) { return x.id === id && x.status === 'PENDING'; });
        if (!u) return;
        u.status = 'CONFIRMED';
        u.confirmed_at = nowIso();
        db.seq = (db.seq || 0) + 1;
        u.resident_no = '10K-' + String(db.seq).padStart(4, '0');
        out.push(Object.assign({}, u));
      });
      self._write(db);
      return Promise.resolve(out);
    },
    adminAssign: function (payload) {
      var self = this;
      return new Promise(function (resolve) {
        var v = normalizeAssignment(payload);
        var db = self._read();
        var alive = db.units.filter(isAlive);
        var old = alive.filter(function (u) { return u.handle === v.handle; })[0];
        if (old) { resolve({ ok: false, code: 'HANDLE_TAKEN', existing: Object.assign({}, old) }); return; }
        var dong = chooseDong(db.units, v.dong);
        var pick = pickRandomUnit(db.units, dong, v.minFloor, v.maxFloor);
        if (!pick) { throw err('NO_UNIT'); }
        var rec = {
          id: uid(),
          unit_code: unitCode(dong, pick.floor, pick.unit),
          dong: dong, floor: pick.floor, unit: pick.unit,
          handle: v.handle, role: v.role,
          grade: gradeOf(pick.floor),
          status: v.status,
          resident_no: null,
          created_at: nowIso(),
          confirmed_at: v.status === 'CONFIRMED' ? nowIso() : null,
          revoked_at: null
        };
        if (v.status === 'CONFIRMED') {
          db.seq = (db.seq || 0) + 1;
          rec.resident_no = '10K-' + String(db.seq).padStart(4, '0');
        }
        db.units.push(rec);
        self._write(db);
        resolve({
          ok: true,
          unit: Object.assign({}, rec),
          dong: dong,
          dong_counts: dongCounts(db.units),
          floor_range: [v.minFloor, v.maxFloor]
        });
      });
    },
    // 역할 변경 + 호실 이동 — 입주번호·상태·확정일은 그대로 두고 한 행만 고친다.
    adminUpdateResident: function (payload) {
      var self = this;
      return new Promise(function (resolve) {
        var v = normalizeResidentEdit(payload);
        var db = self._read();
        var u = db.units.filter(function (x) { return x.id === v.id; })[0];
        if (!u) throw err('NOT_FOUND');
        if (u.status === 'REVOKED') throw err('NOT_ACTIVE');
        var from = u.unit_code, moved = false;
        if (v.unitCode && v.unitCode !== u.unit_code) {
          if (db.units.some(function (x) { return x.unit_code === v.unitCode && x.id !== u.id && isAlive(x); })) {
            throw err('UNIT_TAKEN');
          }
          var parts = v.unitCode.split('-');
          u.unit_code = v.unitCode;
          u.dong = parts[0];
          u.floor = parseInt(parts[1], 10);
          u.unit = parseInt(parts[2], 10);
          u.grade = gradeOf(u.floor);
          moved = true;
        }
        u.role = v.role;
        self._write(db);
        resolve({ ok: true, unit: Object.assign({}, u), moved: moved, from_unit: from });
      });
    },
    adminRevoke: function (ids, mode) {
      var self = this, db = self._read();
      var set = ids || [];
      if (mode === 'clear') {
        db.units = db.units.filter(function (u) { return set.indexOf(u.id) === -1; });
      } else {
        db.units.forEach(function (u) {
          if (set.indexOf(u.id) !== -1 && u.status !== 'REVOKED') {
            u.status = 'REVOKED';
            u.revoked_at = nowIso();
          }
        });
      }
      self._write(db);
      return Promise.resolve({ ok: true });
    }
  };

  /* ---------------- 2) LocalServer (/api) ---------------- */
  function makeLocalAdapter(cfg) {
    var base = String(cfg.baseUrl || '').replace(/\/+$/, '');
    return {
      id: 'local',
      key: '',
      _call: function (action, payload) {
        var self = this;
        var headers = { 'Content-Type': 'application/json' };
        if (self.key) headers['x-admin-key'] = self.key;
        var url = base + '/api';
        return fetch(url, {
          method: 'POST',
          headers: headers,
          body: JSON.stringify(Object.assign({ action: action }, payload || {}))
        }).then(function (res) {
          return res.json().catch(function () { throw err('NETWORK'); }).then(function (data) {
            if (!res.ok || !data || data.ok === false) {
              var e = (data && data.error) || {};
              throw err(e.code || 'NETWORK', e.message);
            }
            return data.data;
          });
        }, function () { throw err('NETWORK'); });
      },
      init: function () { return Promise.resolve(); },
      listUnits: function () { return this._call('list'); },
      apply: function (payload) { return this._call('apply', payload); },
      quota: function () { return this._call('quota'); },
      lookup: function (handle) { return this._call('lookup', { handle: normalizeHandle(handle) }); },
      adminLogin: function (password) {
        var self = this;
        return this._call('admin.login', { password: password }).then(function (r) {
          self.key = String(password);
          return r || { ok: true };
        });
      },
      adminList: function (status) { return this._call('admin.list', { status: status || 'ALL' }); },
      adminApprove: function (ids) { return this._call('admin.approve', { ids: ids }); },
      adminAssign: function (payload) {
        var v = normalizeAssignment(payload);
        return this._call('admin.assign', {
          handle: v.handle, role: v.role, dong: v.dong || null,
          status: v.status, minFloor: v.minFloor, maxFloor: v.maxFloor
        });
      },
      adminRevoke: function (ids, mode) { return this._call('admin.revoke', { ids: ids, mode: mode || 'revoke' }); },
      adminUpdateResident: function (payload) {
        var v = normalizeResidentEdit(payload);
        return this._call('admin.update_resident', {
          id: v.id, role: v.role, unit_code: v.unitCode || null
        });
      }
    };
  }

  /* ---------------- 3) Supabase (REST + RPC) ---------------- */
  // sb_publishable_... / sb_secret_... 키는 JWT가 아니므로
  // Authorization: Bearer 로 보내면 401(JWT 파싱 실패)이 납니다. apikey 헤더만 붙입니다.
  // 예전 anon/service_role JWT 키는 지금처럼 apikey + Bearer 둘 다 보냅니다.
  function authHeaders(anon) {
    var h = { 'apikey': anon };
    if (!/^sb_(publishable|secret)_/.test(String(anon))) {
      h['Authorization'] = 'Bearer ' + anon;
    }
    return h;
  }
  function makeSupabaseAdapter(cfg) {
    var base = String(cfg.url || '').replace(/\/+$/, '');
    var anon = cfg.anonKey || '';
    function request(path, options) {
      if (!base || !anon) return Promise.reject(err('CONFIG'));
      var opt = options || {};
      var headers = Object.assign(authHeaders(anon), opt.headers || {});
      // multipart 등 직접 Content-Type 을 지정한 경우는 덮어쓰지 않음
      if (!opt.headers || !opt.headers['Content-Type']) headers['Content-Type'] = 'application/json';
      return fetch(base + path, Object.assign({}, opt, { headers: headers })).then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
          if (!res.ok) {
            var msg = (data && (data.message || data.error_description || data.hint)) || '';
            var code = 'NETWORK';
            var known = Object.keys(MESSAGES);
            for (var i = 0; i < known.length; i++) { if (msg.indexOf(known[i]) !== -1) { code = known[i]; break; } }
            throw err(code, code === 'NETWORK' ? msg : undefined);
          }
          return data;
        });
      }, function () { throw err('NETWORK'); });
    }
    return {
      id: 'supabase',
      key: '',
      _rpc: function (fn, args) {
        var headers = this.key ? { 'x-admin-key': this.key } : {};
        return request('/rest/v1/rpc/' + fn, { method: 'POST', headers: headers, body: JSON.stringify(args || {}) });
      },
      init: function () {
        if (!base || !anon) return Promise.reject(err('CONFIG'));
        return Promise.resolve();
      },
      // 서버가 한 번에 주는 행 수(Supabase 기본 1000)를 넘어도 잘리지 않게 나눠 받는다.
      listUnits: function () {
        var PAGE = 1000, all = [];
        var q = '/rest/v1/units?select=id,unit_code,dong,floor,unit,handle,role,grade,status,resident_no,created_at,confirmed_at'
          + '&status=in.(PENDING,CONFIRMED)&order=created_at.asc,id.asc';
        function page(off) {
          return request(q + '&limit=' + PAGE + '&offset=' + off, { method: 'GET' }).then(function (rows) {
            rows = rows || [];
            all = all.concat(rows);
            return rows.length < PAGE ? all : page(off + PAGE);
          });
        }
        return page(0);
      },
      apply: function (payload) {
        return this._rpc('apply_unit', {
          p_dong: String(payload.dong || '').toUpperCase(),
          p_floor: parseInt(payload.floor, 10),
          p_unit: parseInt(payload.unit, 10),
          p_handle: normalizeHandle(payload.handle),
          p_role: normalizeRole(payload.role)
        });
      },
      quota: function () {
        return this._rpc('apply_quota', {});
      },
      lookup: function (handle) {
        return this._rpc('lookup_unit', { p_handle: normalizeHandle(handle) });
      },
      // 비밀번호는 admin_login 에서만 확인한다(서버가 IP별·전체 실패 횟수를 세어 잠금).
      // 성공하면 12시간짜리 세션 토큰을 받아 이후 admin_* 요청에 p_key 로 보낸다.
      adminLogin: function (password) {
        var self = this;
        self.key = '';
        return self._rpc('admin_login', { p_key: String(password || '') }).then(function (r) {
          if (!r || !r.ok || !r.token) {
            var code = (r && r.error) === 'ADMIN_LOCKED' ? 'ADMIN_LOCKED' : 'ADMIN_DENIED';
            var msg;
            if (code === 'ADMIN_LOCKED' && r && r.retry_after) {
              msg = '비밀번호를 여러 번 틀려 잠시 잠겼습니다. 약 ' + Math.max(1, Math.ceil(r.retry_after / 60)) + '분 뒤에 다시 시도해 주세요.';
            } else if (code === 'ADMIN_DENIED' && r && typeof r.remaining === 'number') {
              msg = MESSAGES.ADMIN_DENIED + (r.remaining > 0 ? ' (잠기기 전 남은 시도 ' + r.remaining + '번)' : ' 여러 번 틀려 15분 동안 잠겼습니다.');
            }
            throw err(code, msg);
          }
          self.key = r.token;
          return { ok: true, stats: r.stats, token: r.token };
        });
      },
      adminLogout: function () {
        var t = this.key;
        this.key = '';
        if (!t) return Promise.resolve();
        return this._rpc('admin_logout', { p_token: t }).catch(function () { /* 만료돼도 무시 */ });
      },
      adminList: function (status) {
        return this._rpc('admin_list', { p_key: this.key, p_status: status || 'ALL' });
      },
      adminApprove: function (ids) {
        return this._rpc('admin_approve', { p_key: this.key, p_ids: ids });
      },
      // 관리자 대리 배정 — 부족한 동의 빈 호수를 서버에서 뽑아 바로 입주시킨다(기기·IP 제한 없음).
      adminAssign: function (payload) {
        var v = normalizeAssignment(payload);
        return this._rpc('admin_assign', {
          p_key: this.key,
          p_handle: v.handle,
          p_role: v.role,
          p_dong: v.dong || null,
          p_status: v.status,
          p_min_floor: v.minFloor,
          p_max_floor: v.maxFloor
        });
      },
      // 역할 변경 + 호실 이동 — 서버 RPC(admin_update_resident)가 공실 확인·원자적 UPDATE 를 맡는다.
      adminUpdateResident: function (payload) {
        var v = normalizeResidentEdit(payload);
        return this._rpc('admin_update_resident', {
          p_key: this.key,
          p_id: v.id,
          p_role: v.role,
          p_unit_code: v.unitCode || null
        });
      },
      adminRevoke: function (ids, mode) {
        return this._rpc('admin_revoke', { p_key: this.key, p_ids: ids, p_mode: mode || 'revoke' });
      }
    };
  }

  /* ---------------- 4) Google Apps Script ---------------- */
  function makeGasAdapter(cfg) {
    var url = cfg.url || '';
    return {
      id: 'gas',
      key: '',
      _call: function (action, payload) {
        if (!url) return Promise.reject(err('CONFIG'));
        var body = Object.assign({ action: action, key: this.key || '' }, payload || {});
        return fetch(url, {
          method: 'POST',
          // text/plain 으로 보내야 CORS preflight 없이 Apps Script가 받습니다.
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          redirect: 'follow',
          body: JSON.stringify(body)
        }).then(function (res) { return res.json(); }, function () { throw err('NETWORK'); })
          .then(function (data) {
            if (!data || data.ok === false) {
              var e = (data && data.error) || {};
              throw err(e.code || 'NETWORK', e.message);
            }
            return data.data;
          });
      },
      init: function () { return url ? Promise.resolve() : Promise.reject(err('CONFIG')); },
      listUnits: function () { return this._call('list'); },
      apply: function (payload) { return this._call('apply', payload); },
      // Apps Script 웹앱은 접속 IP를 확인할 수 없어 IP 제한을 적용하지 않습니다(기기 중복 차단은 동작).
      quota: function () { return Promise.resolve({ ip: null, limit: 0, used: null, remaining: null, unsupported: true }); },
      lookup: function (handle) { return this._call('lookup', { handle: normalizeHandle(handle) }); },
      adminLogin: function (password) {
        var self = this;
        return this._call('admin.login', { password: password }).then(function (r) {
          self.key = String(password);
          return r || { ok: true };
        });
      },
      adminList: function (status) { return this._call('admin.list', { status: status || 'ALL' }); },
      adminApprove: function (ids) { return this._call('admin.approve', { ids: ids }); },
      adminAssign: function (payload) {
        var v = normalizeAssignment(payload);
        return this._call('admin.assign', {
          handle: v.handle, role: v.role, dong: v.dong || null,
          status: v.status, minFloor: v.minFloor, maxFloor: v.maxFloor
        });
      },
      adminRevoke: function (ids, mode) { return this._call('admin.revoke', { ids: ids, mode: mode || 'revoke' }); },
      adminUpdateResident: function (payload) {
        var v = normalizeResidentEdit(payload);
        return this._call('admin.update_resident', {
          id: v.id, role: v.role, unit_code: v.unitCode || null
        });
      }
    };
  }

  /* ---------------- 선택 & 파사드 ---------------- */
  function createAdapter(name) {
    if (name === 'local') return makeLocalAdapter(CONFIG.local);
    if (name === 'supabase') return makeSupabaseAdapter(CONFIG.supabase);
    if (name === 'gas') return makeGasAdapter(CONFIG.gas);
    return MockAdapter;
  }

  var adapter = createAdapter(CONFIG.backend);

  var DB = {
    backend: CONFIG.backend,
    adapterId: adapter.id,
    DONGS: DONGS,
    FLOORS: FLOORS,
    UNITS_PER_FLOOR: UNITS_PER_FLOOR,
    TOTAL_UNITS: TOTAL_UNITS,
    GRADE_LABEL: GRADE_LABEL,
    GRADE_LINE: GRADE_LINE,
    TIER_LABEL: TIER_LABEL,
    TIER_LINE: TIER_LINE,
    tierOf: tierOf,
    tierKeyOf: tierKeyOf,
    MESSAGES: MESSAGES,
    gradeOf: gradeOf,
    unitCode: unitCode,
    unitText: unitText,
    normalizeHandle: normalizeHandle,
    normalizeRole: normalizeRole,
    validateApplication: validateApplication,
    normalizeAssignment: normalizeAssignment,
    dongCounts: dongCounts,
    leastDongs: leastDongs,
    chooseDong: chooseDong,
    pickRandomUnit: pickRandomUnit,
    errorCode: codeOfError,
    errorMessage: messageOfError,
    isConfigured: function () {
      if (DB.backend === 'supabase') return !!(CONFIG.supabase.url && CONFIG.supabase.anonKey);
      if (DB.backend === 'gas') return !!CONFIG.gas.url;
      return true;
    },
    init: function () { return adapter.init(); },
    listUnits: function () { return adapter.listUnits(); },
    apply: function (payload) { return adapter.apply(payload); },
    quota: function () { return adapter.quota ? adapter.quota() : Promise.reject(err('UNKNOWN')); },
    lookup: function (handle) { return adapter.lookup(handle); },
    adminLogin: function (password) { return adapter.adminLogin(password); },
    adminList: function (status) { return adapter.adminList(status); },
    adminApprove: function (ids) { return adapter.adminApprove(ids); },
    adminAssign: function (payload) { return adapter.adminAssign(payload); },
    adminRevoke: function (ids, mode) { return adapter.adminRevoke(ids, mode); },
    adminUpdateResident: function (payload) { return adapter.adminUpdateResident(payload); },
    adminLogout: function () { return adapter.adminLogout ? adapter.adminLogout() : Promise.resolve(); },
    adminKey: function () { return adapter.key || ''; },
    setAdminKey: function (k) { adapter.key = k || ''; return DB; },
    resetMock: function () {
      if (DB.backend !== 'mock') return false;
      try {
        global.localStorage.removeItem('lastapt10k.db.v1');
        global.localStorage.removeItem('lastapt10k.ip.v1');
        global.localStorage.removeItem('lastapt10k.device.v1');
      } catch (e) { }
      return true;
    }
  };

  global.DB = DB;
})(typeof window !== 'undefined' ? window : this);
