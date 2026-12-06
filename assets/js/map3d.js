/* ============================================================
   최후의 아파트 1만 · APT MAP · 10,000
   3D 단지 야경 지도 — Canvas 2D 자체 구현 (외부 라이브러리/CDN 없음)
   ------------------------------------------------------------
   A~J동 10개 동을 타원형으로 배치하고, 각 동의 100층 × 10호 =
   1,000개 창문 점을 실제 상태(state.units)에 맞춰 점등합니다.
   ============================================================ */
(function (global) {
  'use strict';

  var DONGS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  var FLOORS = 100, PER_FLOOR = 10;
  var N = DONGS.length * FLOORS * PER_FLOOR;   // 10,000
  var PER_TOWER = FLOORS * PER_FLOOR;          // 1,000

  var RX = 64;            // 단지 반지름 (가로)
  var RZ = 31;            // 단지 반지름 (세로/깊이)
  var TOWER_W = 15;       // 동 한 변
  var TOWER_H = 44;       // 100층 = 44 단위
  var HALF = TOWER_W / 2;

  /* ---------------- 창문 점 데이터 (1회 생성) ---------------- */
  var PX = new Float32Array(N), PY = new Float32Array(N), PZ = new Float32Array(N);
  var PNX = new Float32Array(N), PNZ = new Float32Array(N);
  var CODE = new Array(N);
  var SX = new Float32Array(N), SY = new Float32Array(N);
  var SS = new Float32Array(N), SD = new Float32Array(N);
  var STA = new Uint8Array(N);   // 0 빈 세대 / 1 임시 / 2 정식

  (function buildPoints() {
    var i = 0;
    for (var d = 0; d < DONGS.length; d++) {
      var th = (d / DONGS.length) * Math.PI * 2;
      var ox = RX * Math.sin(th), oz = RZ * Math.cos(th);
      for (var f = 1; f <= FLOORS; f++) {
        var y = (f - 0.5) / FLOORS * TOWER_H;
        for (var u = 1; u <= PER_FLOOR; u++) {
          var x, z, nx = 0, nz = 0;
          if (u <= 3) {              // +X 면
            x = ox + HALF; z = oz + (u - 2) * 0.5 * TOWER_W; nx = 1;
          } else if (u <= 5) {       // +Z 면
            x = ox + (u - 4.5) * 0.8 * TOWER_W; z = oz + HALF; nz = 1;
          } else if (u <= 8) {       // -X 면
            x = ox - HALF; z = oz + (u - 7) * 0.45 * TOWER_W; nx = -1;
          } else {                   // -Z 면
            x = ox + (u - 9.5) * 0.8 * TOWER_W; z = oz - HALF; nz = -1;
          }
          PX[i] = x; PY[i] = y; PZ[i] = z;
          PNX[i] = nx; PNZ[i] = nz;
          CODE[i] = DONGS[d] + '-' + f + '-' + u;
          i++;
        }
      }
    }
  })();

  /* ---------------- 상태 ---------------- */
  var canvas = null, ctx = null;
  var W = 0, H = 0, DPR = 1;
  var focal = 700, camDist = 320, ox0 = 0, oy0 = 0, camY = TOWER_H * 0.46;
  var view = { yaw: 0.55, pitch: 0.45, focus: null, mystery: false, auto: true, interacting: false };
  var raf = null, lastT = 0, visible = true, booted = false;
  var onPickDong = null;
  var reduceMotion = false;
  var glowAmber = null, glowGreen = null, glowRed = null;
  var towersScreen = [];

  try {
    reduceMotion = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) { reduceMotion = false; }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function makeGlow(rgb) {
    var c = global.document.createElement('canvas');
    c.width = c.height = 48;
    var g = c.getContext('2d');
    var rg = g.createRadialGradient(24, 24, 0, 24, 24, 24);
    rg.addColorStop(0, 'rgba(' + rgb + ',0.95)');
    rg.addColorStop(0.22, 'rgba(' + rgb + ',0.55)');
    rg.addColorStop(0.55, 'rgba(' + rgb + ',0.14)');
    rg.addColorStop(1, 'rgba(' + rgb + ',0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, 48, 48);
    return c;
  }

  var codeIndex = (function () {
    var m = {};
    for (var i = 0; i < N; i++) m[CODE[i]] = i;
    return m;
  })();

  function towerTheta(d) { return (d / DONGS.length) * Math.PI * 2; }
  function towerPos(d) {
    var th = towerTheta(d);
    return { x: RX * Math.sin(th), z: RZ * Math.cos(th) };
  }

  /* ---------------- 카메라 ---------------- */
  function proj(x, y, z, cy, sy, cp, sp) {
    var x1 = x * cy - z * sy;
    var z1 = x * sy + z * cy;
    var y1 = y * cp + z1 * sp;
    var z2 = -y * sp + z1 * cp + camDist;
    if (z2 < 12) z2 = 12;
    var s = focal / z2;
    return { x: ox0 + x1 * s, y: oy0 - (y1 - camY) * s, s: s, z: z2, x1: x1, y1: y1 };
  }

  // 장면 전체가 화면에 꽉 차도록 초점거리·중심을 한 번에 계산한다.
  // (screen = o + x1 * focal / z2 이고 z2 는 focal 과 무관하므로 한 번에 정확히 풀린다)
  function resize() {
    if (!canvas) return;
    var rect = canvas.getBoundingClientRect();
    W = Math.max(1, Math.round(rect.width));
    H = Math.max(1, Math.round(rect.height));
    DPR = Math.min(2, global.devicePixelRatio || 1);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    if (ctx) ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    var cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
    var cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    camDist = Math.max(RX, RZ) * 5.6;

    var f = 1000;
    var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    var ys = [0, TOWER_H * 0.5, TOWER_H, TOWER_H + 9];
    // 회전 어느 각도에서도 화면을 넘지 않도록 yaw 0°/90° 를 함께 재서 최댓값을 쓴다.
    var yaws = [view.yaw, 0, Math.PI / 2];
    for (var yi = 0; yi < yaws.length; yi++) {
      var cyy = Math.cos(yaws[yi]), syy2 = Math.sin(yaws[yi]);
      for (var d = 0; d < DONGS.length; d++) {
        var p = towerPos(d);
        for (var ix = -1; ix <= 1; ix += 2) {
          for (var iz = -1; iz <= 1; iz += 2) {
            for (var yy = 0; yy < ys.length; yy++) {
              var x = p.x + ix * HALF, z = p.z + iz * HALF, y = ys[yy];
              var x1 = x * cyy - z * syy2;
              var z1 = x * syy2 + z * cyy;
              var y1 = y * cp + z1 * sp;
              var z2 = -y * sp + z1 * cp + camDist;
              if (z2 < 12) z2 = 12;
              var sc = f / z2;
              var sx = x1 * sc, syy = -(y1 - camY) * sc;
              if (sx < minX) minX = sx;
              if (sx > maxX) maxX = sx;
              if (syy < minY) minY = syy;
              if (syy > maxY) maxY = syy;
            }
          }
        }
      }
    }
    var bw = Math.max(1, maxX - minX);
    var bh = Math.max(1, maxY - minY);
    var k = Math.min((W * 0.92) / bw, (H * 0.84) / bh);
    focal = f * k;
    ox0 = W / 2 - ((minX + maxX) / 2) * k;
    oy0 = H * 0.52 - ((minY + maxY) / 2) * k;
  }

  /* ---------------- 그리기 ---------------- */
  function drawPointsOfTower(d, now) {
    var start = d * PER_TOWER, end = start + PER_TOWER;
    var i;

    // 빈 세대 — 10층 단위는 조금 밝게 (층 슬래브 느낌)
    ctx.beginPath();
    var any = false;
    for (i = start; i < end; i++) {
      if (STA[i] !== 0 || SD[i] < 0) continue;
      var fl = (i - start) / PER_FLOOR | 0;
      if (fl % 10 === 0) continue;
      var r = clamp(SS[i] * 0.155, 0.7, 2.1);
      ctx.rect(SX[i] - r / 2, SY[i] - r / 2, r, r);
      any = true;
    }
    if (any) {
      ctx.fillStyle = 'rgba(166, 189, 219, 0.46)';
      ctx.fill();
    }
    ctx.beginPath();
    any = false;
    for (i = start; i < end; i++) {
      if (STA[i] !== 0 || SD[i] < 0) continue;
      var fl2 = (i - start) / PER_FLOOR | 0;
      if (fl2 % 10 !== 0) continue;
      var r2 = clamp(SS[i] * 0.19, 0.9, 2.6);
      ctx.rect(SX[i] - r2 / 2, SY[i] - r2 / 2, r2, r2);
      any = true;
    }
    if (any) {
      ctx.fillStyle = 'rgba(186, 210, 240, 0.62)';
      ctx.fill();
    }

    // 임시 입주권 (초록)
    ctx.beginPath();
    any = false;
    for (i = start; i < end; i++) {
      if (STA[i] !== 1 || SD[i] < 0) continue;
      var rp = clamp(SS[i] * 0.19, 0.9, 2.4);
      ctx.moveTo(SX[i] + rp, SY[i]);
      ctx.arc(SX[i], SY[i], rp, 0, Math.PI * 2);
      any = true;
    }
    if (any) {
      ctx.fillStyle = 'rgba(52, 211, 153, 0.95)';
      ctx.fill();
    }

    // 정식 입주 (금빛) + 글로우
    ctx.globalCompositeOperation = 'lighter';
    for (i = start; i < end; i++) {
      if (STA[i] !== 2 || SD[i] < 0) continue;
      var rc = clamp(SS[i] * 0.24, 1.1, 3.1);
      var gr = rc * 5.4;
      ctx.drawImage(glowAmber, SX[i] - gr, SY[i] - gr, gr * 2, gr * 2);
    }
    ctx.globalCompositeOperation = 'lighter';
    for (i = start; i < end; i++) {
      if (STA[i] !== 1 || SD[i] < 0) continue;
      var gg = clamp(SS[i] * 0.19, 0.9, 2.4) * 4.4;
      ctx.drawImage(glowGreen, SX[i] - gg, SY[i] - gg, gg * 2, gg * 2);
    }
    ctx.globalCompositeOperation = 'source-over';

    ctx.beginPath();
    any = false;
    for (i = start; i < end; i++) {
      if (STA[i] !== 2 || SD[i] < 0) continue;
      var rf = clamp(SS[i] * 0.24, 1.1, 3.1);
      ctx.moveTo(SX[i] + rf, SY[i]);
      ctx.arc(SX[i], SY[i], rf, 0, Math.PI * 2);
      any = true;
    }
    if (any) {
      ctx.fillStyle = '#fde68a';
      ctx.fill();
    }
  }

  function drawGround(cy, sy, cp, sp) {
    ctx.lineWidth = 1;
    var rings = [1.16, 1.42, 1.75, 2.15];
    for (var r = 0; r < rings.length; r++) {
      ctx.beginPath();
      for (var a = 0; a <= 80; a++) {
        var t = (a / 80) * Math.PI * 2;
        var p = proj(RX * rings[r] * Math.sin(t), 0, RZ * rings[r] * Math.cos(t), cy, sy, cp, sp);
        if (a === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      }
      ctx.strokeStyle = 'rgba(125, 170, 220, ' + (r === 0 ? 0.26 : 0.13) + ')';
      ctx.stroke();
    }
    ctx.beginPath();
    for (var k = 0; k < 24; k++) {
      var th = (k / 24) * Math.PI * 2;
      var p1 = proj(RX * 1.08 * Math.sin(th), 0, RZ * 1.08 * Math.cos(th), cy, sy, cp, sp);
      var p2 = proj(RX * 2.15 * Math.sin(th), 0, RZ * 2.15 * Math.cos(th), cy, sy, cp, sp);
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
    }
    ctx.strokeStyle = 'rgba(125, 170, 220, 0.06)';
    ctx.stroke();
  }

  function drawTower(d, pos, near, cy, sy, cp, sp, now) {
    var corners = [
      [pos.x - HALF, pos.z - HALF], [pos.x + HALF, pos.z - HALF],
      [pos.x + HALF, pos.z + HALF], [pos.x - HALF, pos.z + HALF]
    ];
    var normals = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    var faces = [];

    for (var f = 0; f < 4; f++) {
      var n0 = corners[f], n1 = corners[(f + 1) % 4];
      var nx = normals[f][0], nz = normals[f][1];
      var nx1 = nx * cy - nz * sy;
      var nz1 = nx * sy + nz * cy;
      if (nz1 >= -0.02) continue;   // 카메라 반대쪽 면

      faces.push({
        b0: proj(n0[0], 0, n0[1], cy, sy, cp, sp),
        b1: proj(n1[0], 0, n1[1], cy, sy, cp, sp),
        t0: proj(n0[0], TOWER_H, n0[1], cy, sy, cp, sp),
        t1: proj(n1[0], TOWER_H, n1[1], cy, sy, cp, sp),
        depth: 0,
        shade: Math.abs(nz1)
      });
      faces[faces.length - 1].depth = (faces[faces.length - 1].b0.z + faces[faces.length - 1].b1.z) / 2;
    }
    faces.sort(function (a, b) { return b.depth - a.depth; });

    // 옥상면 — 건물이 뚫려 보이지 않도록 먼저 깐다
    var r0 = proj(corners[0][0], TOWER_H, corners[0][1], cy, sy, cp, sp);
    var r1 = proj(corners[1][0], TOWER_H, corners[1][1], cy, sy, cp, sp);
    var r2 = proj(corners[2][0], TOWER_H, corners[2][1], cy, sy, cp, sp);
    var r3 = proj(corners[3][0], TOWER_H, corners[3][1], cy, sy, cp, sp);
    ctx.beginPath();
    ctx.moveTo(r0.x, r0.y);
    ctx.lineTo(r1.x, r1.y);
    ctx.lineTo(r2.x, r2.y);
    ctx.lineTo(r3.x, r3.y);
    ctx.closePath();
    ctx.fillStyle = near ? '#1b2c4b' : '#13223c';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 197, 255, ' + (near ? 0.55 : 0.32) + ')';
    ctx.lineWidth = 1;
    ctx.stroke();

    for (var i = 0; i < faces.length; i++) {
      var fc = faces[i];
      var grad = ctx.createLinearGradient(fc.t0.x, fc.t0.y, fc.b0.x, fc.b0.y);
      var tone = fc.shade;   // 1 = 정면, 0 = 측면
      grad.addColorStop(0, tone > 0.6 ? '#17253f' : '#101c31');
      grad.addColorStop(1, tone > 0.6 ? '#0b1424' : '#080f1c');
      ctx.beginPath();
      ctx.moveTo(fc.t0.x, fc.t0.y);
      ctx.lineTo(fc.t1.x, fc.t1.y);
      ctx.lineTo(fc.b1.x, fc.b1.y);
      ctx.lineTo(fc.b0.x, fc.b0.y);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // 층 슬래브 (10층마다) — 면 안쪽에만
      ctx.beginPath();
      for (var fl = 10; fl < FLOORS; fl += 10) {
        var u = fl / FLOORS;
        ctx.moveTo(fc.b0.x + (fc.t0.x - fc.b0.x) * u, fc.b0.y + (fc.t0.y - fc.b0.y) * u);
        ctx.lineTo(fc.b1.x + (fc.t1.x - fc.b1.x) * u, fc.b1.y + (fc.t1.y - fc.b1.y) * u);
      }
      ctx.strokeStyle = 'rgba(148, 197, 255, ' + (near ? 0.16 : 0.09) + ')';
      ctx.lineWidth = 0.7;
      ctx.stroke();

      // 면 테두리
      ctx.beginPath();
      ctx.moveTo(fc.t0.x, fc.t0.y);
      ctx.lineTo(fc.t1.x, fc.t1.y);
      ctx.lineTo(fc.b1.x, fc.b1.y);
      ctx.lineTo(fc.b0.x, fc.b0.y);
      ctx.closePath();
      ctx.strokeStyle = 'rgba(125, 190, 255, ' + (near ? 0.45 : 0.26) + ')';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // 창문 점 (면 채우기 위에)
    drawPointsOfTower(d, now);

    // 바닥 접지선 (보이는 면만, 금색)
    ctx.beginPath();
    for (var fb = 0; fb < faces.length; fb++) {
      var f2 = faces[fb];
      ctx.moveTo(f2.b0.x, f2.b0.y);
      ctx.lineTo(f2.b1.x, f2.b1.y);
    }
    ctx.strokeStyle = 'rgba(251, 191, 36, ' + (near ? 0.5 : 0.26) + ')';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // 옥상 표식
    var roof = proj(pos.x, TOWER_H, pos.z, cy, sy, cp, sp);
    ctx.beginPath();
    ctx.moveTo(roof.x - 4, roof.y);
    ctx.lineTo(roof.x + 4, roof.y);
    ctx.strokeStyle = 'rgba(251, 191, 36, ' + (near ? 0.6 : 0.32) + ')';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  function drawDongLabels(cy, sy, cp, sp) {
    ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (var d = 0; d < DONGS.length; d++) {
      var pos = towerPos(d);
      var z1 = pos.x * sy + pos.z * cy;
      var p = proj(pos.x, TOWER_H + 5.5, pos.z, cy, sy, cp, sp);
      var focused = view.focus && view.focus.dong === DONGS[d];
      ctx.fillStyle = focused ? '#fbbf24' : (z1 < 0 ? 'rgba(203, 213, 225, 0.55)' : 'rgba(148, 163, 184, 0.26)');
      ctx.fillText(DONGS[d], p.x, p.y);
    }
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  }

  function drawFocus(now) {
    if (!view.focus) return;
    var idx = view.focus.idx;
    if (idx == null || idx < 0) return;
    var px = SX[idx], py = SY[idx], s = SS[idx];
    var phase = reduceMotion ? 0 : (Math.sin(now / 380) + 1) / 2;
    var rad = clamp(s * 0.75, 8, 22) + phase * 6;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    var gsz = rad * 3.0;
    ctx.drawImage(glowAmber, px - gsz, py - gsz, gsz * 2, gsz * 2);
    ctx.restore();

    ctx.beginPath();
    ctx.arc(px, py, rad, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(253, 230, 138, ' + (0.95 - phase * 0.45) + ')';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(px, py + rad);
    ctx.lineTo(px, py + rad + 14);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.6)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);

    var label = view.focus.label || view.focus.code;
    ctx.font = '700 10.5px "JetBrains Mono", ui-monospace, monospace';
    var tw = ctx.measureText(label).width;
    var bx = clamp(px - tw / 2 - 7, 4, Math.max(4, W - tw - 18));
    var by = clamp(py - rad - 32, 4, Math.max(4, H - 24));
    ctx.fillStyle = 'rgba(8, 13, 24, 0.9)';
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
    ctx.lineWidth = 1;
    roundRect(ctx, bx, by, tw + 14, 20, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fde68a';
    ctx.fillText(label, bx + 7, by + 14);
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    if (c.roundRect) { c.roundRect(x, y, w, h, r); return; }
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function drawMystery(now) {
    if (!view.mystery) return;
    var cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
    var cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    var top = proj(0, TOWER_H + 16, 0, cy, sy, cp, sp);
    var ground = proj(0, 0, 0, cy, sy, cp, sp);
    var phase = reduceMotion ? 0.5 : (Math.sin(now / 300) + 1) / 2;

    ctx.beginPath();
    ctx.moveTo(top.x, top.y);
    ctx.lineTo(ground.x, ground.y);
    ctx.setLineDash([2, 5]);
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.32)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    var g = 24 + phase * 10;
    ctx.drawImage(glowRed, top.x - g, top.y - g, g * 2, g * 2);
    ctx.restore();

    ctx.beginPath();
    ctx.arc(top.x, top.y, 4 + phase * 1.8, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.strokeStyle = 'rgba(254, 202, 202, 0.9)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = '700 10.5px "JetBrains Mono", ui-monospace, monospace';
    var label = '101F · 0호 관리소장실';
    var tw = ctx.measureText(label).width;
    var bx = clamp(top.x - tw / 2 - 7, 4, Math.max(4, W - tw - 18));
    var by = clamp(top.y + 14, 4, Math.max(4, H - 24));
    ctx.fillStyle = 'rgba(26, 8, 12, 0.92)';
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.7)';
    ctx.lineWidth = 1;
    roundRect(ctx, bx, by, tw + 14, 20, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fecaca';
    ctx.fillText(label, bx + 7, by + 14);
  }

  function draw(now) {
    if (!ctx) return;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);

    var bg = ctx.createRadialGradient(W * 0.5, H * 0.42, 10, W * 0.5, H * 0.62, Math.max(W, H) * 0.9);
    bg.addColorStop(0, '#0f1a30');
    bg.addColorStop(0.5, '#0a1223');
    bg.addColorStop(1, '#05080f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 단지 불빛 (아래쪽 따뜻한 기운)
    var haze = ctx.createRadialGradient(W * 0.5, H * 0.82, 8, W * 0.5, H * 0.82, Math.max(W, H) * 0.6);
    haze.addColorStop(0, 'rgba(251, 191, 36, 0.075)');
    haze.addColorStop(0.45, 'rgba(56, 189, 248, 0.028)');
    haze.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = 'rgba(226, 232, 240, 0.20)';
    for (var st = 0; st < 30; st++) {
      var sx = ((st * 137.5) % 100) / 100 * W;
      var sy2 = ((st * 61.7) % 100) / 100 * H * 0.55;
      ctx.fillRect(sx, sy2, 1, 1);
    }

    var cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
    var cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);

    drawGround(cy, sy, cp, sp);

    // 투영 + 동별 draw (먼 동부터)
    for (var i = 0; i < N; i++) {
      var nx1 = PNX[i] * cy - PNZ[i] * sy;
      var nz1 = PNX[i] * sy + PNZ[i] * cy;
      var x1 = PX[i] * cy - PZ[i] * sy;
      var z1 = PX[i] * sy + PZ[i] * cy;
      var y1 = PY[i] * cp + z1 * sp;
      var z2 = -PY[i] * sp + z1 * cp + camDist;
      if (z2 < 12) z2 = 12;
      var s = focal / z2;
      SX[i] = ox0 + x1 * s;
      SY[i] = oy0 - (y1 - camY) * s;
      SS[i] = s;
      SD[i] = (nz1 > 0.03) ? -1 : z2;
    }

    towersScreen = [];
    var order = [];
    for (var d = 0; d < DONGS.length; d++) {
      var pos = towerPos(d);
      var tz = pos.x * sy + pos.z * cy;
      order.push({ d: d, z: tz, pos: pos });
      var mid = proj(pos.x, TOWER_H * 0.5, pos.z, cy, sy, cp, sp);
      towersScreen.push({
        dong: DONGS[d],
        x: mid.x,
        y: mid.y,
        r: Math.max(16, TOWER_W * mid.s * 0.85),
        top: mid.y - TOWER_H * mid.s * 0.62,
        bottom: mid.y + TOWER_H * mid.s * 0.62
      });
    }
    order.sort(function (a, b) { return b.z - a.z; });
    for (var o = 0; o < order.length; o++) {
      drawTower(order[o].d, order[o].pos, order[o].z < 0, cy, sy, cp, sp, now);
    }

    drawDongLabels(cy, sy, cp, sp);
    drawFocus(now);
    drawMystery(now);

    var fade = ctx.createLinearGradient(0, H * 0.74, 0, H);
    fade.addColorStop(0, 'rgba(5, 8, 15, 0)');
    fade.addColorStop(1, 'rgba(5, 8, 15, 0.75)');
    ctx.fillStyle = fade;
    ctx.fillRect(0, H * 0.74, W, H * 0.26);
  }

  /* ---------------- 루프 ---------------- */
  function frame(ts) {
    raf = global.requestAnimationFrame(frame);
    if (!booted || !visible) return;
    var dt = lastT ? Math.min(80, ts - lastT) : 16;
    lastT = ts;
    if (view.auto && !view.interacting && !reduceMotion) {
      view.yaw += 0.00062 * (dt / 16.67);
    }
    draw(ts);
  }

  /* ---------------- 입력 ---------------- */
  var dragState = { active: false, moved: 0, x: 0, y: 0, t: 0 };

  function pickDong(e) {
    if (!onPickDong || !canvas) return;
    var rect = canvas.getBoundingClientRect();
    var x = e.clientX - rect.left, y = e.clientY - rect.top;
    var best = null, bestD = 1e9;
    for (var i = 0; i < towersScreen.length; i++) {
      var t = towersScreen[i];
      if (y < t.top - 6 || y > t.bottom + 6) continue;
      var dx = Math.abs(x - t.x);
      if (dx < t.r && dx < bestD) { bestD = dx; best = t.dong; }
    }
    if (best) onPickDong(best);
  }

  function bindInput() {
    canvas.addEventListener('pointerdown', function (e) {
      dragState.active = true;
      dragState.moved = 0;
      dragState.x = e.clientX;
      dragState.y = e.clientY;
      dragState.t = Date.now();
      view.interacting = true;
      view.auto = false;
      try { canvas.setPointerCapture(e.pointerId); } catch (er) { /* 무시 */ }
    });

    canvas.addEventListener('pointermove', function (e) {
      if (!dragState.active) return;
      var dx = e.clientX - dragState.x;
      var dy = e.clientY - dragState.y;
      dragState.x = e.clientX;
      dragState.y = e.clientY;
      dragState.moved += Math.abs(dx) + Math.abs(dy);
      view.yaw += dx * 0.0062;
      view.pitch = clamp(view.pitch + dy * 0.0032, 0.02, 1.05);
    });

    function endDrag(e) {
      if (!dragState.active) return;
      var wasTap = dragState.moved < 7 && Date.now() - dragState.t < 700;
      dragState.active = false;
      view.interacting = false;
      if (wasTap) pickDong(e);
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', function () {
      dragState.active = false;
      view.interacting = false;
    });

    canvas.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { view.yaw -= 0.12; view.auto = false; e.preventDefault(); }
      if (e.key === 'ArrowRight') { view.yaw += 0.12; view.auto = false; e.preventDefault(); }
    });
  }

  /* ---------------- 공개 API ---------------- */
  var API = {
    init: function (opts) {
      opts = opts || {};
      canvas = opts.canvas;
      if (!canvas) return API;
      ctx = canvas.getContext('2d');
      onPickDong = opts.onPickDong || null;
      glowAmber = makeGlow('253, 191, 36');
      glowGreen = makeGlow('52, 211, 153');
      glowRed = makeGlow('239, 68, 68');
      canvas.style.touchAction = 'pan-y';
      canvas.setAttribute('tabindex', '0');
      resize();
      bindInput();
      booted = true;

      if (global.ResizeObserver) {
        var ro = new global.ResizeObserver(function () { resize(); });
        ro.observe(canvas);
      } else {
        global.addEventListener('resize', resize);
      }
      if (global.IntersectionObserver) {
        var io = new global.IntersectionObserver(function (entries) {
          visible = entries[0] ? entries[0].isIntersecting : true;
        }, { rootMargin: '120px' });
        io.observe(canvas);
      }
      if (!raf) raf = global.requestAnimationFrame(frame);
      return API;
    },

    /** state.units 를 그대로 받아 창문 점등 상태를 갱신 */
    setUnits: function (units) {
      for (var i = 0; i < N; i++) STA[i] = 0;
      if (units) {
        var keys = Object.keys(units);
        for (var k = 0; k < keys.length; k++) {
          var u = units[keys[k]];
          if (!u || !u.unit_code) continue;
          var idx = codeIndex[u.unit_code];
          if (idx == null) continue;
          STA[idx] = u.status === 'CONFIRMED' ? 2 : (u.status === 'PENDING' ? 1 : 0);
        }
      }
      return API;
    },

    setFocus: function (code, label) {
      if (!code) { view.focus = null; return API; }
      var idx = codeIndex[code];
      if (idx == null) { view.focus = null; return API; }
      var parts = code.split('-');
      var dong = parts[0];
      view.focus = { code: code, idx: idx, floor: parseInt(parts[1], 10), dong: dong, label: label || code };
      var d = DONGS.indexOf(dong);
      if (d >= 0) {
        // 정면보다 살짝 비스듬하게 돌려 3D 입체감을 남긴다
        var target = towerTheta(d) - Math.PI + 0.42;
        var diff = target - view.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        view.yaw += diff;
        view.pitch = clamp(view.pitch, 0.32, 0.7);
      }
      view.auto = false;
      return API;
    },

    focusUnit: function (code, label) { return API.setFocus(code, label); },

    setMystery: function (on) {
      view.mystery = !!on;
      view.auto = false;
      return API;
    },

    reset: function () {
      view.yaw = 0.55;
      view.pitch = 0.45;
      view.focus = null;
      view.mystery = false;
      resize();
      return API;
    },

    setAuto: function (on) { view.auto = !!on; return API; },

    getView: function () {
      return {
        yaw: view.yaw,
        pitch: view.pitch,
        mystery: view.mystery,
        focus: view.focus ? view.focus.code : null,
        dongs: DONGS.slice()
      };
    },

    resize: resize,
    draw: function () { draw(global.performance && global.performance.now ? global.performance.now() : Date.now()); }
  };

  global.APTMap = API;
})(typeof window !== 'undefined' ? window : this);
