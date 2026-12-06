/* ============================================================
   최후의 아파트 1만 · 메인 페이지 로직
   ============================================================ */
(function () {
  'use strict';

  var DONGS = DB.DONGS;
  var TOTAL = DB.TOTAL_UNITS;
  var ROYAL_CAPACITY = DONGS.length * 11 * DB.UNITS_PER_FLOOR; // 90~100F · 1,100세대

  var state = {
    units: {},          // unit_code -> record (PENDING / CONFIRMED)
    dong: 'A',
    zone: 'royal',
    q: '',
    selected: null,     // {dong, floor, unit}
    mode: 'apply',      // apply | view | mystery
    cardData: null,
    loading: true,
    lastSignature: ''
  };

  var $ = function (id) { return document.getElementById(id); };
  var applyErrorToken = 0; // 중복 안내 비동기 경합 방지용 토큰

  /* ---------------- 유틸 ---------------- */
  var toastTimer = null;
  function toast(msg, isError) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle('err', !!isError);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3200);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }
  function zoneRange(zone) {
    if (zone === 'royal') return [100, 90];
    if (zone === 'mid') return [89, 50];
    if (zone === 'low') return [49, 1];
    return [100, 1];
  }
  function openModal(id) {
    var el = $(id);
    if (!el) return;
    el.classList.add('open');
    document.body.style.overflow = 'hidden';
  }
  function closeModal(id) {
    var el = $(id);
    if (!el) return;
    el.classList.remove('open');
    document.body.style.overflow = '';
  }
  function closeAllModals() {
    ['apply-modal', 'card-modal', 'lookup-modal'].forEach(closeModal);
  }

  /* ---------------- 데이터 ---------------- */
  function setUnits(list) {
    var map = {};
    (list || []).forEach(function (u) { map[u.unit_code] = u; });
    state.units = map;
  }

  function refresh(options) {
    var silent = options && options.silent;
    return DB.listUnits().then(function (list) {
      var sig = JSON.stringify(list.map(function (u) { return [u.unit_code, u.status, u.resident_no, u.handle]; }).sort());
      setUnits(list);
      state.loading = false;
      if (!silent || sig !== state.lastSignature) {
        state.lastSignature = sig;
        renderAll();
      }
      document.body.dataset.ready = '1';
    }).catch(function (e) {
      state.loading = false;
      renderAll();
      document.body.dataset.ready = '1';
      if (!silent) toast(DB.errorMessage(e), true);
    });
  }

  function counts() {
    var confirmed = [], pending = [];
    Object.keys(state.units).forEach(function (code) {
      var u = state.units[code];
      if (u.status === 'CONFIRMED') confirmed.push(u);
      else if (u.status === 'PENDING') pending.push(u);
    });
    return { confirmed: confirmed, pending: pending };
  }

  /* ---------------- 렌더 ---------------- */
  function renderAll() {
    var c = counts();
    var confirmed = c.confirmed, pending = c.pending;
    var occ = confirmed.length;
    var royalOcc = confirmed.filter(function (u) { return u.floor >= 90; }).length;

    $('occ-count').textContent = occ.toLocaleString();
    $('rem-count').textContent = Math.max(0, TOTAL - occ).toLocaleString();
    $('confirmed-count').textContent = occ.toLocaleString();
    $('pending-count').textContent = pending.length.toLocaleString();
    $('pct-text').textContent = ((occ / TOTAL) * 100).toFixed(3) + '%';
    $('royal-count').textContent = royalOcc.toLocaleString() + ' / ' + ROYAL_CAPACITY.toLocaleString();
    $('progress-fill').style.width = Math.min(100, (occ / TOTAL) * 100) + '%';
    $('progress-bar').setAttribute('aria-valuenow', String(occ));

    if (state.loading) {
      $('live-badge-text').textContent = '입주 명부 불러오는 중…';
    } else if (pending.length) {
      $('live-badge-text').textContent = '입주 청약 실시간 가동 중 · 임시 ' + pending.length + '세대 대기';
    } else {
      $('live-badge-text').textContent = '입주 청약 실시간 가동 중';
    }

    renderDongs();
    renderTower();
    renderFeed();
  }

  function renderDongs() {
    var strip = $('dong-strip');
    strip.innerHTML = '';
    DONGS.forEach(function (d) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dong-btn' + (d === state.dong ? ' active' : '');
      btn.textContent = d + '동';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', d === state.dong ? 'true' : 'false');
      btn.addEventListener('click', function () {
        state.dong = d;
        renderDongs();
        renderTower();
      });
      strip.appendChild(btn);
    });
    var allPills = document.querySelectorAll('.zone-btn');
    Array.prototype.forEach.call(allPills, function (b) {
      b.classList.toggle('active', b.getAttribute('data-zone') === state.zone);
    });
  }

  function renderTower() {
    var wrap = $('floors-wrap');
    wrap.innerHTML = '';
    var zone = state.q ? 'all' : state.zone;
    var range = zoneRange(zone);
    var q = state.q.trim().toLowerCase();
    var shown = 0, filledInView = 0;

    $('tower-title').textContent = state.dong + '동 입주 배치도';
    $('tower-sub').textContent = (zone === 'all' ? '1~100층' : range[1] + '~' + range[0] + '층') + ' · 1~10호';

    var frag = document.createDocumentFragment();
    for (var f = range[0]; f >= range[1]; f--) {
      var row = document.createElement('div');
      row.className = 'floor-row';

      var lbl = document.createElement('div');
      lbl.className = 'floor-num' + (f >= 90 ? ' royal' : '');
      lbl.textContent = f + 'F';
      row.appendChild(lbl);

      for (var h = 1; h <= DB.UNITS_PER_FLOOR; h++) {
        var code = DB.unitCode(state.dong, f, h);
        var rec = state.units[code];
        var cell = document.createElement('button');
        cell.type = 'button';
        var isRoyal = f >= 90;
        var cls = 'unit';
        if (rec && rec.status === 'CONFIRMED') cls += isRoyal ? ' royal-occ' : ' occupied';
        else if (rec && rec.status === 'PENDING') cls += ' pending';
        else if (isRoyal) cls += ' royal-empty';

        if (q) {
          var hit = code.toLowerCase().indexOf(q) !== -1 ||
            (f + '층').indexOf(q) !== -1 || (f + 'f').indexOf(q) !== -1 ||
            (rec && ((rec.handle || '').toLowerCase().indexOf(q) !== -1 || (rec.role || '').toLowerCase().indexOf(q) !== -1));
          if (!hit) cls += ' dim';
        }

        cell.className = cls;
        cell.textContent = rec ? (rec.status === 'CONFIRMED' ? '●' : '◌') : String(h);
        cell.title = DB.unitText(state.dong, f, h) + (rec ? ' · ' + (rec.status === 'CONFIRMED' ? '정식 입주 ' : '임시 대기 ') + rec.handle : ' · 빈 세대');
        cell.setAttribute('aria-label', cell.title);
        (function (floor, unitNo, record) {
          cell.addEventListener('click', function () { onUnitClick(floor, unitNo, record); });
        })(f, h, rec);
        row.appendChild(cell);
        shown++;
        if (rec) filledInView++;
      }
      frag.appendChild(row);
    }
    wrap.appendChild(frag);
    $('zone-foot-count').textContent = '현재 구간 ' + shown.toLocaleString() + '세대 중 ' + filledInView.toLocaleString() + '세대 신청/입주.';
  }

  function renderFeed() {
    var c = counts().confirmed;
    var q = state.q.trim().toLowerCase();
    var list = c.filter(function (u) {
      if (!q) return true;
      return (u.handle || '').toLowerCase().indexOf(q) !== -1 ||
        (u.role || '').toLowerCase().indexOf(q) !== -1 ||
        (u.unit_code || '').toLowerCase().indexOf(q) !== -1;
    }).sort(function (a, b) {
      return String(b.confirmed_at || '').localeCompare(String(a.confirmed_at || ''));
    });

    $('feed-cnt').textContent = list.length.toLocaleString() + '세대';
    var feed = $('feed-list');
    if (!list.length) {
      feed.innerHTML = '<div class="empty-feed">아직 정식 입주자가 없습니다.<br />빈 창문을 눌러 첫 입주민이 되어 보세요.</div>';
      return;
    }
    feed.innerHTML = '';
    list.slice(0, 60).forEach(function (u) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'res-item';
      item.innerHTML =
        '<span class="res-top">' +
        '<span class="res-unit">' + esc(u.dong + '동 ' + u.floor + '층 ' + u.unit + '호') + '</span>' +
        '<span class="res-tag' + (u.floor >= 90 ? '' : ' general') + '">' + (u.floor >= 90 ? '로열' : (DB.GRADE_LABEL[u.grade] || '일반')) + '</span>' +
        '</span>' +
        '<span class="res-handle">' + esc(u.handle) + '</span>' +
        '<span class="res-role">' + esc(u.role) + '</span>';
      item.addEventListener('click', function () { showCard(u); });
      feed.appendChild(item);
    });
  }

  /* ---------------- 신청 모달 ---------------- */
  function gradeFor(floor) { return DB.gradeOf(floor); }

  function openApply(floor, unitNo, record) {
    state.selected = { dong: state.dong, floor: floor, unit: unitNo };
    state.mode = record ? 'view' : 'apply';

    var title = DB.unitText(state.dong, floor, unitNo);
    $('apply-title').textContent = (record ? (record.status === 'CONFIRMED' ? '🔑 ' : '⏳ ') : '') + title;
    $('apply-sub').textContent = (floor >= 90 ? '로열층 · ' : '') + (record
      ? (record.status === 'CONFIRMED' ? '정식 입주 완료' : '임시 입주권 대기 중')
      : '빈 세대');

    var grade = gradeFor(floor);
    var gb = $('apply-grade');
    gb.textContent = DB.GRADE_LINE[grade];
    gb.classList.toggle('royal', grade === 'ROYAL');

    $('inp-handle').value = record ? record.handle : '';
    $('inp-role').value = record ? record.role : '';
    $('inp-handle').readOnly = !!record;
    $('inp-role').readOnly = !!record;
    applyErrorToken++;
    var errorEl = $('apply-error');
    errorEl.innerHTML = '';
    errorEl.hidden = true;

    var submit = $('btn-apply');
    submit.textContent = record ? (record.status === 'CONFIRMED' ? '입주권 카드 보기' : '임시 입주권 카드 보기') : '임시 입주권 받기';
    submit.dataset.mode = record ? 'view' : 'apply';
    $('apply-form').dataset.unit = DB.unitCode(state.dong, floor, unitNo);
    openModal('apply-modal');
    if (!record) setTimeout(function () { $('inp-handle').focus(); }, 60);
  }

  function onUnitClick(floor, unitNo, record) {
    if (record) { openApply(floor, unitNo, record); return; }
    openApply(floor, unitNo, null);
  }

  /* ---------------- 중복 신청 안내 (이미 신청한 동·호수) ---------------- */
  var STATUS_TEXT = {
    PENDING: '임시 입주권 대기',
    CONFIRMED: '정식 입주권',
    REVOKED: '회수된 입주권'
  };

  function findActiveByHandle(handle) {
    var h = DB.normalizeHandle(handle);
    if (!h) return null;
    var codes = Object.keys(state.units);
    for (var i = 0; i < codes.length; i++) {
      var u = state.units[codes[i]];
      if (u && u.status !== 'REVOKED' && DB.normalizeHandle(u.handle) === h) return u;
    }
    return null;
  }

  function renderHandleTaken(rec, errorEl, token) {
    if (token !== applyErrorToken) return;
    var unitText = DB.unitText(rec.dong, rec.floor, rec.unit);
    errorEl.innerHTML = '';

    var line = document.createElement('span');
    line.className = 'err-line';
    line.innerHTML = '이미 신청한 세대가 있어요: <b>' + esc(unitText) + '</b> (' +
      esc(STATUS_TEXT[rec.status] || '신청 완료') + ').';
    errorEl.appendChild(line);

    var hint = document.createElement('span');
    hint.className = 'err-hint';
    hint.textContent = '「내 입주권」에서 카드를 다시 확인할 수 있습니다.';
    errorEl.appendChild(hint);

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'btn-show-mine';
    btn.className = 'err-goto';
    btn.textContent = '내 입주권 보기';
    btn.addEventListener('click', function () {
      closeModal('apply-modal');
      showCard(rec);
    });
    errorEl.appendChild(btn);

    errorEl.hidden = false;
  }

  // 이미 로드된 목록(state.units) → 없으면 DB.lookup 으로 기존 신청을 찾아 안내
  function showHandleTaken(handle, errorEl) {
    var token = ++applyErrorToken;
    var rec = findActiveByHandle(handle);
    if (rec) { renderHandleTaken(rec, errorEl, token); return; }
    errorEl.textContent = DB.MESSAGES.HANDLE_TAKEN;
    errorEl.hidden = false;
    DB.lookup(handle).then(function (found) {
      if (found && found.status !== 'REVOKED' && found.dong != null) renderHandleTaken(found, errorEl, token);
    }).catch(function () { /* 조회 실패 시 기본 문구 유지 */ });
  }

  $('apply-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (state.mode === 'view') {
      // 이미 신청된 세대 → 카드 보기
      var code = $('apply-form').dataset.unit;
      var rec = state.units[code];
      if (rec) { closeModal('apply-modal'); showCard(rec); }
      return;
    }
    if (!state.selected) return;
    var payload = {
      dong: state.selected.dong,
      floor: state.selected.floor,
      unit: state.selected.unit,
      handle: $('inp-handle').value,
      role: $('inp-role').value
    };
    var errorEl = $('apply-error');
    applyErrorToken++;
    errorEl.textContent = '';
    errorEl.hidden = true;

    try {
      DB.validateApplication(payload);
    } catch (err) {
      errorEl.textContent = DB.errorMessage(err);
      errorEl.hidden = false;
      return;
    }

    var btn = $('btn-apply');
    btn.disabled = true;
    btn.textContent = '입주권 발급 중…';

    DB.apply(payload).then(function (rec) {
      state.units[rec.unit_code] = rec;
      closeModal('apply-modal');
      renderAll();
      toast('임시 입주권이 발급되었습니다. 카드를 저장해 두세요!');
      showCard(rec);
    }).catch(function (err) {
      var code = DB.errorCode(err);
      if (code === 'HANDLE_TAKEN') {
        showHandleTaken(payload.handle, errorEl);
      } else {
        errorEl.textContent = DB.errorMessage(err);
        errorEl.hidden = false;
      }
      if (code === 'UNIT_TAKEN' || code === 'HANDLE_TAKEN') refresh({ silent: true });
    }).then(function () {
      btn.disabled = false;
      btn.textContent = state.mode === 'view' ? '카드 보기' : '임시 입주권 받기';
    });
  });

  /* ---------------- 카드 ---------------- */
  function showCard(rec) {
    state.cardData = rec;
    var st = (LastAptCard.STATUS[rec.status] || LastAptCard.STATUS.PENDING);
    $('card-title').textContent = st.title;
    $('card-sub').textContent = DB.unitText(rec.dong, rec.floor, rec.unit) + ' · ' + rec.handle;
    var note;
    if (rec.status === 'CONFIRMED') {
      note = '정식 입주권입니다. 입주번호 ' + (rec.resident_no || '—') + '. 이미지로 저장해 보관하세요.';
    } else if (rec.status === 'REVOKED') {
      note = '회수된 입주권입니다. 다시 입주하려면 빈 호수에 새로 신청해 주세요.';
    } else {
      note = '아직 임시 입주권입니다. @lastapt_10k 팔로우 확인 후 정식으로 바뀝니다.';
    }
    $('card-note').textContent = note;
    $('card-more').hidden = rec.status !== 'PENDING';

    var canvas = $('card-canvas');
    var draw = function () { LastAptCard.render(canvas, rec); };
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(draw).catch(draw);
      draw();
    } else {
      draw();
    }
    openModal('card-modal');
  }

  $('btn-download').addEventListener('click', function () {
    var btn = $('btn-download');
    if (!state.cardData) return;
    btn.disabled = true;
    btn.textContent = '저장 중…';
    var canvas = $('card-canvas');
    LastAptCard.render(canvas, state.cardData);
    LastAptCard.download(canvas, state.cardData).then(function () {
      toast('PNG 카드를 저장했습니다.');
    }).catch(function () {
      toast('카드 저장에 실패했습니다. 다시 시도해 주세요.', true);
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '⬇ PNG로 저장';
    });
  });

  /* ---------------- 내 입주권 조회 ---------------- */
  function openLookup(prefill) {
    $('lookup-handle').value = prefill || '';
    $('lookup-error').hidden = true;
    openModal('lookup-modal');
    if (!prefill) setTimeout(function () { $('lookup-handle').focus(); }, 60);
  }
  $('btn-lookup-open').addEventListener('click', function () { openLookup(''); });

  $('lookup-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var handle = $('lookup-handle').value;
    var errorEl = $('lookup-error');
    errorEl.hidden = true;
    var btn = $('lookup-form').querySelector('button[type="submit"]');
    btn.disabled = true;
    DB.lookup(handle).then(function (rec) {
      closeModal('lookup-modal');
      showCard(rec);
    }).catch(function (err) {
      errorEl.textContent = DB.errorMessage(err);
      errorEl.hidden = false;
    }).then(function () { btn.disabled = false; });
  });

  /* ---------------- 101F 0호 ---------------- */
  $('mystery-btn').addEventListener('click', function () {
    state.selected = null;
    state.mode = 'mystery';
    $('apply-title').textContent = '⚠️ 101층 관리소장실 (0호)';
    $('apply-sub').textContent = '시스템 기록에 없는 최상층 특수 구역';
    var gb = $('apply-grade');
    gb.textContent = 'UNKNOWN · 등급 미상';
    gb.classList.add('royal');
    $('inp-handle').value = '??? (관리소장)';
    $('inp-role').value = '성문 개폐 권한 보유 · 입주 일시 불명';
    $('inp-handle').readOnly = true;
    $('inp-role').readOnly = true;
    applyErrorToken++;
    $('apply-error').innerHTML = '';
    $('apply-error').hidden = true;
    var submit = $('btn-apply');
    submit.textContent = '닫기';
    submit.dataset.mode = 'mystery';
    $('apply-form').dataset.unit = '';
    openModal('apply-modal');
  });

  /* ---------------- 필터 ---------------- */
  Array.prototype.forEach.call(document.querySelectorAll('.zone-btn'), function (btn) {
    btn.addEventListener('click', function () {
      state.zone = btn.getAttribute('data-zone');
      Array.prototype.forEach.call(document.querySelectorAll('.zone-btn'), function (b) {
        b.classList.toggle('active', b === btn);
      });
      renderTower();
    });
  });

  var searchTimer = null;
  $('search-input').addEventListener('input', function (e) {
    clearTimeout(searchTimer);
    var v = e.target.value;
    searchTimer = setTimeout(function () {
      state.q = v;
      renderTower();
      renderFeed();
    }, 120);
  });

  /* ---------------- 모달 닫기 공통 ---------------- */
  Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (btn) {
    btn.addEventListener('click', function () { closeModal(btn.getAttribute('data-close')); });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.modal-bg'), function (bg) {
    bg.addEventListener('mousedown', function (e) {
      if (e.target === bg) closeModal(bg.id);
    });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeAllModals();
  });

  // 신청 모달에서 '닫기'가 아닌 '보기' 모드의 제출 버튼 처리
  $('btn-apply').addEventListener('click', function (e) {
    if (state.mode === 'mystery') { e.preventDefault(); closeModal('apply-modal'); }
  });

  /* ---------------- 시작 ---------------- */
  function boot() {
    var footMode = $('foot-mode');
    if (footMode) {
      if (DB.backend === 'mock') {
        footMode.textContent = '🧪 데모 모드 · 이 브라우저에만 저장됨';
        footMode.hidden = false;
      } else {
        footMode.textContent = '저장소 ' + DB.backend;
        footMode.hidden = false;
      }
    }
    DB.init().then(function () {
      return refresh();
    }).catch(function (e) {
      state.loading = false;
      renderAll();
      toast(DB.errorMessage(e), true);
    });

    // 30초마다 조용히 최신화 (관리자가 승인하면 자동 반영)
    setInterval(function () {
      if (document.visibilityState === 'visible') refresh({ silent: true });
    }, 30000);
  }

  boot();
})();
