/* ============================================================
   최후의 아파트 · 층 원정 (A~J동 × 1~99층)
   ------------------------------------------------------------
   · 동+층 시드로 그 층의 세대 배치(열린 세대·소품·전리품)를 만든다.
     같은 동·층은 언제 가도 같은 배치다.
   · 위험(어둠·연기·추위)은 동+층+날짜 시드로 정해져, 날마다 바뀐다.
   · 그 호수에 실제 입주민(RESIDENTS.unit)이 살면 문 앞에 등장한다.
   · 하루 원정은 3회, 같은 세대는 한 판에 한 번만 뒤질 수 있다.
   index.html 은 window.LapExpedition(api) 로 이 모듈을 만들고,
   시트(ov) 그리기와 data-act="exp…" 클릭만 넘겨준다.
   ============================================================ */
(function(){
  'use strict';

  var DONGS = ['A','B','C','D','E','F','G','H','I','J'];
  var ROOMS = 10;
  var TRIPS_PER_DAY = 3;

  /* ---------------- 시드 ---------------- */
  function hashStr(s){
    var h = 2166136261 >>> 0, i;
    for(i=0;i<s.length;i++){ h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h >>> 0;
  }
  function rngOf(seedStr){
    var a = hashStr(seedStr);
    return function(){
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function pick(rng, arr){ return arr[Math.floor(rng() * arr.length) % arr.length]; }

  /* ---------------- 데이터 ---------------- */
  var HAZARDS = {
    none:  {name:'위험 없음', short:'고요', eff:{}, guard:[], line:'복도는 조용하다. 바람 소리만 계단을 타고 올라온다.'},
    dark:  {name:'어둠', short:'어둠', eff:{sanity:-7}, guard:['torch'], line:'비상등까지 꺼진 층이다. 한 걸음 앞도 보이지 않는다.',
            guardLine:'손전등을 켜자 복도 끝까지 빛이 닿았다.'},
    smoke: {name:'연기', short:'연기', eff:{hp:-8}, guard:['towel','ext'], line:'아래층에서 올라온 연기가 천장에 고여 있다. 숨이 막힌다.',
            guardLine:'젖은 수건으로 입을 막고 낮게 걸었다.'},
    cold:  {name:'추위', short:'추위', eff:{hp:-5, sanity:-3}, guard:['blanket'], line:'깨진 창으로 눈보라가 들이친다. 손끝이 금세 굳는다.',
            guardLine:'담요를 두르고 벽에 붙어 걸었다.'}
  };

  /* 열린 세대에서 나오는 소품. loot 는 하나를 시드로 고른다. */
  var PROPS = [
    {name:'뒤집힌 냉장고', stat:'자원', loot:[['can',1],['water',1]], out:'냉장고 문을 들어 올렸다. 안쪽 칸이 아직 차갑다.'},
    {name:'욕실 수납장', stat:'의료', loot:[['meds',1],['kit',1]], out:'거울 뒤 수납장을 열었다. 약병들이 쓰러져 있다.'},
    {name:'공구 서랍', stat:'기술', loot:[['battery',2],['fuse',1]], out:'녹슨 서랍을 비틀어 열었다. 나사와 전선이 엉켜 있다.'},
    {name:'안방 옷장', stat:'체력', loot:[['blanket',1],['towel',1]], out:'옷장 문이 무거웠다. 이불 냄새가 났다.'},
    {name:'거실 장식장', stat:'사회', loot:[['radio',1],['binch',1]], out:'유리장 너머에 가족사진이 엎어져 있다.'},
    {name:'현관 신발장', stat:'체력', loot:[['torch',1],['battery',1]], out:'신발 사이에 무언가 단단한 게 끼어 있다.'},
    {name:'아이 방 책상', stat:'자원', loot:[['binch',2],['water',1]], out:'크레파스 그림 아래 과자 봉지가 숨겨져 있다.'},
    {name:'베란다 창고', stat:'기술', loot:[['rope',1],['hammer',1]], out:'베란다 창고 문이 얼어붙어 있었다. 어깨로 밀었다.'},
    {name:'주방 찬장', stat:'자원', loot:[['can',2],['can',1]], out:'찬장 맨 위 칸까지 손을 뻗었다.'},
    {name:'복도 소화전', stat:'기술', loot:[['ext',1],['towel',1]], out:'소화전 유리가 깨져 있다. 호스는 이미 누가 가져갔다.'},
    {name:'고양이 밥그릇', stat:'사회', loot:[['churu',1],['churu',2]], out:'빈 밥그릇 옆에서 고양이가 이쪽을 노려본다.'},
    {name:'서재 컴퓨터 책상', stat:'기술', loot:[['battery',1],['radio',1]], out:'모니터 뒤에 보조배터리 상자가 굴러다닌다.'},
    {name:'구급함', stat:'의료', loot:[['kit',1],['meds',1]], out:'벽에 걸린 구급함이 반쯤 열려 있다.'},
    {name:'정수기', stat:'체력', loot:[['water',2],['water',1]], out:'정수기 통에 물이 남아 있다. 들어 올리기 무겁다.'}
  ];

  var FLAVOR = {
    low:  ['로비에서 올라온 냉기가 계단참을 덮고 있다.', '상가 셔터가 내려진 아래층 냄새가 올라온다.', '누군가 바리케이드를 쌓다 만 흔적이 있다.'],
    mid:  ['복도 비상등이 깜빡인다.', '문마다 분필로 숫자가 적혀 있다.', '엘리베이터 문이 반쯤 열린 채 멈춰 있다.', '복도에 쓰레기봉투가 산처럼 쌓여 있다.'],
    high: ['창밖으로 다른 동의 불빛이 몇 개 보인다.', '바람에 창틀이 덜컹거린다.', '100층에서 내려온 발자국이 눈 위에 찍혀 있다.']
  };
  var CLOSED = ['문이 잠겨 있다', '안에서 가구로 막아 두었다', '문고리가 얼어붙었다', '빈집이다 · 이미 털렸다', '문틈으로 연기가 샌다'];

  function roleHead(role){
    var t = String(role || '').split('/')[0].split('·')[0].replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    return t || '입주민';
  }
  function parseUnit(u){
    var m = /([A-J])동\s*(\d+)층\s*(\d+)호/.exec(String(u || ''));
    return m ? {dong:m[1], floor:parseInt(m[2],10), room:parseInt(m[3],10)} : null;
  }

  window.LapExpedition = function(api){
    var ITEMS = api.ITEMS, RESIDENTS = api.RESIDENTS, esc = api.esc;
    var SK = api.KEY + 'exp';

    /* ---------------- 상태 ---------------- */
    var st = load();
    function blank(){ return {day:0, trips:0, at:null, pick:null, looted:{}, met:{}, last:null}; }
    function load(){
      try{ var o = JSON.parse(localStorage.getItem(SK)); if(o && typeof o === 'object') return fill(o); }catch(e){}
      return blank();
    }
    function fill(o){ var b = blank(), k; for(k in b){ if(o[k] === undefined) o[k] = b[k]; } return o; }
    function persist(){ try{ localStorage.setItem(SK, JSON.stringify(st)); }catch(e){} }
    function sync(){
      var S = api.S();
      if(!localStorage.getItem(SK) && st.day) st = blank();   /* 처음부터 다시(resetAll) 뒤 */
      if(st.day !== S.day){ st.day = S.day; st.trips = 0; if(!S.ov || S.ov.indexOf('exp') !== 0) st.at = null; persist(); }
      if(!st.pick){
        var me = parseUnit(api.meResident().unit);
        st.pick = {dong: me ? me.dong : 'A', floor: 99};
      }
    }

    /* ---------------- 층 생성 ---------------- */
    function residentsAt(dong, floor){
      var out = {}, i, u;
      for(i=0;i<RESIDENTS.length;i++){
        u = parseUnit(RESIDENTS[i].unit);
        if(u && u.dong === dong && u.floor === floor && u.room >= 1 && u.room <= ROOMS) out[u.room] = RESIDENTS[i];
      }
      return out;
    }
    function hazardOf(dong, floor, day){
      var r = rngOf(dong + floor + '|hz|' + day)(), depth = 100 - floor;
      /* 정전(D1)엔 어둠, 연기(D5)엔 연기가 잦다. 저층일수록 춥다. */
      var w = {none: 0.34, dark: 0.22 + (day === 1 ? 0.18 : 0), smoke: 0.16 + (day >= 4 ? 0.2 : 0), cold: 0.14 + depth / 400};
      var sum = w.none + w.dark + w.smoke + w.cold, acc = 0, k;
      r *= sum;
      for(k in w){ acc += w[k]; if(r < acc) return k; }
      return 'none';
    }
    function floorOf(dong, floor, day){
      var rng = rngOf(dong + '동' + floor + '층'), depth = 100 - floor;
      var band = floor < 20 ? 'low' : (floor < 80 ? 'mid' : 'high');
      var hz = hazardOf(dong, floor, day);
      var base = 2 + Math.floor(depth / 34);          /* 99층 2 · 66층 2 · 65층 3 · 32층 4 */
      var res = residentsAt(dong, floor);
      var rooms = [], i, open = 0;
      for(i=1;i<=ROOMS;i++){
        var roll = rng(), prop = pick(rng, PROPS), li = Math.floor(rng() * prop.loot.length);
        var closed = pick(rng, CLOSED);
        if(res[i]){ rooms.push({room:i, kind:'res', res:res[i]}); continue; }
        if(roll < 0.36){
          open++;
          rooms.push({room:i, kind:'open', prop:prop, loot:[prop.loot[li]], diff:Math.min(5, base + (hz === 'none' ? 0 : 1) + (rng() < 0.25 ? 1 : 0))});
        } else rooms.push({room:i, kind:'shut', why:closed});
      }
      /* 열린 세대가 너무 적으면 두 곳은 열어 둔다 */
      for(i=0;i<rooms.length && open < 2;i++){
        var j = (Math.floor(rng() * ROOMS) + i) % ROOMS;
        if(rooms[j].kind === 'shut'){
          var p = pick(rng, PROPS);
          rooms[j] = {room:j+1, kind:'open', prop:p, loot:[p.loot[0]], diff:Math.min(5, base + (hz === 'none' ? 0 : 1))};
          open++;
        }
      }
      return {dong:dong, floor:floor, band:band, hz:hz, flavor:pick(rng, FLAVOR[band]), rooms:rooms, open:open, base:base};
    }
    function travelMins(floor){
      var depth = 100 - floor, S = api.S();
      var byElev = (S.travelFrom || 'elev') !== 'stair' && S.power >= 40;
      return byElev ? 4 + Math.ceil(depth / 12) : 5 + Math.ceil(depth / 4);
    }
    function key(dong, floor, room){ return dong + floor + '-' + room; }
    function guardItem(hz){
      var S = api.S(), g = HAZARDS[hz].guard, i;
      for(i=0;i<g.length;i++){ if((S.items[g[i]] || 0) > 0) return g[i]; }
      return null;
    }
    function hazardEff(hz, scale){
      var e = HAZARDS[hz].eff, out = {}, k, g = guardItem(hz);
      for(k in e){ out[k] = Math.round(e[k] * scale * (g ? 0.25 : 1)); if(!out[k]) delete out[k]; }
      return out;
    }

    /* ---------------- 시트 ---------------- */
    function css(){
      if(document.getElementById('expCss')) return;
      var s = document.createElement('style');
      s.id = 'expCss';
      s.textContent =
        '.exp-dongs{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-top:10px}' +
        '.exp-dongs button{min-height:40px;border:1px solid var(--line);border-radius:10px;background:var(--panel2);font-weight:700;font-size:14px}' +
        '.exp-dongs button.on{border-color:var(--gold);color:var(--gold2);background:var(--goldsoft)}' +
        '.exp-floor{display:flex;align-items:center;gap:6px;margin-top:10px}' +
        '.exp-floor button{flex:none;min-width:44px;min-height:40px;border:1px solid var(--line);border-radius:10px;background:var(--panel2);font-family:"JetBrains Mono",monospace;font-size:12px}' +
        '.exp-floor b{flex:1;text-align:center;font-size:22px;font-family:"Black Han Sans","Pretendard",sans-serif;font-weight:400}' +
        '.exp-prev{border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-top:10px;background:var(--panel2);font-size:12.5px;line-height:1.6;color:var(--dim)}' +
        '.exp-prev b{color:var(--gold2)}' +
        '.exp-hz{display:inline-block;padding:1px 8px;border-radius:99px;font-size:11px;border:1px solid var(--line2);margin-right:4px}' +
        '.exp-hz.dark{color:#9fb0d8}.exp-hz.smoke{color:#d79b8a}.exp-hz.cold{color:#9fd6e6}.exp-hz.none{color:var(--faint)}' +
        '.exp-known{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}' +
        '.exp-known button{border:1px solid var(--line);border-radius:99px;padding:5px 10px;background:var(--panel2);font-size:11.5px}' +
        '.exp-rooms{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-top:10px}' +
        '.exp-room{text-align:left;border:1px solid var(--line);border-radius:12px;padding:8px 10px;background:var(--panel2);min-height:58px}' +
        '.exp-room b{display:block;font-size:13px}.exp-room span{display:block;font-size:11px;color:var(--faint);margin-top:2px;line-height:1.4}' +
        '.exp-room em{font-style:normal;font-family:"JetBrains Mono",monospace;font-size:10.5px;color:var(--gold)}' +
        '.exp-room.shut,.exp-room.done{opacity:.5}.exp-room.res{border-color:var(--gold)}' +
        '.exp-res{border:1px solid var(--line2);border-radius:12px;padding:10px 12px;margin-top:10px;background:var(--goldsoft);font-size:12.5px;line-height:1.6}' +
        '.exp-res b{color:var(--gold2)}';
      document.head.appendChild(s);
    }
    function hzChip(hz){ return '<span class="exp-hz ' + hz + '">' + HAZARDS[hz].short + '</span>'; }
    function knownFloors(){
      var out = [], seen = {}, i, u;
      for(i=0;i<RESIDENTS.length;i++){
        u = parseUnit(RESIDENTS[i].unit);
        if(!u || u.floor >= 100 || u.floor < 1) continue;
        var k = u.dong + u.floor;
        if(seen[k]) continue;
        seen[k] = true; out.push(u);
      }
      out.sort(function(a,b){ return a.dong === b.dong ? b.floor - a.floor : (a.dong < b.dong ? -1 : 1); });
      return out;
    }

    function pickerHtml(){
      var S = api.S(), p = st.pick, f = floorOf(p.dong, p.floor, S.day), i;
      var left = TRIPS_PER_DAY - st.trips, mins = travelMins(p.floor);
      var res = [], k;
      for(i=0;i<f.rooms.length;i++){ if(f.rooms[i].kind === 'res') res.push(f.rooms[i]); }
      var h = '<div class="sh-head"><span class="kicker">층 원정 · D' + S.day + ' ' + api.fmt(S.time) + '</span>' +
        '<h2 class="sh-title">어느 층으로 내려갈까</h2>' +
        '<p class="sh-text">A~J동, 1~99층 어디든 갈 수 있어요. 층마다 열린 세대와 소품은 늘 같고, 위험은 날마다 바뀝니다. 오늘 남은 원정 <b>' + left + '회</b>.</p></div>';
      h += '<div class="exp-dongs">';
      for(i=0;i<DONGS.length;i++) h += '<button data-act="expDong" data-id="' + DONGS[i] + '" class="' + (DONGS[i] === p.dong ? 'on' : '') + '">' + DONGS[i] + '동</button>';
      h += '</div><div class="exp-floor">' +
        '<button data-act="expStep" data-id="-10">−10</button><button data-act="expStep" data-id="-1">−1</button>' +
        '<b>' + p.floor + '층</b>' +
        '<button data-act="expStep" data-id="1">+1</button><button data-act="expStep" data-id="10">+10</button></div>';
      h += '<div class="exp-prev"><b>' + p.dong + '동 ' + p.floor + '층</b> · ' + hzChip(f.hz) + ' 열린 세대 ' + f.open + '곳 · 난이도 ' + f.base + '+<br>' +
        esc(f.flavor) + '<br>가는 데 <b>' + mins + '분</b>' + ((S.travelFrom || 'elev') !== 'stair' && S.power >= 40 ? ' (엘리베이터)' : ' (비상계단)') +
        (res.length ? '<br>입주민: ' + res.map(function(r){ return esc(r.room + '호 ' + roleHead(r.res.role)); }).join(', ') : '') +
        (f.hz !== 'none' ? '<br>' + (guardItem(f.hz) ? esc(ITEMS[guardItem(f.hz)].name) + '이(가) 있어 피해가 줄어듭니다' : '대비할 물건: ' + HAZARDS[f.hz].guard.map(function(g){ return esc(ITEMS[g].name); }).join(' 또는 ')) : '') +
        '</div>';
      var kf = knownFloors();
      if(kf.length){
        h += '<p class="sh-note">입주민이 사는 층</p><div class="exp-known">';
        for(i=0;i<kf.length;i++) h += '<button data-act="expJump" data-id="' + kf[i].dong + ':' + kf[i].floor + '">' + kf[i].dong + '동 ' + kf[i].floor + '층</button>';
        h += '</div>';
      }
      var late = S.time + mins >= api.NIGHT_AT;
      var can = left > 0 && !late;
      h += '<div class="sh-actions"><button class="btn primary" data-act="expGo"' + (can ? '' : ' disabled') + '>' +
        (left <= 0 ? '오늘은 더 내려갈 힘이 없다' : (late ? '22:00 전에 돌아올 수 없다' : '원정 출발 · ' + mins + '분')) + '</button>' +
        '<button class="btn ghost" data-act="ovClose">돌아가기</button></div>';
      return h;
    }

    function floorHtml(){
      var S = api.S(), a = st.at;
      if(!a) return pickerHtml();
      var f = floorOf(a.dong, a.floor, a.day), i, r, h;
      var hz = HAZARDS[f.hz];
      h = '<div class="sh-head"><span class="kicker">원정 · D' + S.day + ' ' + api.fmt(S.time) + '</span>' +
        '<h2 class="sh-title">' + f.dong + '동 ' + f.floor + '층</h2>' +
        '<p class="sh-text">' + hzChip(f.hz) + esc(f.flavor) + ' ' + esc(guardItem(f.hz) && hz.guardLine ? hz.guardLine : hz.line) + '</p></div>';
      if(a.enter && Object.keys(a.enter).length) h += '<div class="deltas">' + api.deltaChips(a.enter) + '</div>';
      if(st.last && st.last.at === key(f.dong, f.floor, 0)){
        var L = st.last;
        h += '<div class="exp-res"><b>' + esc(L.title) + '</b>' + (L.check ? api.checkRow(L.check) : '') +
          '<div>' + esc(L.out) + '</div>' +
          (L.deltas && Object.keys(L.deltas).length ? '<div class="deltas">' + api.deltaChips(L.deltas) + '</div>' : '') +
          '<div class="loot">획득 · ' + (L.gained.length ? esc(L.gained.join(' · ')) : '<span class="none">없음</span>') + '</div></div>';
      }
      h += '<div class="exp-rooms">';
      for(i=0;i<f.rooms.length;i++){
        r = f.rooms[i];
        var k = key(f.dong, f.floor, r.room);
        if(r.kind === 'open'){
          var done = !!st.looted[k];
          h += '<button class="exp-room' + (done ? ' done' : '') + '" data-act="expSearch" data-id="' + r.room + '"' + (done ? ' disabled' : '') + '>' +
            '<b>' + r.room + '호 · ' + esc(r.prop.name) + '</b><span>' + (done ? '이미 뒤졌다' : '문이 열려 있다') + '</span>' +
            '<em>' + r.prop.stat + ' ' + api.statVal(r.prop.stat) + ' / ' + r.diff + ' · 6분</em></button>';
        } else if(r.kind === 'res'){
          var mine = r.res.no === S.res, met = !!st.met[r.res.no];
          h += '<button class="exp-room res' + (met ? ' done' : '') + '" data-act="expKnock" data-id="' + r.room + '"' + (met ? ' disabled' : '') + '>' +
            '<b>' + r.room + '호 · ' + esc(mine ? '내 진짜 집' : roleHead(r.res.role)) + '</b>' +
            '<span>' + esc(r.res.no) + (met ? ' · 이미 들렀다' : (mine ? ' · 잠깐 쉬어 간다' : ' · 문을 두드린다')) + '</span>' +
            (mine || met ? '' : '<em>사회 ' + api.statVal('사회') + ' / 3 · 4분</em>') + '</button>';
        } else {
          h += '<div class="exp-room shut"><b>' + r.room + '호</b><span>' + esc(r.why) + '</span></div>';
        }
      }
      h += '</div><div class="sh-actions"><button class="btn primary" data-act="back100">100층으로 돌아간다 · ' + travelMins(f.floor) + '분</button></div>';
      return h;
    }

    /* ---------------- 행동 ---------------- */
    function gainText(id, n){ return ITEMS[id].name + (n > 1 ? ' ×' + n : ''); }
    function finish(){
      persist(); api.save();
      if(api.checkFail()){ api.S().ov = null; api.render(); return; }
      api.paintOverlay(); api.refreshHud();
    }
    function go(){
      var S = api.S(), p = st.pick, mins = travelMins(p.floor);
      if(st.trips >= TRIPS_PER_DAY){ api.toast('오늘은 더 내려갈 힘이 없다'); return; }
      if(S.time + mins >= api.NIGHT_AT){ api.toast('22:00 전에 돌아올 수 없다'); return; }
      var f = floorOf(p.dong, p.floor, S.day);
      st.trips++;
      S.time = Math.min(api.NIGHT_AT, S.time + mins);
      var enter = api.applyEff(hazardEff(f.hz, 1), 1);
      st.at = {dong:p.dong, floor:p.floor, day:S.day, enter:enter};
      st.last = null;
      api.logAdd('원정', p.dong + '동 ' + p.floor + '층 · ' + HAZARDS[f.hz].name);
      S.ov = 'expFloor';
      finish();
    }
    function roomOf(n){
      var a = st.at; if(!a) return null;
      var f = floorOf(a.dong, a.floor, a.day), i;
      for(i=0;i<f.rooms.length;i++){ if(f.rooms[i].room === n) return {f:f, r:f.rooms[i]}; }
      return null;
    }
    function search(n){
      var S = api.S(), x = roomOf(n);
      if(!x || x.r.kind !== 'open') return;
      var k = key(x.f.dong, x.f.floor, n);
      if(st.looted[k]) return;
      if(S.time + 6 >= api.NIGHT_AT){ api.toast('돌아갈 시간이 빠듯하다'); return; }
      var r = api.resolve(x.r.prop.stat, x.r.diff);
      var eff = hazardEff(x.f.hz, 0.4);
      var deltas = api.applyEff(eff, r.mult), gained = [], l = x.r.loot[0], cnt = l[1];
      if(r.tier >= 2){ api.addItem(l[0], cnt); gained.push(gainText(l[0], cnt)); }
      else if(r.tier >= 0){ api.addItem(l[0], 1); gained.push(gainText(l[0], 1)); }
      st.looted[k] = 1;
      S.time = Math.min(api.NIGHT_AT, S.time + 6);
      st.last = {at:key(x.f.dong, x.f.floor, 0), title:n + '호 · ' + x.r.prop.name,
        check:{stat:x.r.prop.stat, base:r.base, itemName:r.item ? r.item.name : '', total:r.total, diff:x.r.diff, tier:r.tier, verdict:r.label},
        out: x.r.prop.out + (r.tier < 0 ? ' 손을 넣다 다쳤다. 아무것도 못 챙겼다.' : ''), deltas:deltas, gained:gained};
      api.logAdd('원정', x.f.dong + '동 ' + x.f.floor + '층 ' + n + '호 · ' + r.label + (gained.length ? ' · ' + gained.join(', ') : ''));
      finish();
    }
    function knock(n){
      var S = api.S(), x = roomOf(n);
      if(!x || x.r.kind !== 'res') return;
      var who = x.r.res, at = key(x.f.dong, x.f.floor, 0);
      if(st.met[who.no]) return;
      st.met[who.no] = 1;
      if(who.no === S.res){
        S.time = Math.min(api.NIGHT_AT, S.time + 10);
        var d0 = api.applyEff({sanity:8, hp:4}, 1);
        st.last = {at:at, title:n + '호 · 내 진짜 집', check:null,
          out:'100층에 올라간 뒤로 처음 돌아온 집이다. 소파에 잠깐 앉았다. 벽시계는 멈춰 있었다.', deltas:d0, gained:[]};
        api.logAdd('원정', x.f.dong + '동 ' + x.f.floor + '층 · 내 집에서 쉬었다');
        finish(); return;
      }
      S.time = Math.min(api.NIGHT_AT, S.time + 4);
      var r = api.resolve('사회', 3), name = roleHead(who.role), gained = [], deltas = {}, out;
      if(r.margin >= 0){
        var ids = Object.keys(who.start || {}).filter(function(id){ return ITEMS[id]; });
        var id = ids.length ? ids[hashStr(who.no) % ids.length] : 'water';
        api.addItem(id, 1); gained.push(gainText(id, 1));
        deltas = api.applyEff({sanity:3}, 1);
        out = '문이 조금 열렸다. ' + name + '(이)가 얼굴을 내밀었다. "100층에서 왔어요? 이거라도 가져가요." ' + ITEMS[id].name + '을(를) 건넸다.';
      } else {
        deltas = api.applyEff({sanity:-2}, 1);
        out = '안에서 숨죽이는 소리가 났다. ' + name + '(은)는 끝내 문을 열지 않았다.';
      }
      st.last = {at:at, title:n + '호 · ' + name + ' (' + who.no + ')',
        check:{stat:'사회', base:r.base, itemName:r.item ? r.item.name : '', total:r.total, diff:3, tier:r.tier, verdict:r.label},
        out:out, deltas:deltas, gained:gained};
      api.logAdd('원정', x.f.dong + '동 ' + x.f.floor + '층 ' + who.no + ' · ' + r.label);
      finish();
    }
    function backHome(){
      /* back100 이 부른다: 돌아오는 시간을 쓰고 원정을 닫는다 */
      if(!st.at) return;
      var S = api.S();
      S.time = Math.min(api.NIGHT_AT, S.time + travelMins(st.at.floor));
      st.at = null; st.last = null;
      persist();
    }

    return {
      owns: function(ov){ return ov === 'exp' || ov === 'expFloor'; },
      html: function(ov){ css(); sync(); return ov === 'expFloor' ? floorHtml() : pickerHtml(); },
      reset: function(){ st = blank(); persist(); },
      back: backHome,
      act: function(act, el){
        sync();
        var id = el.getAttribute('data-id'), S = api.S();
        if(act === 'expOpen'){ S.ov = st.at ? 'expFloor' : 'exp'; api.paintOverlay(); api.refreshHud(); return; }
        if(act === 'expDong'){ if(DONGS.indexOf(id) >= 0) st.pick.dong = id; }
        else if(act === 'expStep'){ st.pick.floor = Math.max(1, Math.min(99, st.pick.floor + (parseInt(id, 10) || 0))); }
        else if(act === 'expJump'){ var q = String(id).split(':'); st.pick = {dong:q[0], floor:Math.max(1, Math.min(99, parseInt(q[1], 10) || 99))}; }
        else if(act === 'expGo'){ go(); return; }
        else if(act === 'expSearch'){ search(parseInt(id, 10)); return; }
        else if(act === 'expKnock'){ knock(parseInt(id, 10)); return; }
        persist();
        api.paintOverlay();
      },
      /* 테스트·디버그용: 같은 시드면 같은 층이 나오는지 확인 */
      _floor: floorOf
    };
  };
})();
