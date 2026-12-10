/* ============================================================
   최후의 아파트 1만 · 메인 페이지 로직
   ============================================================ */
(function () {
  'use strict';

  var DONGS = DB.DONGS;
  var TOTAL = DB.TOTAL_UNITS;
  var ROYAL_CAPACITY = DONGS.length * 11 * DB.UNITS_PER_FLOOR; // 90~100F · 1,100세대

  /* ---------------- 등급(티어) 정의 ---------------- */
  var TIERS = {
    royal: { key: 'royal', name: '로열층', en: 'ROYAL', top: 100, bottom: 90, stars: 5, cap: 11 * 10 * DONGS.length },
    high:  { key: 'high', name: '고층', en: 'HIGH', top: 89, bottom: 65, stars: 4, cap: 25 * 10 * DONGS.length },
    mid:   { key: 'mid', name: '중층', en: 'MIDDLE', top: 64, bottom: 35, stars: 3, cap: 30 * 10 * DONGS.length },
    low:   { key: 'low', name: '저층', en: 'LOW', top: 34, bottom: 1, stars: 2, cap: 34 * 10 * DONGS.length }
  };

  var state = {
    units: {},          // unit_code -> record (PENDING / CONFIRMED)
    dong: 'A',
    zone: 'royal',
    tier: null,         // 등급 보기 (royal|high|mid|low)
    q: '',
    hl: '',             // 강조할 unit_code
    selected: null,     // {dong, floor, unit}
    mode: 'apply',      // apply | view | mystery
    cardData: null,
    loading: true,
    lastSignature: '',
    openCats: {}        // 역할 분류 접기/펼치기 상태
  };

  var $ = function (id) { return document.getElementById(id); };
  var applyErrorToken = 0; // 중복 안내 비동기 경합 방지용 토큰
  var hlTimer = null;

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
    var tier = TIERS[zone];
    return tier ? [tier.top, tier.bottom] : [100, 1];
  }
  function tierRange(t) {
    var tier = TIERS[t];
    return tier ? [tier.top, tier.bottom] : null;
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
    ['apply-modal', 'card-modal', 'lookup-modal', 'device-block-modal', 'ip-limit-modal', 'game-soon-modal'].forEach(closeModal);
  }

  /* ---------------- 기기(브라우저) 중복 신청 방지 ---------------- */
  // 같은 브라우저에서 이미 신청을 마쳤으면, 다른 아이디로 또 신청하지 못하게 막는다.
  // 기존 신청이 회수·삭제되면 기록이 무효가 되어 다시 신청할 수 있다.
  var DEVICE_KEY = 'lastapt10k.device.v1';
  var MYAPP_KEY = 'lastapt10k.myapp.v1';

  function deviceId() {
    try {
      var v = window.localStorage.getItem(DEVICE_KEY);
      if (!v) {
        v = 'dev_' + (window.crypto && window.crypto.randomUUID
          ? window.crypto.randomUUID()
          : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
        window.localStorage.setItem(DEVICE_KEY, v);
      }
      return v;
    } catch (e) { return ''; }
  }

  function myApplication() {
    try {
      var rec = JSON.parse(window.localStorage.getItem(MYAPP_KEY) || 'null');
      return rec && rec.unit_code && rec.handle ? rec : null;
    } catch (e) { return null; }
  }

  function saveMyApplication(rec) {
    try {
      window.localStorage.setItem(MYAPP_KEY, JSON.stringify({
        device: deviceId(),
        id: rec.id || '', unit_code: rec.unit_code,
        dong: rec.dong, floor: rec.floor, unit: rec.unit,
        handle: rec.handle, status: rec.status || 'PENDING',
        resident_no: rec.resident_no || null,
        saved_at: new Date().toISOString()
      }));
    } catch (e) { /* 저장 공간 부족 등 — 서버 쪽 제한은 그대로 동작 */ }
  }

  function clearMyApplication() {
    try { window.localStorage.removeItem(MYAPP_KEY); } catch (e) { }
  }

  // 이 기기에 남은 신청 기록 — 아직 살아 있을 때만 돌려준다.
  function currentDeviceApplication() {
    var rec = myApplication();
    if (!rec) return Promise.resolve(null);
    var live = state.units[rec.unit_code];
    if (live && live.status !== 'REVOKED') {
      return Promise.resolve(Object.assign({}, rec, { status: live.status, resident_no: live.resident_no }));
    }
    if (!state.loading) return Promise.resolve(null);
    // 명부를 아직 못 받았으면 서버에 직접 물어본다.
    return DB.lookup(rec.handle).then(function (found) {
      if (found && found.status !== 'REVOKED' && found.dong != null) {
        return Object.assign({}, rec, found);
      }
      return null;
    }).catch(function () { return null; });
  }

  function openDeviceBlock(rec) {
    var unitEl = $('device-block-unit');
    var stateEl = $('device-block-status');
    var showBtn = $('device-block-show');
    if (unitEl) unitEl.textContent = DB.unitText(rec.dong, rec.floor, rec.unit);
    if (stateEl) stateEl.textContent = STATUS_TEXT[rec.status] || '신청 완료';
    if (showBtn) {
      showBtn.onclick = function () {
        closeAlert('device-block-modal');
        closeModal('apply-modal');
        showCard(rec);
      };
    }
    openModal('device-block-modal');
  }

  // 알림 창을 닫아도 뒤의 신청 모달은 스크롤을 계속 잠그도록
  function closeAlert(id) {
    closeModal(id);
    var applyEl = $('apply-modal');
    if (applyEl && applyEl.classList.contains('open')) document.body.style.overflow = 'hidden';
  }

  /* ---------------- 같은 IP 연속 신청 초과 안내 ---------------- */
  function openIpLimit() {
    var usedEl = $('ip-limit-used');
    var limitEl = $('ip-limit-limit');
    var ipEl = $('ip-limit-ip');
    var detail = $('ip-limit-detail');
    if (usedEl) usedEl.textContent = '여러';
    if (limitEl) limitEl.textContent = '3';
    if (ipEl) ipEl.textContent = '';
    if (detail) detail.hidden = true;
    openModal('ip-limit-modal');
    DB.quota().then(function (q) {
      if (!q || !q.limit) return;
      if (usedEl) usedEl.textContent = String(q.used == null ? q.limit : q.used);
      if (limitEl) limitEl.textContent = String(q.limit);
      if (detail) {
        if (q.ip) {
          detail.textContent = '접속 IP ' + q.ip + ' · 최근 24시간 한도 ' + q.limit + '건';
          detail.hidden = false;
        }
      }
      if (ipEl) ipEl.textContent = q.ip || '';
    }).catch(function () { /* 안내 문구만 유지 */ });
  }

  var ipLimitShow = $('ip-limit-show');
  if (ipLimitShow) ipLimitShow.addEventListener('click', function () {
    closeAlert('ip-limit-modal');
    if ($('apply-modal').classList.contains('open')) closeModal('apply-modal');
    var rec = myApplication();
    if (!rec) { openLookup(''); return; }
    var live = state.units[rec.unit_code];
    if (live) { showCard(live); return; }
    DB.lookup(rec.handle).then(function (found) {
      showCard(found);
    }).catch(function () { openLookup(rec.handle); });
  });

  /* ---------------- 역할·가져올 것 미입력 안내 ---------------- */
  // '/' '·' '|' ',' '-' 같은 구분자만 적은 경우도 '둘 다 비어 있음'으로 본다.
  function roleIsEmpty(raw) {
    return String(raw == null ? '' : raw).replace(/[\/·|,、\-–—_]+/g, '').trim().length === 0;
  }
  function setRoleInvalid(on) {
    var input = $('inp-role');
    if (!input) return;
    var field = input.closest('.field');
    if (field) field.classList.toggle('invalid', !!on);
    if (on) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  function openRoleRequired() {
    var errorEl = $('apply-error');
    if (errorEl) { errorEl.textContent = ''; errorEl.hidden = true; }
    setRoleInvalid(true);
    openModal('role-required-modal');
  }
  function closeRoleRequired() {
    closeModal('role-required-modal');
    var applyEl = $('apply-modal');
    var applyOpen = !!(applyEl && applyEl.classList.contains('open'));
    // 신청 모달이 열려 있는 동안에는 뒤 페이지 스크롤을 계속 잠근다
    if (applyOpen) document.body.style.overflow = 'hidden';
    var input = $('inp-role');
    if (applyOpen && input && !input.readOnly) {
      try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
      if (input.scrollIntoView) input.scrollIntoView({ block: 'center' });
    }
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
      var sig = JSON.stringify(list.map(function (u) { return [u.unit_code, u.status, u.resident_no, u.handle, u.role]; }).sort());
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

  function unitList() {
    return Object.keys(state.units).map(function (k) { return state.units[k]; });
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
    renderMilestones(occ);
    renderGrades(confirmed);
    renderRoles();
    renderMapStats(confirmed.length, pending.length);
    syncMap();
    // 명부가 새로 불러와졌으면 열려 있는 추천 목록도 최신 상태로
    if (heroPanel && !heroPanel.hidden && heroInput) heroRenderSuggest(heroInput.value);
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
      b.classList.toggle('active', !state.tier && b.getAttribute('data-zone') === state.zone);
    });
    renderTierChip();
  }

  function renderTierChip() {
    var chip = $('tier-chip');
    if (!chip) return;
    var tier = state.tier ? TIERS[state.tier] : null;
    chip.hidden = !tier;
    if (tier) {
      $('tier-chip-text').textContent = '등급 보기 · ' + tier.en + ' ' + tier.name + ' ' + tier.bottom + '~' + tier.top + 'F';
    }
    Array.prototype.forEach.call(document.querySelectorAll('.grade-card'), function (card) {
      card.setAttribute('aria-pressed', tier && card.getAttribute('data-tier') === tier.key ? 'true' : 'false');
    });
  }

  function renderTower() {
    var wrap = $('floors-wrap');
    wrap.innerHTML = '';
    var tier = state.tier ? TIERS[state.tier] : null;
    var zone = (state.q || tier) ? 'all' : state.zone;
    var range = zoneRange(zone);
    var q = state.q.trim().toLowerCase();
    var shown = 0, filledInView = 0;

    $('tower-title').textContent = state.dong + '동 입주 배치도';
    if (tier) {
      $('tower-sub').textContent = tier.en + ' · ' + tier.bottom + '~' + tier.top + 'F 강조 · 전체 층';
    } else {
      $('tower-sub').textContent = (zone === 'all' ? '1~100층' : range[1] + '~' + range[0] + '층') + ' · 1~10호';
    }

    var frag = document.createDocumentFragment();
    for (var f = range[0]; f >= range[1]; f--) {
      var row = document.createElement('div');
      row.className = 'floor-row';
      row.setAttribute('data-floor', String(f));
      if (tier && (f > tier.top || f < tier.bottom)) row.className += ' tier-dim';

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
        if (state.hl === code) cls += ' hl';

        cell.className = cls;
        cell.setAttribute('data-code', code);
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

    if (tier) scrollGridToFloor(tier.top);
  }

  function scrollGridToFloor(floor) {
    var wrap = $('floors-wrap');
    if (!wrap) return;
    var row = wrap.querySelector('.floor-row[data-floor="' + floor + '"]');
    if (!row) return;
    var wRect = wrap.getBoundingClientRect();
    var rRect = row.getBoundingClientRect();
    var delta = rRect.top - wRect.top - Math.max(0, (wrap.clientHeight - rRect.height) / 2) + 6;
    wrap.scrollTop = Math.max(0, wrap.scrollTop + delta);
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
        '<span class="res-tag' + (DB.tierOf(u.floor) === 'ROYAL' ? '' : ' general') + '">' + (DB.TIER_LABEL[DB.tierOf(u.floor)] || '일반') + '</span>' +
        '</span>' +
        '<span class="res-handle">' + esc(u.handle) + '</span>' +
        '<span class="res-role">' + esc(u.role) + '</span>';
      item.addEventListener('click', function () { showCard(u); });
      feed.appendChild(item);
    });
  }

  /* ---------------- 마일스톤 ---------------- */
  function renderMilestones(occ) {
    var cards = document.querySelectorAll('.ms-card');
    Array.prototype.forEach.call(cards, function (card) {
      var goal = parseInt(card.getAttribute('data-goal'), 10);
      var pct = Math.min(100, (occ / goal) * 100);
      var fill = card.querySelector('.ms-fill');
      if (fill) fill.style.width = pct + '%';
      var cntEl = card.querySelector('.ms-count');
      if (cntEl) cntEl.textContent = occ.toLocaleString() + ' / ' + goal.toLocaleString();
      var unlocked = occ >= goal;
      card.classList.toggle('locked', !unlocked);
      card.classList.toggle('unlocked', unlocked);
      var lock = card.querySelector('.ms-lock');
      if (lock) lock.textContent = unlocked ? '🔓 OPEN' : '🔒 LOCKED';
      var desc = card.querySelector('.ms-desc');
      if (desc) {
        var text = unlocked ? desc.getAttribute('data-open') : desc.getAttribute('data-locked');
        if (desc.textContent !== text) desc.textContent = text;
      }
      card.setAttribute('data-state', unlocked ? 'open' : 'locked');
    });
  }

  /* ---------------- 등급 카드 ---------------- */
  function renderGrades(confirmed) {
    Object.keys(TIERS).forEach(function (key) {
      var tier = TIERS[key];
      var n = (confirmed || []).filter(function (u) {
        return u.floor <= tier.top && u.floor >= tier.bottom;
      }).length;
      var el = document.querySelector('[data-tier-occ="' + key + '"]');
      if (el) el.textContent = n.toLocaleString() + ' / ' + tier.cap.toLocaleString() + ' 입주';
    });
    renderTierChip();
  }

  function setTier(key) {
    if (state.tier === key) { state.tier = null; }
    else { state.tier = key; state.q = ''; $('search-input').value = ''; }
    renderDongs();
    renderTower();
    renderTierChip();
    if (state.tier) {
      var card = $('floors-wrap');
      if (card) {
        var y = card.getBoundingClientRect().top + window.pageYOffset - 80;
        try { window.scrollTo({ top: y, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, y); }
      }
    }
  }

  Array.prototype.forEach.call(document.querySelectorAll('.grade-card'), function (card) {
    card.addEventListener('click', function () { setTier(card.getAttribute('data-tier')); });
  });
  var tierClear = $('tier-chip-clear');
  if (tierClear) tierClear.addEventListener('click', function () { state.tier = null; renderDongs(); renderTower(); renderTierChip(); });

  /* ---------------- 역할 명단 ---------------- */
  function renderRoles() {
    var host = $('role-cats');
    var sumEl = $('role-sum');
    if (!host || !window.LastAptRoles) return;
    var agg = window.LastAptRoles.aggregate(unitList(), 10);
    if (sumEl) {
      if (!agg.total) {
        sumEl.innerHTML = '아직 등록된 역할이 없습니다. 첫 세대의 역할이 여기에 분류됩니다.';
      } else {
        sumEl.innerHTML = '역할 <b>' + agg.roleKinds.toLocaleString() + '</b>가지 · <b>' +
          agg.categories.filter(function (c) { return c.count > 0; }).length + '</b>개 분류 · <b>' +
          agg.total.toLocaleString() + '</b>명';
      }
    }
    host.innerHTML = '';
    var visible = agg.categories.filter(function (c) { return c.count > 0; });
    if (!visible.length) {
      var empty = document.createElement('p');
      empty.className = 'role-empty';
      empty.textContent = '입주자가 생기면 역할이 자동으로 분류됩니다.';
      host.appendChild(empty);
      return;
    }
    visible.forEach(function (cat) {
      var wrap = document.createElement('div');
      wrap.className = 'role-cat' + (state.openCats[cat.key] ? ' open' : '');
      wrap.setAttribute('data-cat', cat.key);

      var head = document.createElement('button');
      head.type = 'button';
      head.className = 'role-cat-head';
      head.setAttribute('aria-expanded', state.openCats[cat.key] ? 'true' : 'false');
      head.innerHTML = '<span class="rc-name">' + esc(cat.name) + '</span>' +
        '<span class="rc-count">' + cat.count.toLocaleString() + '</span>' +
        '<span class="rc-caret" aria-hidden="true">▾</span>';

      var body = document.createElement('div');
      body.className = 'role-cat-body';
      body.hidden = !state.openCats[cat.key];
      cat.roles.forEach(function (r) {
        var pill = document.createElement('span');
        pill.className = 'role-pill';
        pill.innerHTML = esc(r.role) + '<b>' + r.count + '</b>';
        body.appendChild(pill);
      });
      if (cat.moreRoles) {
        var more = document.createElement('span');
        more.className = 'role-pill';
        more.textContent = '+' + cat.moreRoles + '개 역할';
        body.appendChild(more);
      }

      head.addEventListener('click', function () {
        var open = !state.openCats[cat.key];
        state.openCats[cat.key] = open;
        wrap.classList.toggle('open', open);
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        body.hidden = !open;
      });

      wrap.appendChild(head);
      wrap.appendChild(body);
      host.appendChild(wrap);
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('.role-tab'), function (tab) {
    tab.addEventListener('click', function () {
      var key = tab.getAttribute('data-rtab');
      Array.prototype.forEach.call(document.querySelectorAll('.role-tab'), function (t) {
        var on = t === tab;
        t.classList.toggle('active', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      var roles = $('role-panel-roles'), rules = $('role-panel-rules');
      if (roles) roles.hidden = key !== 'roles';
      if (rules) rules.hidden = key !== 'rules';
    });
  });

  /* ---------------- 3D 지도 ---------------- */
  function renderMapStats(conf, pend) {
    if ($('apm-conf')) $('apm-conf').textContent = conf.toLocaleString();
    if ($('apm-pend')) $('apm-pend').textContent = pend.toLocaleString();
  }

  function syncMap() {
    if (!window.APTMap) return;
    try {
      window.APTMap.setUnits(state.units);
    } catch (e) { /* 지도 미지원 환경 무시 */ }
  }

  function initMap() {
    var canvas = $('apt-canvas');
    if (!canvas || !window.APTMap) return;
    try {
      window.APTMap.init({
        canvas: canvas,
        onPickDong: function (dong) {
          state.dong = dong;
          state.tier = null;
          renderDongs();
          renderTower();
          toast(dong + '동 배치도로 이동했습니다.');
          var grid = document.querySelector('.tower-card');
          if (grid) {
            var y = grid.getBoundingClientRect().top + window.pageYOffset - 70;
            try { window.scrollTo({ top: y, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, y); }
          }
        }
      });
      syncMap();
    } catch (e) { /* 캔버스 미지원 */ }
  }

  // 지도 버튼
  var apmAll = $('apm-all');
  if (apmAll) apmAll.addEventListener('click', function () {
    if (window.APTMap) window.APTMap.reset();
    var btn101 = $('apm-101');
    if (btn101) btn101.setAttribute('aria-pressed', 'false');
    apmAll.setAttribute('aria-pressed', 'true');
    apmMessage('단지 전체를 내려다봅니다.', false);
  });
  var apm101 = $('apm-101');
  if (apm101) apm101.addEventListener('click', function () {
    var on = apm101.getAttribute('aria-pressed') !== 'true';
    if (window.APTMap) window.APTMap.setMystery(on);
    apm101.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (apmAll) apmAll.setAttribute('aria-pressed', 'false');
    apmMessage(on ? '101층 관리소장실 — 0호. 맨 위 빨간 점이 그 세대입니다.' : '표시를 껐습니다.', !on);
  });

  var apmMsgTimer = null;
  function apmMessage(text, isErr) {
    var el = $('apm-msg');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.classList.toggle('ok', !!text && !isErr);
    clearTimeout(apmMsgTimer);
    if (text) apmMsgTimer = setTimeout(function () { el.hidden = true; }, 5200);
  }

  function parseUnitQuery(raw) {
    var s = String(raw == null ? '' : raw).toUpperCase().replace(/[\s]/g, '').replace(/호|층|동|세대/g, '');
    var m = s.match(/^([A-J])?[-.]?(\d{1,3})[-.]?(\d{1,2})$/);
    if (!m) return null;
    var floor = parseInt(m[2], 10);
    var unit = parseInt(m[3], 10);
    if (!(floor >= 1 && floor <= DB.FLOORS)) return null;
    if (!(unit >= 1 && unit <= DB.UNITS_PER_FLOOR)) return null;
    return { dong: m[1] || '', floor: floor, unit: unit };
  }

  function guideToUnit(code, record) {
    var parts = code.split('-');
    var dong = parts[0], floor = parseInt(parts[1], 10);
    state.q = '';
    if ($('search-input')) $('search-input').value = '';
    state.dong = dong;
    state.tier = null;
    state.zone = DB.tierKeyOf(floor);
    state.hl = code;
    renderDongs();
    renderTower();
    renderTierChip();
    if (window.APTMap) {
      window.APTMap.setFocus(code, DB.unitText(dong, floor, parseInt(parts[2], 10)));
      window.APTMap.setMystery(false);
      var btn101 = $('apm-101');
      if (btn101) btn101.setAttribute('aria-pressed', 'false');
    }
    scrollGridToFloor(floor);
    var cell = document.querySelector('.unit[data-code="' + code + '"]');
    if (cell) {
      var grid = document.querySelector('.tower-card');
      if (grid) {
        var y = grid.getBoundingClientRect().top + window.pageYOffset - 70;
        try { window.scrollTo({ top: y, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, y); }
      }
    }
    clearTimeout(hlTimer);
    hlTimer = setTimeout(function () {
      state.hl = '';
      var el = document.querySelector('.unit.hl');
      if (el) el.classList.remove('hl');
    }, 9000);
    return record;
  }

  var apmForm = $('apm-search-form');
  if (apmForm) apmForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var raw = $('apm-search').value;
    var parsed = parseUnitQuery(raw);
    if (!parsed) {
      apmMessage('호수 형식이 올바르지 않습니다. 예) 100-4, F100-4', true);
      return;
    }
    var dong = parsed.dong || state.dong;
    var code = DB.unitCode(dong, parsed.floor, parsed.unit);
    var rec = state.units[code];
    guideToUnit(code, rec);
    apmMessage(DB.unitText(dong, parsed.floor, parsed.unit) + ' — ' +
      (rec ? (rec.status === 'CONFIRMED' ? '정식 입주 완료' : '임시 입주권 대기') : '빈 세대 · 지도에서 빛나는 점'), !rec);
  });

  /* ---------------- 히어로: 내 호수 찾기 (부분 검색) ---------------- */
  var heroForm = $('hero-lookup-form');
  var heroInput = $('hero-handle');
  var heroBtn = $('hero-lookup-btn');
  var heroMsg = $('hero-msg');
  var heroWrap = document.querySelector('.hero-lookup-wrap');
  var heroPanel = $('hero-suggest');
  var heroList = $('hero-suggest-list');
  var heroHead = $('hero-suggest-head');
  var heroActive = -1;            // 키보드로 고른 추천 항목
  var HERO_MIN = 2;               // 부분 검색 최소 글자 수
  var HERO_MAX = 8;               // 한 번에 보여 줄 추천 수

  // 입력값 → 비교용 문자열 (@ 제거 · 소문자 · 공백 제거)
  function heroQuery(raw) {
    return String(raw == null ? '' : raw).trim().toLowerCase().replace(/^@+/, '').replace(/\s+/g, '');
  }

  // 이름 일부(2글자 이상) 또는 역할명 일부로 현재 입주자·대기자 찾기
  function heroMatches(raw) {
    var q = heroQuery(raw);
    if (q.length < HERO_MIN) return [];
    var found = [];
    Object.keys(state.units).forEach(function (code) {
      var u = state.units[code];
      if (!u || u.status === 'REVOKED') return;
      var h = String(u.handle || '').toLowerCase().replace(/^@+/, '');
      var role = String(u.role || '').toLowerCase();
      var rank = -1;
      if (h === q) rank = 0;
      else if (h.indexOf(q) === 0) rank = 1;
      else if (h.indexOf(q) !== -1) rank = 2;
      else if (role.indexOf(q) !== -1 || role.replace(/\s+/g, '').indexOf(q) !== -1) rank = 3;
      if (rank < 0) return;
      found.push({ rank: rank, handle: h, rec: u });
    });
    found.sort(function (a, b) {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.handle !== b.handle) return a.handle < b.handle ? -1 : 1;
      return String(a.rec.unit_code) < String(b.rec.unit_code) ? -1 : 1;
    });
    return found.map(function (x) { return x.rec; });
  }

  function heroSetExpanded(open) {
    if (heroInput) heroInput.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open && heroInput) heroInput.removeAttribute('aria-activedescendant');
  }

  function heroCloseSuggest() {
    if (!heroPanel) return;
    heroPanel.hidden = true;
    if (heroList) heroList.innerHTML = '';
    heroActive = -1;
    heroSetExpanded(false);
  }

  function heroPaintActive() {
    if (!heroList) return;
    Array.prototype.forEach.call(heroList.children, function (li, i) {
      var on = i === heroActive;
      li.classList.toggle('active', on);
      li.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (!heroInput) return;
    if (heroActive >= 0) heroInput.setAttribute('aria-activedescendant', 'hero-suggest-opt-' + heroActive);
    else heroInput.removeAttribute('aria-activedescendant');
  }

  // 추천 목록 그리기 — items 는 PENDING·CONFIRMED 만, 최대 HERO_MAX 개
  function heroRenderSuggest(raw, note) {
    var items = heroMatches(raw);
    if (!heroPanel || !heroList) return items;
    heroActive = -1;
    if (!items.length) { heroCloseSuggest(); return items; }
    var top = items.slice(0, HERO_MAX);
    heroList.innerHTML = '';
    top.forEach(function (u, i) {
      var li = document.createElement('li');
      li.className = 'hero-suggest-item';
      li.id = 'hero-suggest-opt-' + i;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.dataset.handle = u.handle;

      var handleEl = document.createElement('span');
      handleEl.className = 'hs-handle';
      handleEl.textContent = u.handle;

      var metaEl = document.createElement('span');
      metaEl.className = 'hs-meta';
      metaEl.textContent = DB.unitText(u.dong, u.floor, u.unit);

      var badge = document.createElement('span');
      badge.className = 'hs-badge ' + (u.status === 'CONFIRMED' ? 'ok' : 'wait');
      badge.textContent = u.status === 'CONFIRMED' ? '정식' : '대기';

      li.appendChild(handleEl);
      li.appendChild(metaEl);
      li.appendChild(badge);
      li.addEventListener('click', function () { heroChoose(u.handle); });
      heroList.appendChild(li);
    });
    if (heroHead) {
      heroHead.textContent = note || ((items.length > top.length
        ? '이름이 비슷한 ' + items.length + '명 중 ' + top.length + '명'
        : '이름이 비슷한 ' + items.length + '명') + ' · 누르면 바로 찾아 드려요');
    }
    heroPanel.hidden = false;
    heroSetExpanded(true);
    return items;
  }

  function heroMessage(text, ok) {
    if (!heroMsg) return;
    heroMsg.className = 'hero-msg' + (ok ? ' ok' : '');
    heroMsg.textContent = text;
    heroMsg.hidden = false;
  }

  // 실제 조회 — 성공하면 카드 대신 배치도·지도로 안내 (기존 동작 유지)
  function heroLookup(handle) {
    if (heroMsg) { heroMsg.hidden = true; heroMsg.className = 'hero-msg'; }
    if (heroBtn) heroBtn.disabled = true;
    return DB.lookup(handle).then(function (rec) {
      heroCloseSuggest();
      var unitText = DB.unitText(rec.dong, rec.floor, rec.unit);
      guideToUnit(rec.unit_code, rec);
      heroMessage(unitText + ' · ' + (rec.status === 'CONFIRMED' ? '정식 입주권' :
        (rec.status === 'REVOKED' ? '회수된 입주권' : '임시 입주권')) + ' — 배치도에서 네 창문이 빛나고 있어요.', true);
      toast(unitText + '로 안내했습니다.');
      return rec;
    }).then(function (rec) {
      if (heroBtn) heroBtn.disabled = false;
      return rec;
    }, function (err) {
      if (heroBtn) heroBtn.disabled = false;
      throw err;
    });
  }

  // 추천 항목 선택 → 입력창 채우고 바로 조회
  function heroChoose(handle) {
    if (heroInput) heroInput.value = handle;
    heroCloseSuggest();
    return heroLookup(handle);
  }

  if (heroForm) heroForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var raw = heroInput ? heroInput.value : '';
    heroLookup(raw).catch(function (err) {
      var code = DB.errorCode(err);
      if (code !== 'NOT_FOUND' && code !== 'INVALID_HANDLE') {
        heroMessage(DB.errorMessage(err), false);
        return;
      }
      // 정확 일치가 없으면 부분 일치로 이어 준다 (1건이면 바로 조회, 여러 건이면 목록)
      var near = heroMatches(raw);
      if (near.length === 1) {
        if (heroInput) heroInput.value = near[0].handle;
        heroLookup(near[0].handle).catch(function () {
          heroMessage(DB.errorMessage(err), false);
        });
        return;
      }
      if (near.length > 1) {
        heroRenderSuggest(raw, '정확한 아이디가 없어요 · 비슷한 ' + near.length + '명 중에서 골라 주세요');
        return;
      }
      heroMessage(code === 'NOT_FOUND'
        ? '이 아이디로는 아직 입주권이 없어요. 아래 배치도에서 빈 창문을 골라 보세요.'
        : DB.errorMessage(err), false);
    });
  });

  if (heroInput) {
    heroInput.addEventListener('input', function () {
      if (heroMsg) { heroMsg.hidden = true; heroMsg.className = 'hero-msg'; }
      if (heroQuery(heroInput.value).length < HERO_MIN) { heroCloseSuggest(); return; }
      heroRenderSuggest(heroInput.value);
    });
    heroInput.addEventListener('focus', function () {
      if (heroPanel && heroPanel.hidden && heroQuery(heroInput.value).length >= HERO_MIN) {
        heroRenderSuggest(heroInput.value);
      }
    });
    heroInput.addEventListener('keydown', function (e) {
      if (!heroPanel || heroPanel.hidden || !heroList) return;
      var rows = heroList.children;
      if (!rows.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var n = rows.length;
        heroActive = e.key === 'ArrowDown' ? (heroActive + 1) % n : (heroActive <= 0 ? n - 1 : heroActive - 1);
        heroPaintActive();
      } else if (e.key === 'Enter' && heroActive >= 0) {
        e.preventDefault();
        heroChoose(rows[heroActive].dataset.handle);
      } else if (e.key === 'Escape') {
        heroCloseSuggest();
      }
    });
  }

  // 바깥을 누르면 추천 목록만 닫기
  document.addEventListener('pointerdown', function (e) {
    if (!heroPanel || heroPanel.hidden) return;
    if (heroWrap && heroWrap.contains(e.target)) return;
    heroCloseSuggest();
  });

  /* ---------------- 안내 봇 ---------------- */
  var botPanel = $('bot-panel'), botBtn = $('bot-btn'), botBubble = $('bot-bubble');

  function botToggle(force) {
    if (!botPanel || !botBtn) return;
    var open = typeof force === 'boolean' ? force : botPanel.hidden;
    botPanel.hidden = !open;
    if (open && botBubble) botBubble.hidden = true;
    botBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) setTimeout(function () { $('bot-handle').focus(); }, 60);
  }
  if (botBtn) botBtn.addEventListener('click', function () { botToggle(); });

  // 첫 화면(배치도)을 가리지 않도록: 좁은 화면에서는 스크롤로 배치도를 지나친 뒤에 인사한다.
  if (botBubble) {
    var bubbleShown = false;
    var heroGreeted = function () {
      if (bubbleShown) return;
      bubbleShown = true;
      if (window.innerWidth < 560 && window.pageYOffset < 520) return;
      botBubble.hidden = false;
      setTimeout(function () {
        if (botPanel && !botPanel.hidden) return;
        botBubble.hidden = true;
      }, 9000);
    };
    if (window.innerWidth < 560) botBubble.hidden = true;
    else heroGreeted();
    window.addEventListener('scroll', function () {
      if (window.pageYOffset > 520) heroGreeted();
    }, { passive: true });
    window.addEventListener('resize', function () {
      if (window.innerWidth >= 560 && !bubbleShown) heroGreeted();
    });
  }
  var botClose = $('bot-close');
  if (botClose) botClose.addEventListener('click', function () { botToggle(false); });
  var bubbleClose = $('bot-bubble-close');
  if (bubbleClose) bubbleClose.addEventListener('click', function () {
    if (botBubble) botBubble.hidden = true;
  });

  function botSay(html) {
    if (botBubble) {
      botBubble.hidden = false;
      var span = $('bot-bubble-text');
      if (span) span.innerHTML = html;
    }
  }

  var botForm = $('bot-form');
  if (botForm) botForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var handle = $('bot-handle').value;
    var out = $('bot-result');
    var btn = $('bot-submit');
    out.hidden = false;
    out.innerHTML = '<span class="br-err">명부를 확인하는 중…</span>';
    btn.disabled = true;
    DB.lookup(handle).then(function (rec) {
      var unitText = DB.unitText(rec.dong, rec.floor, rec.unit);
      var stateText = rec.status === 'CONFIRMED' ? '정식 입주권' : (rec.status === 'REVOKED' ? '회수된 입주권' : '임시 입주권');
      out.innerHTML = '';
      var line = document.createElement('span');
      line.className = 'br-unit';
      line.textContent = unitText;
      out.appendChild(line);
      var desc = document.createElement('span');
      desc.textContent = stateText + ' · ' + (rec.handle || '') + ' · ' + (rec.role || '');
      out.appendChild(desc);

      var actions = document.createElement('div');
      actions.className = 'br-actions';
      var go = document.createElement('button');
      go.type = 'button';
      go.id = 'bot-go';
      go.textContent = '내 호수로 안내';
      go.addEventListener('click', function () {
        guideToUnit(rec.unit_code, rec);
        botSay('<b>' + esc(unitText) + '</b>로 안내했어요. 지도에서 빛나는 점을 봐!');
        botToggle(false);
      });
      var cardBtn = document.createElement('button');
      cardBtn.type = 'button';
      cardBtn.className = 'ghostb';
      cardBtn.id = 'bot-card';
      cardBtn.textContent = '입주권 카드 보기';
      cardBtn.addEventListener('click', function () { botToggle(false); showCard(rec); });
      actions.appendChild(go);
      actions.appendChild(cardBtn);
      out.appendChild(actions);

      guideToUnit(rec.unit_code, rec);
      botSay('찾았다! <b>' + esc(unitText) + '</b> · ' + esc(stateText) + '야. 지도에서 네 창문이 빛나고 있어.');
    }).catch(function (err) {
      var code = DB.errorCode(err);
      out.innerHTML = '';
      var msg = document.createElement('span');
      msg.className = 'br-err';
      msg.textContent = code === 'NOT_FOUND'
        ? '아직 이 아이디로 신청된 입주권이 없어요. 빈 창문을 골라 신청해 보세요.'
        : DB.errorMessage(err);
      out.appendChild(msg);
      if (code === 'INVALID_HANDLE') {
        var help = document.createElement('span');
        help.textContent = ' 예) @lastapt_10k';
        out.appendChild(help);
      } else if (code === 'NOT_FOUND') {
        var actions = document.createElement('div');
        actions.className = 'br-actions';
        var pick = document.createElement('button');
        pick.type = 'button';
        pick.textContent = '빈 호수 고르러 가기';
        pick.addEventListener('click', function () {
          botToggle(false);
          var grid = document.querySelector('.tower-card');
          if (grid) {
            var y = grid.getBoundingClientRect().top + window.pageYOffset - 70;
            try { window.scrollTo({ top: y, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, y); }
          }
        });
        actions.appendChild(pick);
        out.appendChild(actions);
      }
      botSay(code === 'NOT_FOUND'
        ? '음… 이 아이디로는 아직 입주권이 없네. 빈 창문을 골라 봐!'
        : '아이디를 다시 확인해 줄래?');
    }).then(function () {
      btn.disabled = false;
    });
  });

  /* ---------------- 신청 모달 ---------------- */
  function gradeFor(floor) { return DB.tierOf(floor); }

  function openApply(floor, unitNo, record) {
    state.selected = { dong: state.dong, floor: floor, unit: unitNo };
    state.mode = record ? 'view' : 'apply';

    var title = DB.unitText(state.dong, floor, unitNo);
    $('apply-title').textContent = (record ? (record.status === 'CONFIRMED' ? '🔑 ' : '⏳ ') : '') + title;
    $('apply-sub').textContent = (DB.TIER_LABEL[gradeFor(floor)] || '') + ' · ' + (record
      ? (record.status === 'CONFIRMED' ? '정식 입주 완료' : '임시 입주권 대기 중')
      : '빈 세대');

    var grade = gradeFor(floor);
    var gb = $('apply-grade');
    gb.textContent = DB.TIER_LINE[grade];
    gb.classList.toggle('royal', grade === 'ROYAL');

    $('inp-handle').value = record ? record.handle : '';
    $('inp-role').value = record ? record.role : '';
    $('inp-handle').readOnly = !!record;
    $('inp-role').readOnly = !!record;
    applyErrorToken++;
    var errorEl = $('apply-error');
    errorEl.innerHTML = '';
    errorEl.hidden = true;
    setRoleInvalid(false);

    var submit = $('btn-apply');
    submit.textContent = record ? (record.status === 'CONFIRMED' ? '입주권 카드 보기' : '임시 입주권 카드 보기') : '임시 입주권 받기';
    submit.dataset.mode = record ? 'view' : 'apply';
    $('apply-form').dataset.unit = DB.unitCode(state.dong, floor, unitNo);
    renderPrevAppNote(!!record);
    openModal('apply-modal');
    if (!record) setTimeout(function () { $('inp-handle').focus(); }, 60);
  }

  // 이전 신청이 회수·취소됐다면 "다시 신청할 수 있다"고 신청 창 안에서 알려 준다.
  function renderPrevAppNote(isViewMode) {
    var el = $('prev-app-note');
    if (!el) return;
    var rec = myApplication();
    if (!rec || isViewMode) { el.hidden = true; return; }
    var live = state.units[rec.unit_code];
    if (live && live.status !== 'REVOKED') { el.hidden = true; return; }
    el.textContent = '이전에 ' + DB.unitText(rec.dong, rec.floor, rec.unit) +
      '으로 신청했던 기록이 회수·취소되어, 지금은 새로 신청할 수 있어요.';
    el.hidden = false;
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

    // 역할·가져올 것이 둘 다 비어 있으면 안내 창을 띄우고 신청을 막는다
    if (roleIsEmpty(payload.role)) {
      openRoleRequired();
      return;
    }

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

    var submitted = DB.normalizeHandle(payload.handle);
    currentDeviceApplication().then(function (mine) {
      if (mine && DB.normalizeHandle(mine.handle) !== submitted) {
        // 이 기기에서 다른 아이디로 이미 신청함 → 안내 모달로 차단 (인스타 계정만 바꿔 여러 세대 받기 방지)
        openDeviceBlock(mine);
        throw { __deviceBlocked: true };
      }
      return DB.apply(payload);
    }).then(function (rec) {
      state.units[rec.unit_code] = rec;
      saveMyApplication(rec);
      closeModal('apply-modal');
      renderAll();
      toast('임시 입주권이 발급되었습니다. 카드를 저장해 두세요!');
      showCard(rec);
    }).catch(function (err) {
      if (err && err.__deviceBlocked) return;
      var code = DB.errorCode(err);
      if (code === 'HANDLE_TAKEN') {
        // 같은 아이디로 이미 신청한 경우는 기존 세대를 그대로 안내 (기기 기록 무관)
        var mine = myApplication();
        if (mine && DB.normalizeHandle(mine.handle) === submitted) saveMyApplication(Object.assign({}, mine, { status: (state.units[mine.unit_code] || {}).status || mine.status }));
        showHandleTaken(payload.handle, errorEl);
      } else if (code === 'IP_LIMIT') {
        // IP 한도는 신청 창에서 고칠 수 있는 문제가 아니므로 창을 닫고 안내만 띄운다.
        errorEl.textContent = '';
        errorEl.hidden = true;
        closeModal('apply-modal');
        openIpLimit();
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

  $('inp-role').addEventListener('input', function () {
    if (!roleIsEmpty(this.value)) setRoleInvalid(false);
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
    if (window.APTMap) window.APTMap.setMystery(true);
    var b101 = $('apm-101');
    if (b101) b101.setAttribute('aria-pressed', 'true');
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
    setRoleInvalid(false);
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
      state.tier = null;
      state.hl = '';
      Array.prototype.forEach.call(document.querySelectorAll('.zone-btn'), function (b) {
        b.classList.toggle('active', b === btn);
      });
      renderTierChip();
      renderTower();
    });
  });

  // 번호로 이동 — "100-4" / "F100-4" 입력 후 Enter
  $('search-input').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var parsed = parseUnitQuery(e.target.value);
    if (!parsed) return;
    e.preventDefault();
    var dong = parsed.dong || state.dong;
    var code = DB.unitCode(dong, parsed.floor, parsed.unit);
    guideToUnit(code, state.units[code]);
    toast(DB.unitText(dong, parsed.floor, parsed.unit) + '로 이동했습니다.');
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

  /* ---------------- 제목 옆 🎮 생존 게임 버튼 ---------------- */
  // 게임 본편은 아직 공개 전 → 이동 없이 '오픈 예정' 안내 창만 띄운다.
  var gameSoonBtn = $('btn-game-soon');
  if (gameSoonBtn) {
    gameSoonBtn.addEventListener('click', function () { openModal('game-soon-modal'); });
  }

  /* ---------------- 모달 닫기 공통 ---------------- */
  Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (btn) {
    btn.addEventListener('click', function () {
      var id = btn.getAttribute('data-close');
      if (id === 'device-block-modal' || id === 'ip-limit-modal') { closeAlert(id); return; }
      closeModal(id);
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.modal-bg'), function (bg) {
    bg.addEventListener('mousedown', function (e) {
      if (e.target !== bg) return;
      if (bg.id === 'role-required-modal') { closeRoleRequired(); return; }
      if (bg.id === 'device-block-modal' || bg.id === 'ip-limit-modal') { closeAlert(bg.id); return; }
      closeModal(bg.id);
    });
  });
  $('role-required-ok').addEventListener('click', function () { closeRoleRequired(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if ($('role-required-modal').classList.contains('open')) { closeRoleRequired(); return; }
    if ($('device-block-modal').classList.contains('open')) { closeAlert('device-block-modal'); return; }
    if ($('ip-limit-modal').classList.contains('open')) { closeAlert('ip-limit-modal'); return; }
    closeAllModals(); botToggle(false);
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
    initMap();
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
