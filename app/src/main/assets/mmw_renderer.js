/* mmw_renderer.js — Chart preview rendering & performance pipeline migrated from MikuMikuWorld (Canvas-Editor)
 *
 * Implements MikuMikuWorld's Project SEKAI rendering fidelity & runtime optimizations for Canvas 2D:
 * 1. 3-Slice Note Rendering (notes.txt border=100px on 354x186 sprites) — crisp non-distorted end caps at any lane width
 * 2. Pre-compiled Hold & Guide Segments (PreviewData::addHoldNote) + Adaptive Log-Step Subdivision (ScorePreview::drawHoldCurves)
 * 3. Hold Active Breathing Pulse (holdline.frag: normalAlpha = (cos(2*pi*dt) + 2) / 3) + longnoteline.png color-ramp extraction
 * 4. Animated Flick Arrows (ScorePreview::drawFlickArrow: 500ms loop, directional travel, 1 - t^3 cubic fade, width-scaled)
 * 5. Offscreen Pre-Baked FX Sprites (Lane Flashes, Hold Halos, Flick Arrows, Trace/Tick Diamonds, Hit Rings) — zero per-frame gradients/paths
 * 6. Zero-GC Scratch Buffers & Adaptive Dynamic Render Scale (ScorePreview::autoScale: 1s FPS window, step down <55fps, recover after 5s)
 */
(() => {
  'use strict';

  // Exact MikuMikuWorld notes.txt border metrics (354 x 186 sprites, border = 100px left & right)
  const NOTE_SRC_W = 354;
  const NOTE_SRC_H = 186;
  const NOTE_SIDE_PX = 100;
  const NOTE_MID_PX = NOTE_SRC_W - NOTE_SIDE_PX * 2; // 154px
  const NOTE_SIDE_ASPECT = NOTE_SIDE_PX / NOTE_SRC_H; // ~0.5376 of rendered note height per end-cap

  // Pre-allocated typed scratch buffers for hold/guide ribbon tessellation (zero per-frame array allocations)
  const MAX_RIBBON_STEPS = 24;
  const _lx = new Float32Array(MAX_RIBBON_STEPS + 1);
  const _ly = new Float32Array(MAX_RIBBON_STEPS + 1);
  const _rx = new Float32Array(MAX_RIBBON_STEPS + 1);
  const _ry = new Float32Array(MAX_RIBBON_STEPS + 1);

  // Reusable projection scratch object (zero allocation in hot loops)
  const _proj = { s: 0, yPct: 0, trackW: 0, visible: false };

  // Easing matching MikuMikuWorld MathUtils / app.js
  function easeValue(t, ease) {
    const c = t <= 0 ? 0 : (t >= 1 ? 1 : t);
    if (ease === 'in') return c * c;
    if (ease === 'out') return 1 - (1 - c) * (1 - c);
    return c;
  }

  // Offscreen canvas helper (works in browser & WebView)
  function makeOffscreen(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  // --- Pre-baked static sprite & gradient cache (built once, zero per-frame createGradient/path churn) ---
  const baked = {
    ready: false,
    haloNormal: null,
    haloCritical: null,
    laneFlashNormal: null,
    laneFlashCritical: null,
    tickDiamondNormal: null,
    tickDiamondCritical: null,
    traceGemNormal: null,
    traceGemCritical: null,
    ringNormal: null,
    ringCritical: null,
    arrows: {
      normal: { up: null, left: null, right: null },
      critical: { up: null, left: null, right: null },
    },
    // Extracted from pjsk/live/longnoteline.png (306x16) or fallback palette
    longStripsReady: false,
    longColors: {
      normal:       { fill: [76, 238, 198],  edge: [188, 255, 240] },
      active:       { fill: [132, 255, 230], edge: [232, 255, 250] },
      critNormal:   { fill: [255, 212, 82],  edge: [255, 244, 186] },
      critActive:   { fill: [255, 238, 134], edge: [255, 252, 224] },
      released:     { fill: [120, 136, 156], edge: [175, 190, 210] },
      critReleased: { fill: [156, 144, 112], edge: [204, 192, 152] },
    },
  };

  function bakeHalo(critical) {
    const sz = 192;
    const c = makeOffscreen(sz, sz);
    const g = c.getContext('2d');
    const r = sz * 0.5;
    const grad = g.createRadialGradient(r, r, 0, r, r, r);
    if (critical) {
      grad.addColorStop(0, 'rgba(255, 246, 178, 0.92)');
      grad.addColorStop(0.45, 'rgba(255, 212, 82, 0.42)');
      grad.addColorStop(0.78, 'rgba(255, 196, 56, 0.12)');
      grad.addColorStop(1, 'rgba(255, 196, 56, 0)');
    } else {
      grad.addColorStop(0, 'rgba(176, 255, 240, 0.92)');
      grad.addColorStop(0.45, 'rgba(103, 240, 214, 0.42)');
      grad.addColorStop(0.78, 'rgba(72, 228, 206, 0.12)');
      grad.addColorStop(1, 'rgba(72, 228, 206, 0)');
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, sz, sz);
    return c;
  }

  function bakeLaneFlash(critical) {
    const c = makeOffscreen(8, 256);
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 256);
    if (critical) {
      grad.addColorStop(0, 'rgba(255, 224, 112, 0)');
      grad.addColorStop(0.55, 'rgba(255, 224, 112, 0.58)');
      grad.addColorStop(0.74, 'rgba(255, 242, 178, 0.85)');
      grad.addColorStop(1, 'rgba(255, 232, 138, 0.28)');
    } else {
      grad.addColorStop(0, 'rgba(116, 248, 232, 0)');
      grad.addColorStop(0.55, 'rgba(116, 248, 232, 0.58)');
      grad.addColorStop(0.74, 'rgba(196, 255, 248, 0.85)');
      grad.addColorStop(1, 'rgba(128, 248, 236, 0.28)');
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, 8, 256);
    return c;
  }

  function bakeDiamond(fillColor, strokeColor, glowColor) {
    const sz = 64;
    const c = makeOffscreen(sz, sz);
    const g = c.getContext('2d');
    g.translate(sz * 0.5, sz * 0.5);
    g.rotate(Math.PI * 0.25);
    if (glowColor) {
      g.shadowColor = glowColor;
      g.shadowBlur = 7;
    }
    const side = 30;
    g.fillStyle = fillColor;
    g.fillRect(-side * 0.5, -side * 0.5, side, side);
    g.shadowBlur = 0;
    g.strokeStyle = strokeColor;
    g.lineWidth = 4.5;
    g.strokeRect(-side * 0.5, -side * 0.5, side, side);
    return c;
  }

  function bakeRing(strokeColor, glowColor) {
    const sz = 128;
    const c = makeOffscreen(sz, sz);
    const g = c.getContext('2d');
    g.translate(sz * 0.5, sz * 0.5);
    g.rotate(Math.PI * 0.25);
    g.shadowColor = glowColor;
    g.shadowBlur = 8;
    g.strokeStyle = strokeColor;
    g.lineWidth = 4.5;
    const side = 72;
    g.strokeRect(-side * 0.5, -side * 0.5, side, side);
    return c;
  }

  function bakeFlickArrow(dir, critical) {
    const w = 128;
    const h = 96;
    const c = makeOffscreen(w, h);
    const g = c.getContext('2d');
    g.translate(w * 0.5, h * 0.56);
    if (dir === 'left') g.rotate(-0.42);
    else if (dir === 'right') g.rotate(0.42);

    const grad = g.createLinearGradient(0, -34, 0, 26);
    if (critical) {
      grad.addColorStop(0, '#fff7b2');
      grad.addColorStop(0.5, '#ffe052');
      grad.addColorStop(1, '#ffb82e');
    } else {
      grad.addColorStop(0, '#ffc4e6');
      grad.addColorStop(0.45, '#ff52a8');
      grad.addColorStop(1, '#e82682');
    }

    g.shadowColor = critical ? 'rgba(255, 224, 96, 0.72)' : 'rgba(255, 82, 168, 0.72)';
    g.shadowBlur = 8;
    g.fillStyle = grad;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(-40, 22);
    g.lineTo(0, -32);
    g.lineTo(40, 22);
    g.lineTo(19, 22);
    g.lineTo(0, -4);
    g.lineTo(-19, 22);
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
    g.stroke();
    return c;
  }

  function ensureBaked() {
    if (baked.ready || typeof document === 'undefined') return;
    baked.ready = true;
    baked.haloNormal = bakeHalo(false);
    baked.haloCritical = bakeHalo(true);
    baked.laneFlashNormal = bakeLaneFlash(false);
    baked.laneFlashCritical = bakeLaneFlash(true);
    baked.tickDiamondNormal = bakeDiamond('#9cfce8', '#ffffff', 'rgba(116, 248, 224, 0.7)');
    baked.tickDiamondCritical = bakeDiamond('#ffe680', '#ffffff', 'rgba(255, 224, 112, 0.75)');
    baked.traceGemNormal = bakeDiamond('#ffffff', '#4ef0d4', 'rgba(92, 245, 220, 0.65)');
    baked.traceGemCritical = bakeDiamond('#ffffff', '#ffcc33', 'rgba(255, 214, 72, 0.7)');
    baked.ringNormal = bakeRing('#8cfcf5', 'rgba(140, 252, 245, 0.7)');
    baked.ringCritical = bakeRing('#ffe072', 'rgba(255, 224, 114, 0.75)');
    for (const dir of ['up', 'left', 'right']) {
      baked.arrows.normal[dir] = bakeFlickArrow(dir, false);
      baked.arrows.critical[dir] = bakeFlickArrow(dir, true);
    }
  }

  // Extract official PJSK hold ribbon tint colors from longnoteline.png (306x16, rows y=1,5,9,13)
  function hydrateLongNoteColors(img) {
    if (baked.longStripsReady || !img || !img.complete || !img.naturalWidth || typeof document === 'undefined') return;
    try {
      const c = makeOffscreen(img.naturalWidth, img.naturalHeight);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const sampleRow = (y) => {
        const midX = Math.floor(img.naturalWidth * 0.5);
        const edgeX = Math.floor(img.naturalWidth * 0.14);
        const mid = g.getImageData(midX, y, 1, 1).data;
        const edge = g.getImageData(edgeX, y, 1, 1).data;
        if (mid[3] < 20) return null;
        return {
          fill: [mid[0], mid[1], mid[2]],
          edge: edge[3] > 20 ? [edge[0], edge[1], edge[2]] : [mid[0], mid[1], mid[2]],
        };
      };
      // PNG top-down row order of pjsk/live/longnoteline.png (306x16):
      // y=0..3: long_normal (cyan), y=4..7: long_active (mint),
      // y=8..11: long_critical_normal (gold), y=12..15: long_critical_active (bright white-gold)
      const norm = sampleRow(1);
      const act = sampleRow(5);
      const cNorm = sampleRow(9);
      const cAct = sampleRow(13);
      if (norm) baked.longColors.normal = norm;
      if (act) baked.longColors.active = act;
      if (cNorm) baked.longColors.critNormal = cNorm;
      if (cAct) baked.longColors.critActive = cAct;
      baked.longStripsReady = true;
    } catch (_) {
      baked.longStripsReady = true;
    }
  }

  // --- 1. MikuMikuWorld 3-Slice Note Rendering (non-distorted rounded borders) ---
  function drawNote3Slice(ctx, img, cxPct, yPct, wPct, hPct, cw, ch) {
    if (!img || !img.complete || !img.naturalWidth) return;
    const w = (wPct / 100) * cw;
    const h = (hPct / 100) * ch;
    const x = (cxPct / 100) * cw - w * 0.5;
    const y = (yPct / 100) * ch - h * 0.5;

    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    // Only apply 3-slice when sprite matches PJSK 354x186 aspect (border=100px each side)
    if (nw >= 300 && nh >= 150) {
      const sideSrc = Math.round(nw * (NOTE_SIDE_PX / NOTE_SRC_W));
      const midSrc = nw - sideSrc * 2;
      // Preserve natural end-cap aspect ratio, clamped so caps never overlap on ultra-narrow 1-lane notes
      const capW = Math.min(w * 0.44, h * NOTE_SIDE_ASPECT);
      const midW = Math.max(0, w - capW * 2);
      if (midW > 0.5) {
        ctx.drawImage(img, 0, 0, sideSrc, nh, x, y, capW, h);
        ctx.drawImage(img, sideSrc, 0, midSrc, nh, x + capW - 0.5, y, midW + 1, h);
        ctx.drawImage(img, nw - sideSrc, 0, sideSrc, nh, x + w - capW, y, capW, h);
        return;
      }
    }
    ctx.drawImage(img, x, y, w, h);
  }

  // --- 2. Pre-compiled Hold & Guide Segments (MikuMikuWorld PreviewData::addHoldNote) ---
  function compileRibbonSegments(points, isGuide) {
    if (!Array.isArray(points) || points.length < 2) return [];
    const segs = [];
    const total = points.length - 1;
    for (let i = 0; i < total; i += 1) {
      const a = points[i];
      const b = points[i + 1];
      if (!a || !b || b.at <= a.at) continue;
      const ease = a.ease || 'linear';
      const l0 = a.lane;
      const r0 = a.lane + (a.w || 1);
      const l1 = b.lane;
      const r1 = b.lane + (b.w || 1);
      const isStraight = ease === 'linear' && Math.abs(l0 - l1) < 1e-4 && Math.abs(r0 - r1) < 1e-4;
      segs.push({
        t0: a.at,
        t1: b.at,
        dur: Math.max(0.001, b.at - a.at),
        pos0: a.pos,
        pos1: b.pos,
        l0,
        r0,
        l1,
        r1,
        ease,
        isStraight,
        isGuide: Boolean(isGuide),
        uStart: i / total,
        uEnd: (i + 1) / total,
      });
    }
    return segs;
  }

  // Adaptive log-step count migrated from ScorePreviewWindow::drawHoldCurves (lines 1456-1457)
  function computeAdaptiveSteps(seg, visSpan, lead) {
    if (seg.isStraight) return 1;
    const base = seg.ease === 'linear' ? 8 : 14;
    const ratio = Math.max(visSpan / Math.max(1, lead), 4.5399e-5);
    const steps = base + Math.round(Math.log(ratio));
    return steps < 2 ? 2 : (steps > MAX_RIBBON_STEPS ? MAX_RIBBON_STEPS : steps);
  }

  // Compute breathing hold color matching MikuMikuWorld holdline.frag / ScorePreview.cpp:1553:
  // normalAlpha = (cos(deltaSec * 2*PI) + 2) / 3, blends normal <-> active seamlessly!
  function getHoldStyle(critical, headState, isLitHold, deltaActiveMs) {
    const pal = baked.longColors;
    if (headState !== 'pending' && !isLitHold) {
      const c = critical ? pal.critReleased : pal.released;
      return {
        fill: `rgba(${c.fill[0]},${c.fill[1]},${c.fill[2]},0.38)`,
        edge: `rgba(${c.edge[0]},${c.edge[1]},${c.edge[2]},0.52)`,
      };
    }
    const base = critical ? pal.critNormal : pal.normal;
    if (!isLitHold) {
      return {
        fill: `rgba(${base.fill[0]},${base.fill[1]},${base.fill[2]},0.76)`,
        edge: `rgba(${base.edge[0]},${base.edge[1]},${base.edge[2]},0.95)`,
      };
    }
    const act = critical ? pal.critActive : pal.active;
    const dtSec = Math.max(0, deltaActiveMs) * 0.001;
    // MikuMikuWorld ScorePreview.cpp:1553: normalAlpha in [1/3, 1], activeWeight in [0, 2/3] -> boosted for crisp feedback
    const normalAlpha = (Math.cos(dtSec * Math.PI * 2) + 2) / 3;
    const mix = 1 - normalAlpha * 0.72; // oscillates smoothly between 0.28 and 0.76 active glow
    const fr = Math.round(base.fill[0] + (act.fill[0] - base.fill[0]) * mix);
    const fg = Math.round(base.fill[1] + (act.fill[1] - base.fill[1]) * mix);
    const fb = Math.round(base.fill[2] + (act.fill[2] - base.fill[2]) * mix);
    const er = Math.round(base.edge[0] + (act.edge[0] - base.edge[0]) * mix);
    const eg = Math.round(base.edge[1] + (act.edge[1] - base.edge[1]) * mix);
    const eb = Math.round(base.edge[2] + (act.edge[2] - base.edge[2]) * mix);
    const fa = (0.80 + 0.14 * mix).toFixed(3);
    return {
      fill: `rgba(${fr},${fg},${fb},${fa})`,
      edge: `rgba(${er},${eg},${eb},0.98)`,
    };
  }

  // Draw pre-compiled hold/guide segments with zero heap allocations & adaptive log-step subdivision
  function drawCompiledRibbon(
    ctx,
    segs,
    nowPos,
    elapsed,
    lead,
    normalBad,
    activeLaneCount,
    padRatio,
    cw,
    ch,
    fill,
    edge,
    lineW,
    canvasDpr,
    scrollPosAt,
    projectInto,
    clampToElapsed,
    fadeGuide,
  ) {
    if (!segs || !segs.length) return;
    const minT = clampToElapsed ? elapsed : -1e9;
    const maxVisPos = nowPos + lead;
    const halfCw = cw * 0.5;
    const invCh100 = ch / 100;
    const invCw100 = cw / 100;
    const invLanes = 1 / activeLaneCount;

    for (let sIdx = 0; sIdx < segs.length; sIdx += 1) {
      const seg = segs[sIdx];
      // Fast segment-level culling (MikuMikuWorld drawHoldCurves:1403)
      if (seg.t1 <= minT) continue;
      const segMinPos = seg.pos0 < seg.pos1 ? seg.pos0 : seg.pos1;
      const segMaxPos = seg.pos0 > seg.pos1 ? seg.pos0 : seg.pos1;
      if (segMinPos > maxVisPos && seg.t0 > elapsed) continue;
      if (segMaxPos < nowPos - normalBad && seg.t1 < elapsed) continue;

      const tStart = seg.t0 < minT ? minT : seg.t0;
      // Approximate visible end time (also clipped by lead on scrollPos)
      let tEnd = seg.t1;
      const maxTimeApprox = elapsed + lead * 2.5;
      if (tEnd > maxTimeApprox && seg.pos1 > maxVisPos) {
        // Binary refine time where scrollPosAt(t) == maxVisPos for very long holds
        let lo = tStart;
        let hi = seg.t1;
        for (let b = 0; b < 7; b += 1) {
          const mid = (lo + hi) * 0.5;
          if (scrollPosAt(mid) <= maxVisPos) lo = mid;
          else hi = mid;
        }
        tEnd = hi;
      }
      if (tEnd <= tStart + 0.01) continue;

      const visSpan = Math.abs(Math.min(maxVisPos, scrollPosAt(tEnd)) - Math.max(nowPos, scrollPosAt(tStart)));
      const steps = computeAdaptiveSteps(seg, visSpan, lead);

      let validCount = 0;
      for (let i = 0; i <= steps; i += 1) {
        const frac = i / steps;
        const t = tStart + (tEnd - tStart) * frac;
        let vis = scrollPosAt(t) - nowPos;
        if (vis < -normalBad) vis = -normalBad;
        else if (vis > lead) vis = lead;
        projectInto(vis, _proj);
        const y = _proj.yPct * invCh100;
        const trackW = _proj.trackW;
        const u = easeValue((t - seg.t0) / seg.dur, seg.ease);
        const laneL = seg.l0 + (seg.l1 - seg.l0) * u;
        const laneR = seg.r0 + (seg.r1 - seg.r0) * u;
        const pad = trackW * invLanes * padRatio;
        _lx[i] = halfCw + ((laneL * invLanes - 0.5) * trackW + pad) * invCw100;
        _ly[i] = y;
        _rx[i] = halfCw + ((laneR * invLanes - 0.5) * trackW - pad) * invCw100;
        _ry[i] = y;
        validCount = i + 1;
      }
      if (validCount < 2) continue;

      // Guide fade-out alpha scaling along overall guide progress (MikuMikuWorld FadeType::Out)
      let prevAlpha = 1;
      if (fadeGuide) {
        prevAlpha = ctx.globalAlpha;
        const segMidU = 0.5 * (seg.uStart + seg.uEnd);
        ctx.globalAlpha = prevAlpha * Math.max(0.18, 1 - segMidU * 0.72);
      }

      ctx.beginPath();
      ctx.moveTo(_lx[0], _ly[0]);
      for (let i = 1; i < validCount; i += 1) ctx.lineTo(_lx[i], _ly[i]);
      for (let i = validCount - 1; i >= 0; i -= 1) ctx.lineTo(_rx[i], _ry[i]);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();

      // Subtle inner core highlight strip (recreates PJSK longnoteline bright center glow without extra gradients!)
      if (!fadeGuide && validCount >= 2) {
        ctx.beginPath();
        for (let i = 0; i < validCount; i += 1) {
          const lx = _lx[i];
          const rx = _rx[i];
          const inset = (rx - lx) * 0.16;
          if (i === 0) ctx.moveTo(lx + inset, _ly[i]);
          else ctx.lineTo(lx + inset, _ly[i]);
        }
        for (let i = validCount - 1; i >= 0; i -= 1) {
          const lx = _lx[i];
          const rx = _rx[i];
          const inset = (rx - lx) * 0.16;
          ctx.lineTo(rx - inset, _ry[i]);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.13)';
        ctx.fill();
      }

      if (edge) {
        ctx.strokeStyle = edge;
        ctx.lineWidth = lineW * canvasDpr;
        ctx.stroke();
      }

      if (fadeGuide) {
        ctx.globalAlpha = prevAlpha;
      }
    }
  }

  // --- 3. MikuMikuWorld Animated Flick Arrow (500ms loop, directional travel, 1 - t^3 fade, width-scaled) ---
  function drawFlickArrow(ctx, dir, critical, noteW, cxPct, yPct, s, cw, ch, animTimeMs) {
    ensureBaked();
    const key = dir === 'left' ? 'left' : (dir === 'right' ? 'right' : 'up');
    const sprite = (critical ? baked.arrows.critical : baked.arrows.normal)[key];
    if (!sprite) return;

    // Width scaling matching MikuMikuWorld ScorePreview.cpp:1678 (clamp note width 1..6)
    const clampedW = noteW < 1 ? 1 : (noteW > 6 ? 6 : noteW);
    const widthMul = 0.72 + clampedW * 0.14;
    const aw = (Math.max(2.0, s * 5.0 * widthMul) / 100) * cw;
    const ah = aw * 0.75;

    // 500ms periodic float + cubic ease-in fade (ScorePreview.cpp:1691-1698)
    const cycleT = ((animTimeMs * 0.001) % 0.5 + 0.5) % 0.5 / 0.5;
    const fade = 1 - cycleT * cycleT * cycleT;
    const liftPx = cycleT * ah * 0.55;
    const dirSign = key === 'left' ? -1 : (key === 'right' ? 1 : 0);
    const shiftX = dirSign * cycleT * aw * 0.24;

    const cx = (cxPct / 100) * cw + shiftX;
    const cy = ((yPct - s * 1.45) / 100) * ch - ah * 0.42 - liftPx;

    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = prevAlpha * Math.max(0.08, fade);
    ctx.drawImage(sprite, cx - aw * 0.5, cy - ah * 0.5, aw, ah);
    ctx.globalAlpha = prevAlpha;
  }

  // --- 4. Fast Pre-Baked Trace Bar + Diamond ---
  function drawTraceBar(ctx, critical, cxPct, yPct, wPct, hPct, cw, ch, canvasDpr) {
    ensureBaked();
    const w = (wPct / 100) * cw;
    const h = Math.max(3, (hPct / 100) * ch);
    const cx = (cxPct / 100) * cw;
    const cy = (yPct / 100) * ch;
    const r = h * 0.5;
    const x0 = cx - w * 0.5;
    const y0 = cy - h * 0.5;

    ctx.fillStyle = critical ? '#ffe066' : '#6ef4dc';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.2, canvasDpr * 1.1);
    ctx.beginPath();
    if (w > h) {
      ctx.moveTo(x0 + r, y0);
      ctx.lineTo(x0 + w - r, y0);
      ctx.arc(x0 + w - r, cy, r, -Math.PI * 0.5, Math.PI * 0.5);
      ctx.lineTo(x0 + r, y0 + h);
      ctx.arc(x0 + r, cy, r, Math.PI * 0.5, Math.PI * 1.5);
    } else {
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const gem = critical ? baked.traceGemCritical : baked.traceGemNormal;
    if (gem) {
      const gsz = h * 1.65;
      ctx.drawImage(gem, cx - gsz * 0.5, cy - gsz * 0.5, gsz, gsz);
    }
  }

  // --- 5. Pre-Baked Hold Tick Diamond ---
  function drawHoldTick(ctx, critical, cx, cy, sz) {
    ensureBaked();
    const spr = critical ? baked.tickDiamondCritical : baked.tickDiamondNormal;
    if (!spr) return;
    const drawSz = sz * 1.9;
    ctx.drawImage(spr, cx - drawSz * 0.5, cy - drawSz * 0.5, drawSz, drawSz);
  }

  // --- 6. Pre-Baked Lane Flash & Hold Halo & Hit Ring (zero createGradient per frame!) ---
  function drawLaneFlash(ctx, critical, alpha, xTL, xTR, xBR, xBL, yTopPx, yBotPx) {
    ensureBaked();
    const spr = critical ? baked.laneFlashCritical : baked.laneFlashNormal;
    if (!spr || alpha <= 0.004) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xTL, yTopPx);
    ctx.lineTo(xTR, yTopPx);
    ctx.lineTo(xBR, yBotPx);
    ctx.lineTo(xBL, yBotPx);
    ctx.closePath();
    ctx.clip();
    const minX = xTL < xBL ? xTL : xBL;
    const maxX = xTR > xBR ? xTR : xBR;
    ctx.globalAlpha = alpha;
    ctx.drawImage(spr, minX, yTopPx, maxX - minX, yBotPx - yTopPx);
    ctx.restore();
  }

  function drawHoldHalo(ctx, critical, cx, cy, rx, ry) {
    ensureBaked();
    const spr = critical ? baked.haloCritical : baked.haloNormal;
    if (!spr) return;
    ctx.drawImage(spr, cx - rx, cy - ry, rx * 2, ry * 2);
  }

  function drawHitRing(ctx, critical, cx, cy, sz, alpha) {
    ensureBaked();
    const spr = critical ? baked.ringCritical : baked.ringNormal;
    if (!spr || alpha <= 0.01) return;
    const drawSz = sz * 1.75;
    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = alpha;
    ctx.drawImage(spr, cx - drawSz * 0.5, cy - drawSz * 0.5, drawSz, drawSz);
    ctx.globalAlpha = prevAlpha;
  }

  // --- 7. MikuMikuWorld Adaptive Dynamic Render Scale (ScorePreview.cpp:466-493) ---
  function createAutoScaler(onScaleChange) {
    let scale = 1.0;
    let windowStart = -1;
    let frames = 0;
    let smoothSeconds = 0;

    return {
      getScale() { return scale; },
      reset() {
        scale = 1.0;
        windowStart = -1;
        frames = 0;
        smoothSeconds = 0;
      },
      pause() {
        windowStart = -1;
        frames = 0;
      },
      tick(nowMs) {
        if (windowStart < 0) {
          windowStart = nowMs;
          frames = 0;
          return false;
        }
        frames += 1;
        const dt = nowMs - windowStart;
        if (dt < 1000) return false;

        const fps = (frames * 1000) / dt;
        windowStart = nowMs;
        frames = 0;

        let next = scale;
        if (fps < 55.0) {
          smoothSeconds = 0;
          next = Math.max(0.62, +(scale - 0.14).toFixed(2));
        } else if (fps >= 58.5) {
          smoothSeconds += 1;
          if (fps > 75.0 || smoothSeconds >= 5) {
            next = Math.min(1.0, +(scale + 0.12).toFixed(2));
            smoothSeconds = 0;
          }
        } else {
          smoothSeconds = 0;
        }

        if (next !== scale) {
          scale = next;
          if (typeof onScaleChange === 'function') onScaleChange(scale);
          return true;
        }
        return false;
      },
    };
  }

  window.MMWRenderer = {
    ensureBaked,
    hydrateLongNoteColors,
    drawNote3Slice,
    compileRibbonSegments,
    computeAdaptiveSteps,
    getHoldStyle,
    drawCompiledRibbon,
    drawFlickArrow,
    drawTraceBar,
    drawHoldTick,
    drawLaneFlash,
    drawHoldHalo,
    drawHitRing,
    createAutoScaler,
  };
})();
