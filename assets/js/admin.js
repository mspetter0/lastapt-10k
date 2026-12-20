/* ============================================================
   최후의 아파트 1만 · 관리자 콘솔 로직
   ============================================================ */
(function () {
  'use strict';

  var TOTAL = DB.TOTAL_UNITS;
  var STORE_KEY = 'lastapt10k.admin-key';

  var state = {
    rows: [],
    tab: 'PENDING',
    q: '',
    selected: new Set(),
    loading: false
  };

  var $ = function (id) { return document.getElementById(id); };

  function toast(msg, isError) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.toggle('err', !!isError);
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.hidden = true; }, 3400);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }
  function fmt(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getMonth() + 1) + '.' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  var STATUS_LABEL = { PENDING: '임시', CONFIRMED: '정식', REVOKED: '회수' };

  /* ---------------- 인증 ---------------- */
  function showDashboard() {
    $('login-view').hidden = true;
    $('dash-view').hidden = false;
    $('btn-logout').hidden = false;
    document.body.dataset.ready = '1';
    loadAll();
  }
  function showLogin(message) {
    $('login-view').hidden = false;
    $('dash-view').hidden = true;
    $('btn-logout').hidden = true;
    document.body.dataset.ready = '1';
    if (message) {
      var el = $('login-error');
      el.textContent = message;
      el.hidden = false;
    }
  }

  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var pw = $('admin-pw').value;
    var errEl = $('login-error');
    errEl.hidden = true;
    if (!pw) { errEl.textContent = '비밀번호를 입력해 주세요.'; errEl.hidden = false; return; }
    var btn = $('btn-login');
    btn.disabled = true;
    btn.textContent = '확인 중…';
    DB.adminLogin(pw).then(function () {
      // 비밀번호 대신 세션 토큰을 보관한다(Supabase). 다른 저장소는 토큰이 곧 비밀번호.
      try { sessionStorage.setItem(STORE_KEY, DB.adminKey() || pw); } catch (e) { }
      $('admin-pw').value = '';
      showDashboard();
      toast('관리자 인증 완료.');
    }).catch(function (err) {
      errEl.textContent = DB.errorMessage(err);
      errEl.hidden = false;
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '잠금 해제';
    });
  });

  $('btn-logout').addEventListener('click', function () {
    try { sessionStorage.removeItem(STORE_KEY); } catch (e) { }
    DB.adminLogout().then(function () {
      DB.setAdminKey('');
      location.reload();
    });
  });

  /* ---------------- 데이터 ---------------- */
  function loadAll() {
    state.loading = true;
    DB.adminList('ALL').then(function (rows) {
      state.rows = (rows || []).slice();
      // 선택된 항목 중 사라진 것 정리
      var ids = {};
      state.rows.forEach(function (r) { ids[r.id] = true; });
      Array.from(state.selected).forEach(function (id) { if (!ids[id]) state.selected.delete(id); });
      renderAll();
    }).catch(function (err) {
      if (DB.errorCode(err) === 'ADMIN_DENIED') {
        try { sessionStorage.removeItem(STORE_KEY); } catch (e) { }
        showLogin('관리자 세션이 만료되었습니다. 다시 인증해 주세요.');
      } else {
        toast(DB.errorMessage(err), true);
      }
    }).then(function () { state.loading = false; });
  }

  function countBy(status) {
    return state.rows.filter(function (r) { return r.status === status; }).length;
  }

  function renderAll() {
    var confirmed = countBy('CONFIRMED');
    var pending = countBy('PENDING');
    var revoked = countBy('REVOKED');
    $('st-confirmed').textContent = confirmed.toLocaleString();
    $('st-pending').textContent = pending.toLocaleString();
    $('st-remain').textContent = Math.max(0, TOTAL - confirmed).toLocaleString();
    $('st-revoked').textContent = revoked.toLocaleString();
    $('tab-pending').textContent = pending.toLocaleString();
    $('tab-confirmed').textContent = confirmed.toLocaleString();
    $('tab-revoked').textContent = revoked.toLocaleString();
    $('tab-all').textContent = state.rows.length.toLocaleString();
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === state.tab);
    });
    renderQuickAssign();
    renderList();
  }

  function sortRows(rows) {
    var copy = rows.slice();
    if (state.tab === 'PENDING') {
      copy.sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); });
    } else {
      copy.sort(function (a, b) {
        return String(b.confirmed_at || b.created_at).localeCompare(String(a.confirmed_at || a.created_at));
      });
    }
    return copy;
  }

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    var rows = state.rows.filter(function (r) {
      if (state.tab !== 'ALL' && r.status !== state.tab) return false;
      if (!q) return true;
      var hay = [
        r.handle, r.role, r.unit_code,
        r.dong + '동', r.floor + '층', r.unit + '호',
        r.dong + '-' + r.floor + '-' + r.unit,
        r.resident_no || ''
      ].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
    return sortRows(rows);
  }

  function renderList() {
    var rows = visibleRows();
    var list = $('admin-list');
    list.innerHTML = '';

    if (!rows.length) {
      list.innerHTML = '<div class="admin-empty">' +
        (state.tab === 'PENDING' ? '대기 중인 임시 입주권이 없습니다. 새 신청이 들어오면 여기에 표시됩니다.' : '조건에 맞는 세대가 없습니다.') +
        '</div>';
    } else {
      var frag = document.createDocumentFragment();
      rows.forEach(function (r) { frag.appendChild(rowEl(r)); });
      list.appendChild(frag);
    }
    $('list-count').textContent = rows.length.toLocaleString();
    updateBulkBar();
  }

  function rowEl(r) {
    var el = document.createElement('div');
    el.className = 'admin-row ' + r.status.toLowerCase();
    el.dataset.id = r.id;

    var check = document.createElement('span');
    check.className = 'c-check';
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = state.selected.has(r.id);
    cb.setAttribute('aria-label', '선택');
    cb.addEventListener('change', function () {
      if (cb.checked) state.selected.add(r.id); else state.selected.delete(r.id);
      updateBulkBar();
    });
    check.appendChild(cb);

    var unit = document.createElement('span');
    unit.className = 'c-unit';
    unit.textContent = r.dong + '동 ' + r.floor + '층 ' + r.unit + '호';
    if (r.status === 'CONFIRMED' && r.resident_no) {
      var no = document.createElement('span');
      no.className = 'resident-no';
      no.textContent = r.resident_no;
      unit.appendChild(no);
    }

    var grade = document.createElement('span');
    grade.className = 'c-grade';
    var chip = document.createElement('span');
    var g = DB.tierOf(r.floor);
    chip.className = 'grade-chip ' + g.toLowerCase();
    chip.textContent = DB.TIER_LABEL[g] || g;
    grade.appendChild(chip);

    var handle = document.createElement('span');
    handle.className = 'c-handle';
    var line = document.createElement('span');
    line.className = 'handle-line';
    var name = document.createElement('span');
    name.className = 'handle-name';
    name.textContent = r.handle;
    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'h-btn';
    copyBtn.title = '아이디 복사';
    copyBtn.setAttribute('aria-label', r.handle + ' 복사');
    copyBtn.textContent = '⧉';
    copyBtn.addEventListener('click', function () { copyText(r.handle); });
    var link = document.createElement('a');
    link.className = 'h-btn';
    link.href = 'https://instagram.com/' + String(r.handle || '').replace(/^@/, '');
    link.target = '_blank';
    link.rel = 'noopener';
    link.title = '인스타그램에서 열기';
    link.setAttribute('aria-label', r.handle + ' 인스타그램에서 열기');
    link.textContent = '↗';
    line.appendChild(name);
    line.appendChild(copyBtn);
    line.appendChild(link);
    handle.appendChild(line);

    var role = document.createElement('span');
    role.className = 'c-role';
    role.textContent = r.role || '—';
    role.title = r.role || '';

    var date = document.createElement('span');
    date.className = 'c-date';
    date.textContent = fmt(r.status === 'CONFIRMED' ? (r.confirmed_at || r.created_at) : r.created_at);

    var status = document.createElement('span');
    status.className = 'c-status';
    var sc = document.createElement('span');
    sc.className = 'status-chip ' + r.status;
    sc.textContent = STATUS_LABEL[r.status] || r.status;
    status.appendChild(sc);

    var actions = document.createElement('span');
    actions.className = 'c-actions';
    if (r.status === 'PENDING') {
      actions.appendChild(actionBtn('승인', 'approve', function () { approveRows([r.id]); }));
      actions.appendChild(actionBtn('수정', '', function () { openEdit(r); }));
      actions.appendChild(actionBtn('회수', 'danger', function () { revokeRows([r.id]); }));
    } else if (r.status === 'CONFIRMED') {
      actions.appendChild(actionBtn('수정', '', function () { openEdit(r); }));
      actions.appendChild(actionBtn('회수', 'danger', function () { revokeRows([r.id]); }));
    } else {
      actions.appendChild(actionBtn('삭제', 'danger', function () { deleteRows([r.id]); }));
    }

    [check, unit, grade, handle, role, date, status, actions].forEach(function (node) { el.appendChild(node); });
    return el;
  }

  function actionBtn(label, kind, fn) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn-mini ' + (kind || '');
    b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }

  /* ---------------- 댓글 간편 입주 (부족한 동 랜덤 배정) ---------------- */
  // 2026-12-11부터: 인스타 댓글에 호수 없이 직업·도구만 남긴 팔로워를 관리자가 바로 입주시킨다.
  //  · 동 자동 = 살아있는 세대가 가장 적은 동(동률이면 랜덤) → 그 동의 빈 호실 중 하나를 랜덤 배정
  //  · 공개 신청(apply_unit)의 기기·IP 제한을 타지 않는다(관리자 키 인증).
  var QA_RANGES = { '1-100': [1, 100], '90-100': [90, 100], '65-100': [65, 100], '1-34': [1, 34] };
  // 플랫폼 제재 위험이 있는 역할 표현 — 차단이 아니라 경고 후 확인(관리자 재냥).
  var QA_BAD_WORDS = [
    // ① 성인·유흥·성매매
    '포주', '창녀', '성매매', '매춘', '조건만남', '콜걸', '야동', '섹스', '유흥', '접대부', '룸빵',
    // ② 마약·불법 약물
    '마약', '대마', '필로폰', '히로뽕', '코카인', '엑스터시',
    // ③ 자해·자살·테러·극단적 폭력
    '자살', '자해', '테러', '칼부림', '살인', '학살',
    // ④ 혐오·차별·패드립
    '패드립', '김치녀', '한남충', '틀딱', '장애충', '쪽바리', '짱깨', '조센징',
    // ⑤ 실제 범죄·불법 홍보
    '도박', '보이스피싱', '불법대출', '총기'
  ];

  function forbiddenWords(role) {
    var text = String(role || '').toLowerCase();
    return QA_BAD_WORDS.filter(function (w) { return text.indexOf(w) !== -1; });
  }

  function unitLabel(u) {
    return u.dong + '동 ' + u.floor + '층 ' + u.unit + '호';
  }

  function initQuickAssign() {
    var sel = $('qa-dong');
    if (!sel) return;
    sel.innerHTML = '';
    var auto = document.createElement('option');
    auto.value = '';
    auto.textContent = '자동 — 부족한 동 우선';
    sel.appendChild(auto);
    DB.DONGS.forEach(function (d) {
      var o = document.createElement('option');
      o.value = d;
      o.textContent = d + '동';
      sel.appendChild(o);
    });
    $('qa-form').addEventListener('submit', submitQuickAssign);
  }

  function renderQuickAssign() {
    var box = $('qa-dongs');
    if (!box) return;
    var counts = DB.dongCounts(state.rows);
    var least = DB.leastDongs(state.rows);
    box.innerHTML = '';
    DB.DONGS.forEach(function (d) {
      var chip = document.createElement('span');
      chip.className = 'qa-dong' + (least.indexOf(d) !== -1 ? ' least' : '');
      chip.setAttribute('title', d + '동 ' + counts[d] + '세대');
      var k = document.createElement('b');
      k.textContent = d;
      var c = document.createElement('span');
      c.textContent = String(counts[d]);
      chip.appendChild(k);
      chip.appendChild(c);
      box.appendChild(chip);
    });
    $('qa-least').textContent = '가장 적은 동 ' + least.join('·') + '동 · ' + counts[least[0]] + '세대';
    Array.prototype.forEach.call($('qa-dong').options, function (o) {
      if (!o.value) {
        o.textContent = '자동 — 부족한 동 우선 (' + least.join('·') + '동)';
      } else {
        o.textContent = o.value + '동 (' + counts[o.value] + '세대)';
      }
    });
  }

  function qaError(msg) {
    var el = $('qa-error');
    el.textContent = msg;
    el.hidden = false;
  }

  function submitQuickAssign(e) {
    e.preventDefault();
    var errEl = $('qa-error');
    errEl.hidden = true;
    var range = QA_RANGES[$('qa-range').value] || QA_RANGES['1-100'];

    var v;
    try {
      v = DB.normalizeAssignment({
        handle: $('qa-handle').value,
        role: $('qa-role').value,
        dong: $('qa-dong').value,
        status: $('qa-status').value,
        minFloor: range[0],
        maxFloor: range[1]
      });
    } catch (err) {
      qaError(DB.errorMessage(err));
      return;
    }

    // 1인 1세대 — 이미 입주·대기 중이면 기존 세대를 알려 준다(서버도 한 번 더 막는다).
    var old = state.rows.filter(function (u) {
      return u.handle === v.handle && (u.status === 'PENDING' || u.status === 'CONFIRMED');
    })[0];
    if (old) {
      qaError(v.handle + ' 님은 이미 ' + unitLabel(old) + '에 ' +
        (old.status === 'CONFIRMED' ? '정식 입주' : '임시 대기') +
        (old.resident_no ? ' (' + old.resident_no + ')' : '') + ' 상태입니다. 1인 1세대 원칙으로 새로 배정할 수 없습니다.');
      return;
    }

    var bad = forbiddenWords(v.role);
    if (bad.length) {
      var msg = '금칙 표현이 포함된 것 같습니다: "' + bad.join('", "') + '"\n' +
        '성인·유흥 / 마약 / 자해·폭력 / 혐오·차별 / 불법 홍보 표현은 인스타그램 제재 위험이 있습니다.\n' +
        '표현을 순화해서 다시 적는 것을 권합니다.\n\n그대로 배정할까요?';
      if (!window.confirm(msg)) { $('qa-handle').focus(); return; }
    }

    var btn = $('btn-qa-assign');
    btn.disabled = true;
    btn.textContent = '배정 중…';
    DB.adminAssign(v).then(function (res) {
      if (res && res.ok === false) {
        if (res.code === 'HANDLE_TAKEN' && res.existing) {
          qaError(v.handle + ' 님은 이미 ' + unitLabel(res.existing) + '에 ' +
            (res.existing.status === 'CONFIRMED' ? '정식 입주' : '임시 대기') + ' 상태입니다. 1인 1세대 원칙으로 새로 배정할 수 없습니다.');
        } else {
          qaError('배정하지 못했습니다. (' + (res.code || 'UNKNOWN') + ')');
        }
        return;
      }
      var u = (res && res.unit) || res;
      showQAResult(u);
      $('qa-handle').value = '';
      $('qa-role').value = '';
      state.selected.clear();
      loadAll();
      toast('배정 완료 · ' + unitLabel(u));
    }).catch(function (err) {
      qaError(DB.errorMessage(err));
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '🎲 랜덤 배정';
    });
  }

  function showQAResult(u) {
    var box = $('qa-result');
    if (!box) return;
    box.hidden = false;
    box.innerHTML = '';

    var badge = document.createElement('span');
    badge.className = 'qa-result-badge' + (u.status === 'PENDING' ? ' pending' : '');
    badge.textContent = u.status === 'PENDING' ? '임시 대기로 배정' : '정식 입주 완료';

    var unit = document.createElement('b');
    unit.className = 'qa-result-unit';
    unit.textContent = unitLabel(u);

    var meta = document.createElement('span');
    meta.className = 'qa-result-meta';
    var tier = DB.tierOf(u.floor);
    meta.textContent = (DB.TIER_LABEL[tier] || tier) + ' · ' + u.handle + ' · ' + u.role +
      (u.resident_no ? ' · ' + u.resident_no : '');

    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-mini';
    copyBtn.textContent = '⧉ 결과 복사';
    copyBtn.addEventListener('click', function () {
      copyText(u.handle + ' · ' + unitLabel(u) + ' · ' + (u.resident_no || '임시 대기') + ' · ' + u.role);
    });

    box.appendChild(badge);
    box.appendChild(unit);
    box.appendChild(meta);
    box.appendChild(copyBtn);
  }

  /* ---------------- 선택/일괄 ---------------- */
  function updateBulkBar() {
    var rows = visibleRows();
    var visibleSelected = rows.filter(function (r) { return state.selected.has(r.id); });
    $('bulk-count').textContent = '선택 ' + state.selected.size;
    $('check-all').checked = rows.length > 0 && visibleSelected.length === rows.length;
    $('btn-bulk-approve').disabled = !Array.from(state.selected).some(function (id) {
      var r = state.rows.find(function (x) { return x.id === id; });
      return r && r.status === 'PENDING';
    });
    $('btn-bulk-revoke').disabled = state.selected.size === 0;
  }

  $('check-all').addEventListener('change', function (e) {
    var rows = visibleRows();
    if (e.target.checked) rows.forEach(function (r) { state.selected.add(r.id); });
    else rows.forEach(function (r) { state.selected.delete(r.id); });
    renderList();
  });

  $('btn-bulk-approve').addEventListener('click', function () {
    var ids = Array.from(state.selected).filter(function (id) {
      var r = state.rows.find(function (x) { return x.id === id; });
      return r && r.status === 'PENDING';
    });
    if (!ids.length) { toast('승인할 임시 신청을 선택해 주세요.', true); return; }
    approveRows(ids);
  });

  $('btn-bulk-revoke').addEventListener('click', function () {
    var ids = Array.from(state.selected);
    if (!ids.length) return;
    revokeRows(ids);
  });

  function approveRows(ids) {
    var msg = ids.length + '건을 정식 입주권으로 승인할까요?\n인스타그램 팔로우 확인을 마친 신청만 승인해 주세요.';
    if (!window.confirm(msg)) return;
    DB.adminApprove(ids).then(function (out) {
      var list = out || [];
      state.selected.clear();
      toast(list.length + '건 승인 완료' + (list.length ? ' · ' + list.map(function (r) { return r.resident_no; }).join(', ') : ''));
      loadAll();
    }).catch(function (err) { toast(DB.errorMessage(err), true); });
  }

  function revokeRows(ids) {
    var mode = $('revoke-mode').value;
    var label = mode === 'clear' ? '빈 호수로 복원(기록 삭제)' : '입주권 회수(기록 유지)';
    var msg = ids.length + '건을 ' + label + ' 처리할까요?\n' + (mode === 'clear' ? '기록이 삭제되며 되돌릴 수 없습니다.' : '정식 카드는 무효가 됩니다.');
    if (!window.confirm(msg)) return;
    DB.adminRevoke(ids, mode).then(function () {
      state.selected.clear();
      toast(ids.length + '건 ' + (mode === 'clear' ? '빈 호수로 복원했습니다.' : '회수 처리했습니다.'));
      loadAll();
    }).catch(function (err) { toast(DB.errorMessage(err), true); });
  }

  function deleteRows(ids) {
    if (!window.confirm('회수 기록 ' + ids.length + '건을 완전히 삭제할까요?')) return;
    DB.adminRevoke(ids, 'clear').then(function () {
      state.selected.clear();
      toast('기록을 삭제했습니다.');
      loadAll();
    }).catch(function (err) { toast(DB.errorMessage(err), true); });
  }

  /* ---------------- 입주민 정보 수정 (역할 · 호실) ---------------- */
  // 오늘 낮에 정한 '랜덤 배정 후 1회 변경 가능' 운영을 관리자 콘솔에서 바로 처리한다.
  //  · 역할: CONFIRMED·PENDING 세대의 role 만 바꾼다(입주번호·확정일 유지).
  //  · 호실: 비어 있는 호실(공실)로만 옮긴다. 옮겨도 입주번호·핸들·확정일은 그대로다.
  var editing = null;

  function initEditForm() {
    var dongSel = $('edit-dong');
    if (!dongSel) return;
    DONGS_FILL(dongSel);
    var unitSel = $('edit-unitno');
    unitSel.innerHTML = '';
    for (var n = 1; n <= 10; n++) {
      var o = document.createElement('option');
      o.value = String(n);
      o.textContent = n + '호';
      unitSel.appendChild(o);
    }
    $('edit-move').addEventListener('change', function () {
      $('edit-unit-fields').hidden = !$('edit-move').checked;
    });
    $('btn-edit-close').addEventListener('click', closeEdit);
    $('btn-edit-cancel').addEventListener('click', closeEdit);
    $('edit-form').addEventListener('submit', submitEdit);
    $('edit-modal').addEventListener('click', function (e) {
      if (e.target === $('edit-modal')) closeEdit();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('edit-modal').hidden) closeEdit();
    });
  }

  function DONGS_FILL(sel) {
    sel.innerHTML = '';
    DB.DONGS.forEach(function (d) {
      var o = document.createElement('option');
      o.value = d;
      o.textContent = d + '동';
      sel.appendChild(o);
    });
  }

  function openEdit(r) {
    if (!r) return;
    editing = r;
    $('edit-sub').innerHTML = '<b>' + esc(r.handle) + '</b> · ' +
      (r.resident_no ? esc(r.resident_no) + ' · ' : '') + esc(unitLabel(r));
    $('edit-role').value = r.role || '';
    $('edit-move').checked = false;
    $('edit-unit-fields').hidden = true;
    $('edit-dong').value = r.dong;
    $('edit-floor').value = r.floor;
    $('edit-unitno').value = String(r.unit);
    var errEl = $('edit-error');
    errEl.hidden = true;
    errEl.textContent = '';
    $('edit-modal').hidden = false;
    setTimeout(function () { $('edit-role').focus(); }, 30);
  }

  function closeEdit() {
    $('edit-modal').hidden = true;
    editing = null;
  }

  function editError(msg) {
    var el = $('edit-error');
    el.textContent = msg;
    el.hidden = false;
  }

  function submitEdit(e) {
    e.preventDefault();
    if (!editing) return;
    var errEl = $('edit-error');
    errEl.hidden = true;

    var role = DB.normalizeRole($('edit-role').value);
    if (role.length < 2 || role.length > 60) {
      editError('직업·도구를 2~60자로 적어 주세요.');
      return;
    }

    var unitCode = '';
    if ($('edit-move').checked) {
      var dong = $('edit-dong').value;
      var floor = parseInt($('edit-floor').value, 10);
      var unitNo = parseInt($('edit-unitno').value, 10);
      if (!(floor >= 1 && floor <= 100) || !(unitNo >= 1 && unitNo <= 10)) {
        editError('층은 1~100, 호는 1~10 사이로 골라 주세요.');
        return;
      }
      unitCode = DB.unitCode(dong, floor, unitNo);
    }

    var bad = forbiddenWords(role);
    if (bad.length) {
      var warn = '금칙 표현이 포함된 것 같습니다: "' + bad.join('", "') + '"\n' +
        '성인·유흥 / 마약 / 자해·폭력 / 혐오·차별 / 불법 홍보 표현은 인스타그램 제재 위험이 있습니다.\n\n그대로 저장할까요?';
      if (!window.confirm(warn)) return;
    }

    var moving = !!unitCode && unitCode !== editing.unit_code;
    if (moving) {
      var msg = editing.handle + ' 님을 ' + unitLabel(editing) + ' → ' +
        (unitCode.split('-')[0] + '동 ' + parseInt(unitCode.split('-')[1], 10) + '층 ' +
         parseInt(unitCode.split('-')[2], 10) + '호') + ' 로 옮길까요?\n' +
        '목표 호실이 비어 있어야 하며, 입주번호·확정일은 그대로 유지됩니다.';
      if (!window.confirm(msg)) return;
    }

    var btn = $('btn-edit-save');
    btn.disabled = true;
    btn.textContent = '저장 중…';
    DB.adminUpdateResident({ id: editing.id, role: role, unitCode: unitCode || null }).then(function (res) {
      var u = (res && res.unit) || null;
      closeEdit();
      toast(u ? ('수정 완료 · ' + unitLabel(u) + ' · ' + u.role) : '수정했습니다.');
      state.selected.clear();
      loadAll();
    }).catch(function (err) {
      editError(DB.errorMessage(err));
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '저장';
    });
  }

  /* ---------------- 검색 / 탭 ---------------- */
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
    b.addEventListener('click', function () {
      state.tab = b.getAttribute('data-tab');
      state.selected.clear();
      renderAll();
    });
  });

  var searchTimer = null;
  $('admin-search').addEventListener('input', function (e) {
    clearTimeout(searchTimer);
    var v = e.target.value;
    searchTimer = setTimeout(function () {
      state.q = v;
      renderList();
    }, 120);
  });

  $('btn-refresh').addEventListener('click', function () { loadAll(); toast('새로고침했습니다.'); });

  /* ---------------- 복사 ---------------- */
  function copyText(text) {
    var done = function () { toast(text + ' 복사했습니다.'); };
    var fail = function () { toast('복사에 실패했습니다. 길게 눌러 직접 복사해 주세요.', true); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { legacyCopy(text) ? done() : fail(); });
    } else {
      legacyCopy(text) ? done() : fail();
    }
  }
  function legacyCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  /* ---------------- CSV ---------------- */
  $('btn-csv').addEventListener('click', function () {
    var rows = visibleRows();
    if (!rows.length) { toast('내보낼 목록이 없습니다.', true); return; }
    var header = ['상태', '동', '층', '호', '등급', '인스타그램', '역할', '입주번호', '신청일', '확정일', '회수일'];
    var lines = [header.map(csvCell).join(',')];
    rows.forEach(function (r) {
      lines.push([
        STATUS_LABEL[r.status] || r.status,
        r.dong, r.floor, r.unit,
        DB.TIER_LABEL[DB.tierOf(r.floor)] || DB.tierOf(r.floor),
        r.handle, r.role || '',
        r.resident_no || '',
        r.created_at || '', r.confirmed_at || '', r.revoked_at || ''
      ].map(csvCell).join(','));
    });
    var blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var d = new Date();
    var stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'lastapt10k_' + (STATUS_LABEL[state.tab] || '전체') + '_' + stamp + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    toast(rows.length + '건 CSV를 내보냈습니다.');
  });

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    return '"' + s.replace(/"/g, '""') + '"';
  }

  /* ---------------- 시작 ---------------- */
  function boot() {
    $('backend-label').textContent = DB.backend;
    initQuickAssign();
    initEditForm();
    var hints = {
      mock: '데모 모드 · 이 브라우저에만 저장',
      local: '로컬 서버(/api)',
      supabase: 'Supabase REST',
      gas: 'Google Apps Script'
    };
    $('backend-hint').textContent = hints[DB.backend] || '';

    var saved = '';
    try { saved = sessionStorage.getItem(STORE_KEY) || ''; } catch (e) { }
    if (!saved) { showLogin(); return; }

    DB.setAdminKey(saved);
    DB.adminList('PENDING').then(function () {
      showDashboard();
    }).catch(function (err) {
      showLogin(DB.errorCode(err) === 'ADMIN_DENIED' ? '관리자 세션이 만료되었습니다. 다시 인증해 주세요.' : DB.errorMessage(err));
    });
  }

  boot();
})();
