/**
 * 최후의 아파트 1만 · Google Apps Script 백엔드 (Google Sheets 저장)
 * ------------------------------------------------------------
 * 1) 새 스프레드시트 → 확장 프로그램 → Apps Script 에 이 파일 전체를 붙여넣기
 * 2) setup() 한 번 실행 → 권한 승인 (units 시트 + ADMIN_KEY 생성)
 * 3) 배포 → 새 배포 → 유형 '웹 앱'
 *      - 실행 계정: 나
 *      - 액세스 권한: 모든 사용자
 *    배포 URL(.../exec)을 assets/js/config.js 의 gas.url 에 넣기
 * 4) 관리자 비밀번호 변경:
 *      프로젝트 설정 → 스크립트 속성 → ADMIN_KEY 수정
 * ------------------------------------------------------------
 * 프런트엔드는 POST(text/plain) 로 {action, ...} 를 보냅니다.
 */

var SHEET_NAME = 'units';
var HEADER = [
  'id', 'status', 'dong', 'floor', 'unit', 'unit_code', 'grade',
  'handle', 'role', 'resident_no', 'created_at', 'confirmed_at', 'revoked_at'
];
var DEFAULT_ADMIN_KEY = 'lastapt1010';

/* ---------------- 설정 ---------------- */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sh.getLastRow() === 0) {
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
  }
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ADMIN_KEY')) props.setProperty('ADMIN_KEY', DEFAULT_ADMIN_KEY);
  // 배포 URL 안내
  SpreadsheetApp.getUi().alert('설정 완료. 배포 → 웹 앱(모든 사용자)으로 배포한 뒤 URL을 config.js gas.url 에 넣으세요.');
}

function getAdminKey_() {
  return PropertiesService.getScriptProperties().getProperty('ADMIN_KEY') || DEFAULT_ADMIN_KEY;
}

/* ---------------- 웹 엔트리 ---------------- */
function doGet(e) {
  return json_({ ok: true, data: { backend: 'gas', units: readRows_().length } });
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: { code: 'NETWORK', message: 'invalid json' } });
  }
  try {
    var data = route_(body);
    return json_({ ok: true, data: data });
  } catch (err) {
    return json_({ ok: false, error: { code: err.code || 'UNKNOWN', message: err.message } });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function fail_(code) {
  var e = new Error(code);
  e.code = code;
  throw e;
}

/* ---------------- 시트 ---------------- */
function sheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
  }
  return sh;
}

function readRows_() {
  var sh = sheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, HEADER.length).getValues();
  return values.map(function (row, i) {
    var obj = { _row: i + 2 };
    HEADER.forEach(function (key, c) {
      var v = row[c];
      if (v instanceof Date) v = v.toISOString();
      obj[key] = v === '' || v === null ? null : v;
    });
    obj.floor = Number(obj.floor);
    obj.unit = Number(obj.unit);
    return obj;
  });
}

function publicRow_(r) {
  var o = {};
  HEADER.forEach(function (k) { if (k !== '_row') o[k] = r[k]; });
  return o;
}

/* ---------------- 규칙 ---------------- */
function normalizeHandle_(raw) {
  var h = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!h) return '';
  if (h.charAt(0) !== '@') h = '@' + h;
  return h;
}
function normalizeRole_(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim();
}
function gradeOf_(floor) {
  // 저장용 등급 — 기존 시트의 ROYAL/MIDDLE/BASE 값과 호환. 화면 표시는 DB.tierOf 4단계 사용.
  return floor >= 90 ? 'ROYAL' : (floor >= 50 ? 'MIDDLE' : 'BASE');
}
function nowIso_() { return new Date().toISOString(); }

function requireAdmin_(body) {
  var key = body.key || body.password || '';
  if (String(key) !== String(getAdminKey_())) fail_('ADMIN_DENIED');
}

var DONGS_ = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

function dongCounts_(rows) {
  var counts = {};
  DONGS_.forEach(function (d) { counts[d] = 0; });
  rows.forEach(function (r) {
    if ((r.status === 'PENDING' || r.status === 'CONFIRMED') && counts[r.dong] != null) counts[r.dong] += 1;
  });
  return counts;
}

function normalizeAssignment_(body) {
  var handle = normalizeHandle_(body.handle);
  if (!/^@[a-z0-9._]{2,30}$/.test(handle)) fail_('INVALID_HANDLE');
  var role = normalizeRole_(body.role);
  if (role.length < 2 || role.length > 60) fail_('INVALID_ROLE');
  var status = String(body.status || 'CONFIRMED').trim().toUpperCase();
  if (status !== 'PENDING' && status !== 'CONFIRMED' && status !== '') fail_('INVALID_STATUS');
  if (!status) status = 'CONFIRMED';
  var dong = String(body.dong || '').trim().toUpperCase();
  if (dong && DONGS_.indexOf(dong) === -1) fail_('INVALID_DONG');
  var minFloor = parseInt(body.minFloor == null ? 1 : body.minFloor, 10);
  var maxFloor = parseInt(body.maxFloor == null ? 100 : body.maxFloor, 10);
  if (!(minFloor >= 1 && maxFloor <= 100 && minFloor <= maxFloor)) fail_('INVALID_FLOOR');
  return { handle: handle, role: role, status: status, dong: dong, minFloor: minFloor, maxFloor: maxFloor };
}

/* ---------------- 라우팅 ---------------- */
function route_(body) {
  var action = body.action || '';

  if (action === 'list') {
    return readRows_()
      .filter(function (r) { return r.status !== 'REVOKED'; })
      .map(publicRow_);
  }

  if (action === 'lookup') {
    var h = normalizeHandle_(body.handle);
    if (!/^@[a-z0-9._]{2,30}$/.test(h)) fail_('INVALID_HANDLE');
    var all = readRows_();
    var alive = all.filter(function (r) { return r.handle === h && r.status !== 'REVOKED'; });
    if (alive.length) return publicRow_(alive[alive.length - 1]);
    var revoked = all.filter(function (r) { return r.handle === h; });
    if (revoked.length) return publicRow_(revoked[revoked.length - 1]);
    fail_('NOT_FOUND');
  }

  if (action === 'apply') {
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var dong = String(body.dong || '').trim().toUpperCase();
      var floor = parseInt(body.floor, 10);
      var unit = parseInt(body.unit, 10);
      var handle = normalizeHandle_(body.handle);
      var role = normalizeRole_(body.role);

      if (!/^[A-J]$/.test(dong) || !(floor >= 1 && floor <= 100) || !(unit >= 1 && unit <= 10)) fail_('INVALID_UNIT');
      if (!/^@[a-z0-9._]{2,30}$/.test(handle)) fail_('INVALID_HANDLE');
      if (role.length < 2 || role.length > 60) fail_('INVALID_ROLE');

      var code = dong + '-' + floor + '-' + unit;
      var rows = readRows_();
      var act = rows.filter(function (r) { return r.status !== 'REVOKED'; });
      if (act.some(function (r) { return r.unit_code === code; })) fail_('UNIT_TAKEN');
      if (act.some(function (r) { return r.handle === handle; })) fail_('HANDLE_TAKEN');

      var rec = {
        id: 'ap_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12),
        status: 'PENDING', dong: dong, floor: floor, unit: unit, unit_code: code,
        grade: gradeOf_(floor), handle: handle, role: role,
        resident_no: '', created_at: nowIso_(), confirmed_at: '', revoked_at: ''
      };
      sheet_().appendRow(HEADER.map(function (k) { return rec[k]; }));
      return rec;
    } finally {
      lock.releaseLock();
    }
  }

  if (action === 'admin.login') {
    requireAdmin_(body);
    return { ok: true, backend: 'gas' };
  }

  if (action === 'admin.list' || action === 'admin.pending' || action === 'admin.approved' || action === 'admin.stats') {
    requireAdmin_(body);
    var rowsAll = readRows_();
    if (action === 'admin.stats') {
      return {
        total: rowsAll.length,
        confirmed: rowsAll.filter(function (r) { return r.status === 'CONFIRMED'; }).length,
        pending: rowsAll.filter(function (r) { return r.status === 'PENDING'; }).length,
        revoked: rowsAll.filter(function (r) { return r.status === 'REVOKED'; }).length
      };
    }
    var status = body.status || (action === 'admin.pending' ? 'PENDING' : 'ALL');
    return rowsAll
      .filter(function (r) { return status === 'ALL' || r.status === status; })
      .sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); })
      .map(publicRow_);
  }

  if (action === 'admin.approve') {
    requireAdmin_(body);
    var ids = body.ids || [];
    var lock2 = LockService.getScriptLock();
    lock2.waitLock(20000);
    try {
      var sh = sheet_();
      var needs = readRows_().filter(function (r) { return ids.indexOf(r.id) !== -1 && r.status === 'PENDING'; });
      var seq = maxSeq_(readRows_());
      var out = [];
      needs.forEach(function (r) {
        seq += 1;
        var no = '10K-' + ('0000' + seq).slice(-4);
        setCell_(sh, r._row, 'status', 'CONFIRMED');
        setCell_(sh, r._row, 'confirmed_at', nowIso_());
        setCell_(sh, r._row, 'resident_no', no);
        r.status = 'CONFIRMED'; r.confirmed_at = nowIso_(); r.resident_no = no;
        out.push(publicRow_(r));
      });
      return out;
    } finally {
      lock2.releaseLock();
    }
  }

  if (action === 'admin.revoke') {
    requireAdmin_(body);
    var ids2 = body.ids || [];
    var mode = body.mode || 'revoke';
    var lock3 = LockService.getScriptLock();
    lock3.waitLock(20000);
    try {
      var sh2 = sheet_();
      var target = readRows_().filter(function (r) { return ids2.indexOf(r.id) !== -1; });
      if (mode === 'clear') {
        target.sort(function (a, b) { return b._row - a._row; }).forEach(function (r) { sh2.deleteRow(r._row); });
      } else {
        target.forEach(function (r) {
          if (r.status !== 'REVOKED') {
            setCell_(sh2, r._row, 'status', 'REVOKED');
            setCell_(sh2, r._row, 'revoked_at', nowIso_());
          }
        });
      }
      return { ok: true, mode: mode, count: target.length };
    } finally {
      lock3.releaseLock();
    }
  }

  if (action === 'admin.assign') {
    requireAdmin_(body);
    var v = normalizeAssignment_(body);
    var lockA = LockService.getScriptLock();
    lockA.waitLock(20000);
    try {
      var rowsA = readRows_();
      var aliveA = rowsA.filter(function (r) { return r.status === 'PENDING' || r.status === 'CONFIRMED'; });
      var oldA = aliveA.filter(function (r) { return r.handle === v.handle; })[0];
      if (oldA) return { ok: false, code: 'HANDLE_TAKEN', existing: publicRow_(oldA) };

      var countsA = dongCounts_(rowsA);
      var dongA = v.dong;
      if (!dongA) {
        var leastA = Math.min.apply(null, DONGS_.map(function (d) { return countsA[d]; }));
        var tiesA = DONGS_.filter(function (d) { return countsA[d] === leastA; });
        dongA = tiesA[Math.floor(Math.random() * tiesA.length)];
      }
      var takenA = {};
      aliveA.forEach(function (r) { takenA[r.unit_code] = true; });
      var freeA = [];
      for (var f = v.minFloor; f <= v.maxFloor; f++) {
        for (var n = 1; n <= 10; n++) {
          if (!takenA[dongA + '-' + f + '-' + n]) freeA.push({ floor: f, unit: n });
        }
      }
      if (!freeA.length) fail_('NO_UNIT');
      var pickA = freeA[Math.floor(Math.random() * freeA.length)];
      var codeA = dongA + '-' + pickA.floor + '-' + pickA.unit;
      var noA = '';
      if (v.status === 'CONFIRMED') noA = '10K-' + ('0000' + (maxSeq_(rowsA) + 1)).slice(-4);
      var recA = {
        id: 'ap_' + Utilities.getUuid().slice(0, 12),
        unit_code: codeA, dong: dongA, floor: pickA.floor, unit: pickA.unit,
        handle: v.handle, role: v.role, grade: gradeOf_(pickA.floor),
        status: v.status, resident_no: noA,
        created_at: nowIso_(),
        confirmed_at: v.status === 'CONFIRMED' ? nowIso_() : '',
        revoked_at: ''
      };
      sheet_().appendRow(HEADER.map(function (k) { return recA[k] == null ? '' : recA[k]; }));
      return {
        ok: true, unit: recA, dong: dongA,
        dong_counts: dongCounts_(rowsA.concat([recA])),
        floor_range: [v.minFloor, v.maxFloor]
      };
    } finally {
      lockA.releaseLock();
    }
  }

  fail_('UNKNOWN');
}

function maxSeq_(rows) {
  var max = 0;
  rows.forEach(function (r) {
    var m = /^10K-(\d+)$/.exec(String(r.resident_no || ''));
    if (m) max = Math.max(max, parseInt(m[1], 10));
  });
  return max;
}

function setCell_(sh, row, key, value) {
  var col = HEADER.indexOf(key) + 1;
  if (col > 0) sh.getRange(row, col).setValue(value);
}
