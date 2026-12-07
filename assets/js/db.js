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
    NOT_PENDING: '이미 처리된 신청입니다. 목록을 새로고침해 주세요.',
    IP_LIMIT: '같은 인터넷에서 오늘 신청이 너무 많았습니다. 24시간 뒤에 다시 시도해 주세요.',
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
      adminRevoke: function (ids, mode) { return this._call('admin.revoke', { ids: ids, mode: mode || 'revoke' }); }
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
      listUnits: function () {
        var q = '/rest/v1/units?select=id,unit_code,dong,floor,unit,handle,role,grade,status,resident_no,created_at,confirmed_at'
          + '&status=in.(PENDING,CONFIRMED)&order=created_at.asc';
        return request(q, { method: 'GET' });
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
      adminLogin: function (password) {
        var self = this;
        self.key = String(password || '');
        return self._rpc('admin_stats', { p_key: self.key }).then(function (r) {
          return { ok: true, stats: r };
        }, function (e) { self.key = ''; throw e; });
      },
      adminList: function (status) {
        return this._rpc('admin_list', { p_key: this.key, p_status: status || 'ALL' });
      },
      adminApprove: function (ids) {
        return this._rpc('admin_approve', { p_key: this.key, p_ids: ids });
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
      adminRevoke: function (ids, mode) { return this._call('admin.revoke', { ids: ids, mode: mode || 'revoke' }); }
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
    adminRevoke: function (ids, mode) { return adapter.adminRevoke(ids, mode); },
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
