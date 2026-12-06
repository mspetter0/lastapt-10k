/* ============================================================
   최후의 아파트 1만 · 입주권 카드 렌더러 (Canvas 1080×1440)
   ============================================================ */
(function (global) {
  'use strict';

  var W = 1080, H = 1440;
  var SANS = '"Pretendard Variable","Pretendard","Noto Sans CJK KR","Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo",sans-serif';
  var MONO = '"JetBrains Mono","Noto Sans Mono CJK KR","D2Coding","SFMono-Regular",ui-monospace,monospace';

  var STATUS = {
    PENDING:   { title: '임시 입주권', en: 'TEMPORARY RESIDENCY', color: '#fbbf24', soft: 'rgba(251,191,36,0.12)', border: 'rgba(251,191,36,0.55)' },
    CONFIRMED: { title: '정식 입주권', en: 'OFFICIAL RESIDENCY', color: '#fde68a', soft: 'rgba(251,191,36,0.18)', border: 'rgba(253,230,138,0.85)' },
    REVOKED:   { title: '회수된 입주권', en: 'REVOKED', color: '#f87171', soft: 'rgba(239,68,68,0.12)', border: 'rgba(239,68,68,0.55)' }
  };

  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function roundRect(ctx, x, y, w, h, r) {
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); return; }
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function font(size, weight, family) {
    return (weight || 400) + ' ' + size + 'px ' + (family || SANS);
  }

  function fitFont(ctx, text, maxWidth, startSize, weight, family, minSize) {
    var size = startSize;
    var min = minSize || 24;
    while (size > min) {
      ctx.font = font(size, weight, family);
      if (ctx.measureText(text).width <= maxWidth) break;
      size -= 2;
    }
    return size;
  }

  function wrapLines(ctx, text, maxWidth, maxLines) {
    var chars = String(text || '').split('');
    var lines = [], line = '';
    for (var i = 0; i < chars.length; i++) {
      var test = line + chars[i];
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = chars[i];
        if (lines.length === maxLines) break;
      } else {
        line = test;
      }
    }
    if (lines.length < maxLines && line) lines.push(line);
    if (lines.length === maxLines) {
      var joined = lines.join('');
      if (joined.length < String(text).length) {
        var last = lines[maxLines - 1];
        while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) last = last.slice(0, -1);
        lines[maxLines - 1] = last + '…';
      }
    }
    return lines;
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '.' + p(d.getMonth() + 1) + '.' + p(d.getDate());
  }

  function drawTower(ctx, seed, accent) {
    // 하단 빌딩 실루엣 + 점등 창문
    var baseY = 1244, topY = 988;
    ctx.save();
    var g = ctx.createLinearGradient(0, topY, 0, baseY);
    g.addColorStop(0, 'rgba(21,32,54,0.9)');
    g.addColorStop(1, 'rgba(9,14,25,0.95)');
    ctx.fillStyle = g;
    ctx.fillRect(60, topY + 26, W - 120, baseY - topY - 26);
    ctx.fillStyle = 'rgba(15,23,42,0.9)';
    ctx.fillRect(60, topY, W - 120, 26);

    var cols = 22, rows = 7;
    var padX = 78, padY = topY + 40;
    var cw = (W - padX * 2) / cols;
    var ch = (baseY - padY - 8) / rows;
    var rnd = seed;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        rnd = (rnd * 1664525 + 1013904223) >>> 0;
        var on = (rnd % 100) < 26;
        var x = padX + c * cw + cw * 0.18;
        var y = padY + r * ch + ch * 0.18;
        var w = cw * 0.64, h = ch * 0.56;
        if (on) {
          ctx.fillStyle = (rnd % 5 === 0) ? 'rgba(56,189,248,0.55)' : 'rgba(251,191,36,0.6)';
          ctx.shadowColor = 'rgba(251,191,36,0.35)';
          ctx.shadowBlur = 8;
        } else {
          ctx.fillStyle = 'rgba(148,163,184,0.10)';
          ctx.shadowBlur = 0;
        }
        ctx.fillRect(x, y, w, h);
      }
    }
    ctx.shadowBlur = 0;

    // 101층 0호 — 붉은 창
    var rx = W - padX - cw * 2.2, ry = topY + 6;
    ctx.fillStyle = '#ef4444';
    ctx.shadowColor = 'rgba(239,68,68,0.85)';
    ctx.shadowBlur = 22;
    roundRect(ctx, rx, ry - 12, 34, 40, 5); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#fff';
    ctx.font = font(15, 800, MONO);
    ctx.textAlign = 'center';
    ctx.fillText('101', rx + 17, ry + 15);
    ctx.restore();
  }

  function render(canvas, data) {
    var d = data || {};
    var st = STATUS[d.status] || STATUS.PENDING;
    var ctx = canvas.getContext('2d');
    var code = (d.unit_code || (d.dong + '-' + d.floor + '-' + d.unit));
    var seed = hash(code + (d.handle || ''));

    ctx.save();
    ctx.clearRect(0, 0, W, H);

    /* 배경 */
    var bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0a0f1b');
    bg.addColorStop(0.55, '#0d1526');
    bg.addColorStop(1, '#080d17');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    var glow = ctx.createRadialGradient(W / 2, -120, 60, W / 2, -120, 820);
    glow.addColorStop(0, d.status === 'REVOKED' ? 'rgba(239,68,68,0.20)' : 'rgba(251,191,36,0.20)');
    glow.addColorStop(1, 'rgba(251,191,36,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, 760);

    // 미세 그리드
    ctx.strokeStyle = 'rgba(148,163,184,0.055)';
    ctx.lineWidth = 1;
    for (var gx = 60; gx < W; gx += 60) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
    for (var gy = 60; gy < H; gy += 60) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }

    /* 프레임 */
    roundRect(ctx, 40, 40, W - 80, H - 80, 30);
    ctx.strokeStyle = st.border;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    roundRect(ctx, 58, 58, W - 116, H - 116, 22);
    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    /* 상단 브랜드 */
    var bx = 92, by = 108;
    var colors = ['#fbbf24', '#38bdf8', '#fbbf24', '#ef4444'];
    for (var i = 0; i < 4; i++) {
      ctx.fillStyle = colors[i];
      ctx.fillRect(bx + (i % 2) * 15, by + Math.floor(i / 2) * 15, 12, 12);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f1f5f9';
    ctx.font = font(34, 800, SANS);
    ctx.fillText('최후의 아파트 1만', bx + 46, by + 24);
    ctx.fillStyle = '#64748b';
    ctx.font = font(15, 700, MONO);
    ctx.fillText('LAST APT · 10,000 UNITS', bx + 46, by + 46);

    /* 상태 배지 */
    var badgeText = st.title;
    ctx.font = font(24, 700, SANS);
    var bw = ctx.measureText(badgeText).width + 52;
    var bh = 48;
    var bxi = W - 92 - bw, byi = 92;
    roundRect(ctx, bxi, byi, bw, bh, 24);
    ctx.fillStyle = st.soft;
    ctx.fill();
    ctx.strokeStyle = st.border;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = st.color;
    ctx.textAlign = 'center';
    ctx.font = font(24, 700, SANS);
    ctx.fillText(badgeText, bxi + bw / 2, byi + 33);
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(148,163,184,0.7)';
    ctx.font = font(13, 700, MONO);
    var enW = ctx.measureText(st.en).width;
    ctx.fillText(st.en, W - 92 - enW, byi + bh + 26);

    /* 세대 표기 */
    var labelY = 268;
    ctx.fillStyle = '#94a3b8';
    ctx.font = font(20, 700, MONO);
    ctx.fillText('RESIDENCE NO.', 92, labelY);

    var unitStr = (d.dong || 'A') + '동 ' + d.floor + '층 ' + d.unit + '호';
    var size = fitFont(ctx, unitStr, W - 184, 96, 800, SANS, 56);
    ctx.fillStyle = '#f8fafc';
    ctx.font = font(size, 800, SANS);
    ctx.fillText(unitStr, 92, labelY + size + 6);
    var unitW = ctx.measureText(unitStr).width;

    // 세대 코드 (모노)
    ctx.fillStyle = st.color;
    ctx.font = font(26, 700, MONO);
    ctx.fillText(code, 92, labelY + size + 6 + 42);

    /* 등급 — 층 기준 4단계 (로열 90~100F / 고층 65~89F / 중층 35~64F / 저층 1~34F) */
    var tier = (global.DB && global.DB.tierOf) ? global.DB.tierOf(d.floor) : 'LOW';
    var gradeText = (global.DB && global.DB.GRADE_LINE) ? (global.DB.GRADE_LINE[tier] || tier) : tier;
    ctx.font = font(22, 700, MONO);
    var gw = ctx.measureText(gradeText).width + 40;
    var gyi = labelY + size + 84;
    roundRect(ctx, 92, gyi, gw, 44, 10);
    ctx.fillStyle = 'rgba(56,189,248,0.10)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(56,189,248,0.35)';
    ctx.stroke();
    ctx.fillStyle = '#7dd3fc';
    ctx.fillText(gradeText, 112, gyi + 30);

    /* 구분선 */
    ctx.strokeStyle = 'rgba(148,163,184,0.18)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(92, 620);
    ctx.lineTo(W - 92, 620);
    ctx.stroke();

    /* 입주자 정보 */
    var y = 690;
    ctx.fillStyle = '#64748b';
    ctx.font = font(18, 700, MONO);
    ctx.fillText('RESIDENT · 입주자', 92, y);
    ctx.fillStyle = '#f1f5f9';
    ctx.font = font(46, 800, SANS);
    ctx.fillText(d.handle || '@—', 92, y + 56);

    y += 130;
    ctx.fillStyle = '#64748b';
    ctx.font = font(18, 700, MONO);
    ctx.fillText('ROLE · 역할', 92, y);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = font(34, 600, SANS);
    var roleLines = wrapLines(ctx, d.role || '역할 미지정', W - 200, 2);
    roleLines.forEach(function (line, idx) { ctx.fillText(line, 92, y + 48 + idx * 44); });

    /* 아래 정보 3열 */
    var infoY = 930;
    var colW = (W - 184) / 3;
    var entries = [
      ['입주번호', d.status === 'CONFIRMED' ? (d.resident_no || '발급 중') : '정식 확정 시 발급'],
      ['접수번호', d.id ? ('TK-' + String(d.id).replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase()) : '—'],
      ['발급일', fmtDate(d.status === 'CONFIRMED' ? (d.confirmed_at || d.created_at) : d.created_at)]
    ];
    entries.forEach(function (en, idx) {
      var x = 92 + colW * idx;
      ctx.fillStyle = '#64748b';
      ctx.font = font(15, 700, MONO);
      ctx.fillText(en[0], x, infoY);
      var val = String(en[1]);
      var fs = fitFont(ctx, val, colW - 18, 24, 700, SANS, 15);
      ctx.fillStyle = idx === 0 && d.status === 'CONFIRMED' ? '#fde68a' : '#cbd5e1';
      ctx.font = font(fs, 700, SANS);
      ctx.fillText(val, x, infoY + 34);
    });

    /* 빌딩 실루엣 */
    drawTower(ctx, seed, st.color);

    /* 하단 문구 */
    ctx.textAlign = 'center';
    ctx.fillStyle = '#94a3b8';
    ctx.font = font(22, 600, SANS);
    ctx.fillText('10,000세대가 입주해야 마지막 성문이 닫힙니다.', W / 2, 1348);
    ctx.fillStyle = '#fbbf24';
    ctx.font = font(20, 700, MONO);
    ctx.fillText('@lastapt_10k  ·  lastapt-10k', W / 2, 1300);

    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(148,163,184,0.45)';
    ctx.font = font(12, 600, MONO);
    ctx.fillText('101F 0호 관리소장실 — 불은 꺼지지 않는다', 92, 1384);

    /* 임시/회수 워터마크 */
    if (d.status !== 'CONFIRMED') {
      ctx.save();
      ctx.translate(W / 2, 700);
      ctx.rotate(-Math.PI / 9);
      ctx.textAlign = 'center';
      ctx.fillStyle = d.status === 'REVOKED' ? 'rgba(239,68,68,0.07)' : 'rgba(251,191,36,0.07)';
      ctx.font = font(190, 800, SANS);
      ctx.fillText(d.status === 'REVOKED' ? '회수' : '임시', 0, 0);
      ctx.restore();
    }

    ctx.restore();
    return canvas;
  }

  function toBlob(canvas) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (b) { b ? resolve(b) : reject(new Error('PNG 생성 실패')); }, 'image/png');
      } else {
        try {
          var data = canvas.toDataURL('image/png');
          var bin = atob(data.split(',')[1]);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: 'image/png' }));
        } catch (e) { reject(e); }
      }
    });
  }

  function filename(data) {
    var d = data || {};
    var st = d.status === 'CONFIRMED' ? '정식' : (d.status === 'REVOKED' ? '회수' : '임시');
    var code = d.unit_code || ((d.dong || 'A') + '-' + d.floor + '-' + d.unit);
    return '최후의아파트_입주권_' + st + '_' + code + '.png';
  }

  function download(canvas, data) {
    return toBlob(canvas).then(function (blob) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename(data);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return blob;
    });
  }

  global.LastAptCard = {
    WIDTH: W, HEIGHT: H,
    render: render,
    toBlob: toBlob,
    download: download,
    filename: filename,
    STATUS: STATUS
  };
})(typeof window !== 'undefined' ? window : this);
