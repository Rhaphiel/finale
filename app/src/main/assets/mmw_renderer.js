/* mmw_renderer.js — Official MikuMikuWorld / Project SEKAI Dual-Skin Rendering Pipeline
 *
 * Implements MikuMikuWorld's Project SEKAI rendering fidelity & runtime optimizations for Canvas 2D:
 * 1. Official Dual Skins (pjsk/mmw/skins/01 & 02) decoded from MikuMikuWorld ASTC assets:
 *    - 7-row notes.png sprite sheet (Critical, Hold, Tap, Flick, Trace Normal/Critical/Flick)
 *    - Pixel-exact 3-slice rendering (NOTE_SIDE_PAD=10, NOTE_SIDE_WIDTH=91, CORE_EDGE=57 on 354x186)
 *      so solid pill edges align FLUSH with hold ribbon boundaries while outer glow extends naturally
 *    - Official width 1..6 Flick Arrow sprites (up & diagonal left/right) with 500ms MMW animation
 *    - Official 3D crystal Hold Tick (notes_long_among) & Trace Diamond (notes_friction_among) sprites
 *    - Official simultaneousLine.png & longNoteLine.png color ramps
 * 2. SV-Breakpoint-Split Hold & Guide Segments — exact O(1) clipping even under negative SV (-2.0x) & 30x bursts
 * 3. Hold Active Breathing Pulse (holdline.frag: normalAlpha = (cos(2*pi*dt) + 2) / 3) + luminous soft-edge ribbons
 * 4. Offscreen Pre-Baked FX Sprites & Zero-GC Scratch Buffers + Refresh-Agnostic Render Governor
 */
(() => {
  'use strict';

  // Exact MikuMikuWorld ScorePreview.cpp sprite metrics (354 x 186 per row in 354 x 1316 notes.png)
  const NOTE_SRC_W = 354;
  const NOTE_SRC_H = 186;
  const NOTE_SIDE_PAD = 10;       // ScorePreview.cpp:51
  const NOTE_SIDE_WIDTH = 91;     // ScorePreview.cpp:50
  const NOTE_CAP_SRC_W = NOTE_SIDE_WIDTH - NOTE_SIDE_PAD; // 81px
  const NOTE_MID_SRC_W = NOTE_SRC_W - NOTE_SIDE_WIDTH * 2; // 172px
  const NOTE_CORE_EDGE = 57;      // Measured solid pill edge in both skin 01 & 02 (coreX = [57, 296])
  const NOTE_OUTER_FRAC = (NOTE_CORE_EDGE - NOTE_SIDE_PAD) / NOTE_CAP_SRC_W; // 47/81 = 0.5802 (soft glow outside lane)
  const NOTE_INNER_FRAC = (NOTE_SIDE_WIDTH - NOTE_CORE_EDGE) / NOTE_CAP_SRC_W; // 34/81 = 0.4198 (rounded cap inside lane)
  const NOTE_CAP_ASPECT = NOTE_CAP_SRC_W / NOTE_SRC_H; // 81/186 = 0.4355

  // Row Y origins in notes.png (354 x 1316, exact notes.txt layout)
  const NOTE_ROW_Y = {
    critical: 1,
    hold: 189,
    tap: 377,
    flick: 565,
    trace_norm: 753,
    trace_crit: 941,
    trace_flick: 1129,
  };

  // Pre-allocated typed scratch buffers for hold/guide ribbon tessellation (zero per-frame allocations)
  const MAX_RIBBON_STEPS = 24;
  const _lx = new Float32Array(MAX_RIBBON_STEPS + 1);
  const _ly = new Float32Array(MAX_RIBBON_STEPS + 1);
  const _rx = new Float32Array(MAX_RIBBON_STEPS + 1);
  const _ry = new Float32Array(MAX_RIBBON_STEPS + 1);
  const _proj = { s: 0, yPct: 0, trackW: 0, visible: false };

  function easeValue(t, ease) {
    const c = t <= 0 ? 0 : (t >= 1 ? 1 : t);
    if (ease === 'in' || ease === 'i') return c * c;
    if (ease === 'out' || ease === 'o') return 1 - (1 - c) * (1 - c);
    if (ease === 'inout' || ease === 'io') return c < 0.5 ? 2 * c * c : 1 - 2 * (1 - c) * (1 - c);
    if (ease === 'outin' || ease === 'oi') return c < 0.5 ? 0.5 * (1 - (1 - 2 * c) * (1 - 2 * c)) : 0.5 + 0.5 * (2 * c - 1) * (2 * c - 1);
    return c;
  }

  function makeOffscreen(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function loadImg(src, onLoad) {
    const img = new Image();
    img.decoding = 'async';
    if (onLoad) img.addEventListener('load', () => onLoad(img), { once: true });
    img.src = src;
    return img;
  }

  // --- Official Dual-Skin Asset Bank ('01' classic PJSK, '02' sleek glowing PJSK matching younithm_output.mp4) ---
  const skins = {};
  let activeSkinId = '02';

  function defaultLongColors(skinId) {
    if (skinId === '02') {
      return {
        normal:       { fill: [98, 255, 242],  edge: [176, 255, 248], alpha: 0.70 },
        active:       { fill: [170, 255, 227], edge: [232, 255, 248], alpha: 0.86 },
        critNormal:   { fill: [251, 255, 152], edge: [255, 255, 214], alpha: 0.72 },
        critActive:   { fill: [255, 255, 219], edge: [255, 255, 242], alpha: 0.88 },
        released:     { fill: [110, 128, 148], edge: [158, 174, 194], alpha: 0.36 },
        critReleased: { fill: [154, 144, 108], edge: [198, 188, 148], alpha: 0.36 },
      };
    }
    return {
      normal:       { fill: [97, 255, 243],  edge: [170, 255, 232], alpha: 0.74 },
      active:       { fill: [128, 255, 211], edge: [212, 255, 240], alpha: 0.88 },
      critNormal:   { fill: [255, 244, 152], edge: [255, 250, 204], alpha: 0.76 },
      critActive:   { fill: [251, 255, 220], edge: [255, 255, 245], alpha: 0.90 },
      released:     { fill: [112, 130, 150], edge: [164, 180, 200], alpha: 0.38 },
      critReleased: { fill: [156, 144, 112], edge: [204, 192, 152], alpha: 0.38 },
    };
  }

  function hydrateSkinLongColors(skin, img) {
    if (!img || !img.complete || !img.naturalWidth || typeof document === 'undefined') return;
    try {
      const c = makeOffscreen(img.naturalWidth, img.naturalHeight);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const sample = (y) => {
        const midX = Math.floor(img.naturalWidth * 0.5);
        const edgeX = Math.min(img.naturalWidth - 1, 44);
        const mid = g.getImageData(midX, y, 1, 1).data;
        const edge = g.getImageData(edgeX, y, 1, 1).data;
        if (mid[3] < 20) return null;
        return {
          fill: [mid[0], mid[1], mid[2]],
          edge: edge[3] > 20 ? [edge[0], edge[1], edge[2]] : [mid[0], mid[1], mid[2]],
          alpha: Math.max(0.55, Math.min(0.92, mid[3] / 255)),
        };
      };
      const norm = sample(1);
      const act = sample(5);
      const cNorm = sample(9);
      const cAct = sample(13);
      if (norm) skin.longColors.normal = norm;
      if (act) skin.longColors.active = act;
      if (cNorm) skin.longColors.critNormal = cNorm;
      if (cAct) skin.longColors.critActive = cAct;
    } catch (_) {}
  }

  function ensureSkin(skinId) {
    const id = skinId === '01' ? '01' : '02';
    if (skins[id]) return skins[id];
    const base = `pjsk/mmw/skins/${id}`;
    const skin = {
      id,
      notes: loadImg(`${base}/notes.png`),
      longLine: null,
      sync: loadImg(`${base}/simultaneousLine.png`),
      traceEff: loadImg(`${base}/traceLine_eff.png`),
      tickNorm: loadImg(`${base}/noteskin/notes_long_among.png`),
      tickCrit: loadImg(`${base}/noteskin/notes_long_among_crtcl.png`),
      traceGemNorm: loadImg(`${base}/noteskin/notes_friction_among_long.png`),
      traceGemCrit: loadImg(`${base}/noteskin/notes_friction_among_crtcl.png`),
      traceGemFlick: loadImg(`${base}/noteskin/notes_friction_among_flick.png`),
      flickUp: [],
      flickDiag: [],
      flickCritUp: [],
      flickCritDiag: [],
      longColors: defaultLongColors(id),
    };
    skin.longLine = loadImg(`${base}/longNoteLine.png`, (img) => hydrateSkinLongColors(skin, img));
    for (let w = 1; w <= 6; w += 1) {
      const ww = String(w).padStart(2, '0');
      skin.flickUp[w] = loadImg(`${base}/noteskin/notes_flick_arrow_${ww}.png`);
      skin.flickDiag[w] = loadImg(`${base}/noteskin/notes_flick_arrow_${ww}_diagonal.png`);
      skin.flickCritUp[w] = loadImg(`${base}/noteskin/notes_flick_arrow_crtcl_${ww}.png`);
      skin.flickCritDiag[w] = loadImg(`${base}/noteskin/notes_flick_arrow_crtcl_${ww}_diagonal.png`);
    }
    skins[id] = skin;
    return skin;
  }

  function setSkin(skinId) {
    activeSkinId = skinId === '01' ? '01' : '02';
    return ensureSkin(activeSkinId);
  }

  function getSkin() {
    return ensureSkin(activeSkinId);
  }

  function preloadSkins() {
    ensureSkin('02');
    ensureSkin('01');
  }

  // --- Pre-baked FX sprites (lane flash, hold halo, hit rings, star burst) ---
  const baked = {
    ready: false,
    haloNormal: null,
    haloCritical: null,
    laneFlashNormal: null,
    laneFlashCritical: null,
    ringNormal: null,
    ringCritical: null,
    starBurstNormal: null,
    starBurstCritical: null,
  };

  function bakeHalo(critical) {
    const sz = 224;
    const c = makeOffscreen(sz, sz);
    const g = c.getContext('2d');
    const r = sz * 0.5;
    const grad = g.createRadialGradient(r, r, 0, r, r, r);
    if (critical) {
      grad.addColorStop(0, 'rgba(255, 252, 210, 0.96)');
      grad.addColorStop(0.32, 'rgba(255, 224, 96, 0.65)');
      grad.addColorStop(0.68, 'rgba(255, 198, 56, 0.20)');
      grad.addColorStop(1, 'rgba(255, 196, 56, 0)');
    } else {
      grad.addColorStop(0, 'rgba(220, 255, 252, 0.96)');
      grad.addColorStop(0.32, 'rgba(104, 248, 232, 0.64)');
      grad.addColorStop(0.68, 'rgba(64, 228, 220, 0.20)');
      grad.addColorStop(1, 'rgba(64, 228, 220, 0)');
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, sz, sz);
    return c;
  }

  function bakeStarBurst(critical) {
    const sz = 256;
    const c = makeOffscreen(sz, sz);
    const g = c.getContext('2d');
    const mid = sz * 0.5;
    // Soft radial glow core
    const rad = g.createRadialGradient(mid, mid, 0, mid, mid, mid);
    if (critical) {
      rad.addColorStop(0, 'rgba(255, 255, 235, 0.95)');
      rad.addColorStop(0.28, 'rgba(255, 224, 92, 0.62)');
      rad.addColorStop(0.62, 'rgba(255, 188, 42, 0.16)');
      rad.addColorStop(1, 'rgba(255, 180, 32, 0)');
    } else {
      rad.addColorStop(0, 'rgba(235, 255, 255, 0.95)');
      rad.addColorStop(0.28, 'rgba(92, 248, 238, 0.62)');
      rad.addColorStop(0.62, 'rgba(56, 212, 248, 0.16)');
      rad.addColorStop(1, 'rgba(56, 200, 248, 0)');
    }
    g.fillStyle = rad;
    g.fillRect(0, 0, sz, sz);
    // Crisp 4-point cross flare + rotated diamond sheen
    g.save();
    g.translate(mid, mid);
    for (let k = 0; k < 2; k += 1) {
      g.save();
      if (k === 1) g.rotate(Math.PI * 0.25);
      const len = k === 0 ? mid * 0.92 : mid * 0.56;
      const wid = k === 0 ? 11 : 7;
      g.fillStyle = critical ? 'rgba(255, 248, 192, 0.72)' : 'rgba(196, 255, 252, 0.72)';
      g.beginPath();
      g.moveTo(0, -len);
      g.quadraticCurveTo(wid, -wid, len, 0);
      g.quadraticCurveTo(wid, wid, 0, len);
      g.quadraticCurveTo(-wid, wid, -len, 0);
      g.quadraticCurveTo(-wid, -wid, 0, -len);
      g.closePath();
      g.fill();
      g.restore();
    }
    g.restore();
    return c;
  }

  function bakeLaneFlash(critical) {
    const c = makeOffscreen(8, 256);
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 256);
    if (critical) {
      grad.addColorStop(0, 'rgba(255, 224, 112, 0)');
      grad.addColorStop(0.55, 'rgba(255, 224, 112, 0.52)');
      grad.addColorStop(0.75, 'rgba(255, 244, 186, 0.80)');
      grad.addColorStop(1, 'rgba(255, 232, 138, 0.24)');
    } else {
      grad.addColorStop(0, 'rgba(196, 204, 255, 0)');
      grad.addColorStop(0.55, 'rgba(196, 204, 255, 0.42)');
      grad.addColorStop(0.75, 'rgba(232, 238, 255, 0.74)');
      grad.addColorStop(1, 'rgba(192, 200, 255, 0.20)');
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, 8, 256);
    return c;
  }

  function bakeRing(strokeColor, glowColor) {
    const sz = 160;
    const c = makeOffscreen(sz, sz);
    const g = c.getContext('2d');
    g.translate(sz * 0.5, sz * 0.5);
    g.rotate(Math.PI * 0.25);
    g.shadowColor = glowColor;
    g.shadowBlur = 10;
    g.strokeStyle = strokeColor;
    g.lineWidth = 3.2;
    const side = 88;
    g.strokeRect(-side * 0.5, -side * 0.5, side, side);
    g.lineWidth = 1.6;
    g.globalAlpha = 0.55;
    const inner = 66;
    g.strokeRect(-inner * 0.5, -inner * 0.5, inner, inner);
    return c;
  }

  function ensureBaked() {
    if (baked.ready || typeof document === 'undefined') return;
    baked.ready = true;
    baked.haloNormal = bakeHalo(false);
    baked.haloCritical = bakeHalo(true);
    baked.laneFlashNormal = bakeLaneFlash(false);
    baked.laneFlashCritical = bakeLaneFlash(true);
    baked.ringNormal = bakeRing('#8efcf4', 'rgba(120, 252, 242, 0.75)');
    baked.ringCritical = bakeRing('#ffe478', 'rgba(255, 224, 114, 0.80)');
    baked.starBurstNormal = bakeStarBurst(false);
    baked.starBurstCritical = bakeStarBurst(true);
    preloadSkins();
  }

  function hydrateLongNoteColors(img) {
    if (img) hydrateSkinLongColors(getSkin(), img);
  }

  // --- 1. Pixel-Exact 3-Slice Note Rendering from Official notes.png (354 x 1316) ---
  // Draws the note so its SOLID PILL BODY [coreX=57..297] aligns EXACTLY with [xL, xR] (the lane bounds),
  // while its outer neon glow [10..57] & [297..344] blooms naturally outside [xL, xR] — matching younithm_output.mp4!
  function drawNoteFromSheet(ctx, rowKey, laneLeftPct, laneRightPct, yPct, hPct, cw, ch) {
    const skin = getSkin();
    const sheet = skin.notes;
    if (!sheet || !sheet.complete || !sheet.naturalWidth) return false;
    const sy = NOTE_ROW_Y[rowKey];
    if (sy == null) return false;

    const xL = (laneLeftPct / 100) * cw;
    const xR = (laneRightPct / 100) * cw;
    const laneW = Math.max(2, xR - xL);
    const h = (hPct / 100) * ch;
    const y = (yPct / 100) * ch - h * 0.5;

    // Natural cap width preserves exact 81:186 aspect; clamp innerCap so caps never overlap on 1-lane notes
    const maxCapByLane = (laneW * 0.49) / NOTE_INNER_FRAC;
    const capW = Math.min(maxCapByLane, h * NOTE_CAP_ASPECT);
    const innerCap = capW * NOTE_INNER_FRAC;
    const outerGlow = capW * NOTE_OUTER_FRAC;
    const midX = xL + innerCap;
    const midW = Math.max(0, (xR - innerCap) - midX);

    // Left cap (src x=10..91)
    ctx.drawImage(
      sheet,
      NOTE_SIDE_PAD, sy, NOTE_CAP_SRC_W, NOTE_SRC_H,
      xL - outerGlow, y, capW, h,
    );
    // Middle stretch (src x=91..263)
    if (midW > 0.25) {
      ctx.drawImage(
        sheet,
        NOTE_SIDE_WIDTH, sy, NOTE_MID_SRC_W, NOTE_SRC_H,
        midX - 0.5, y, midW + 1, h,
      );
    }
    // Right cap (src x=263..344)
    ctx.drawImage(
      sheet,
      NOTE_SRC_W - NOTE_SIDE_WIDTH, sy, NOTE_CAP_SRC_W, NOTE_SRC_H,
      xR - innerCap, y, capW, h,
    );
    return true;
  }

  // Legacy wrapper for any fallback caller
  function drawNote3Slice(ctx, img, cxPct, yPct, wPct, hPct, cw, ch) {
    if (!img || !img.complete || !img.naturalWidth) return;
    const w = (wPct / 100) * cw;
    const h = (hPct / 100) * ch;
    const x = (cxPct / 100) * cw - w * 0.5;
    const y = (yPct / 100) * ch - h * 0.5;
    ctx.drawImage(img, x, y, w, h);
  }

  // --- 2. Official Trace Note (slim bar from notes.png rows 4-6 + official 3D crystal diamond) ---
  function drawTraceNote(ctx, kind, laneLeftPct, laneRightPct, yPct, hPct, s, cw, ch) {
    // kind: 'normal' | 'critical' | 'flick'
    const rowKey = kind === 'critical' ? 'trace_crit' : (kind === 'flick' ? 'trace_flick' : 'trace_norm');
    drawNoteFromSheet(ctx, rowKey, laneLeftPct, laneRightPct, yPct, hPct, cw, ch);

    const skin = getSkin();
    const gem = kind === 'critical' ? skin.traceGemCrit : (kind === 'flick' ? skin.traceGemFlick : skin.traceGemNorm);
    if (gem && gem.complete && gem.naturalWidth) {
      const cx = ((laneLeftPct + laneRightPct) * 0.5 / 100) * cw;
      const cy = (yPct / 100) * ch;
      const gsz = (Math.max(1.2, s * 4.4) / 100) * ch;
      const gw = gsz * (gem.naturalWidth / Math.max(1, gem.naturalHeight));
      ctx.drawImage(gem, cx - gw * 0.5, cy - gsz * 0.5, gw, gsz);
    }
  }

  // --- 3. Official 3D Crystal Hold Tick Diamond (notes_long_among[_crtcl].png) ---
  function drawHoldTick(ctx, critical, cx, cy, s, ch) {
    const skin = getSkin();
    const spr = critical ? skin.tickCrit : skin.tickNorm;
    if (!spr || !spr.complete || !spr.naturalWidth) return;
    const gh = (Math.max(1.2, s * 4.9) / 100) * ch;
    const gw = gh * (spr.naturalWidth / Math.max(1, spr.naturalHeight));
    ctx.drawImage(spr, cx - gw * 0.5, cy - gh * 0.5, gw, gh);
  }

  // --- 4. Official Width-Matched Animated Flick Arrows (notes_flick_arrow_01..06[_diagonal].png) ---
  function drawFlickArrow(ctx, dir, critical, noteW, cxPct, yPct, s, cw, ch, animTimeMs) {
    const skin = getSkin();
    const key = dir === 'left' ? 'left' : (dir === 'right' ? 'right' : 'up');
    const wIdx = Math.max(1, Math.min(6, Math.round(noteW || 1)));
    const isDiag = key === 'left' || key === 'right';
    const bank = critical
      ? (isDiag ? skin.flickCritDiag : skin.flickCritUp)
      : (isDiag ? skin.flickDiag : skin.flickUp);
    const sprite = bank[wIdx];
    if (!sprite || !sprite.complete || !sprite.naturalWidth) return;

    // Match MikuMikuWorld ScorePreview.cpp:1678 width-proportional sizing + crisp perspective scaling
    const laneUnits = Math.max(1, Math.min(6, noteW || 1));
    const widthFactor = 0.72 + laneUnits * 0.24;
    const aw = (Math.max(2.0, s * 4.4 * widthFactor) / 100) * cw;
    const ah = aw * (sprite.naturalHeight / Math.max(1, sprite.naturalWidth));

    // 500ms periodic float + cubic ease-in fade (ScorePreview.cpp:1691-1698)
    const cycleT = (((animTimeMs * 0.001) % 0.5) + 0.5) % 0.5 / 0.5;
    const fade = 1 - cycleT * cycleT * cycleT;
    const liftPx = cycleT * ah * 0.52;
    const dirSign = key === 'left' ? -1 : (key === 'right' ? 1 : 0);
    const shiftX = dirSign * cycleT * aw * 0.24;

    const cx = (cxPct / 100) * cw + shiftX;
    const cy = ((yPct - s * 1.1) / 100) * ch - ah * 0.44 - liftPx;

    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = prevAlpha * Math.max(0.08, fade);
    if (key === 'right') {
      // Official MMW diagonal arrow points left; mirror horizontally for right!
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(-1, 1);
      ctx.drawImage(sprite, -aw * 0.5, -ah * 0.5, aw, ah);
      ctx.restore();
    } else {
      ctx.drawImage(sprite, cx - aw * 0.5, cy - ah * 0.5, aw, ah);
    }
    ctx.globalAlpha = prevAlpha;
  }

  // --- 5. SV-Breakpoint-Split Hold & Guide Segments (100% Exact under Negative SV & 30x!) ---
  function compileRibbonSegments(points, isGuide, svSegs, scrollPosAt) {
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
      const a0 = a.alpha != null ? a.alpha : (isGuide ? Math.max(0.2, 1 - (i / total) * 0.8) : 1);
      const a1 = b.alpha != null ? b.alpha : (isGuide ? Math.max(0.2, 1 - ((i + 1) / total) * 0.8) : 1);
      const isStraight = (ease === 'linear' || ease === 'l') && Math.abs(l0 - l1) < 1e-4 && Math.abs(r0 - r1) < 1e-4;
      const parentDur = Math.max(0.001, b.at - a.at);

      // Split at every SV breakpoint strictly inside (a.at, b.at) so EVERY sub-segment has CONSTANT SV!
      const cuts = [a.at];
      if (Array.isArray(svSegs) && svSegs.length > 1) {
        for (let k = 0; k < svSegs.length; k += 1) {
          const svT = svSegs[k].t;
          if (svT > a.at + 0.001 && svT < b.at - 0.001) cuts.push(svT);
        }
      }
      cuts.push(b.at);

      for (let c = 0; c < cuts.length - 1; c += 1) {
        const subT0 = cuts[c];
        const subT1 = cuts[c + 1];
        if (subT1 <= subT0 + 1e-4) continue;
        const pos0 = scrollPosAt ? scrollPosAt(subT0) : a.pos;
        const pos1 = scrollPosAt ? scrollPosAt(subT1) : b.pos;
        const frac0 = (subT0 - a.at) / parentDur;
        const frac1 = (subT1 - a.at) / parentDur;
        segs.push({
          t0: subT0,
          t1: subT1,
          parentT0: a.at,
          parentDur,
          pos0,
          pos1,
          l0,
          r0,
          l1,
          r1,
          ease,
          isStraight,
          isGuide: Boolean(isGuide),
          alpha0: a0 + (a1 - a0) * frac0,
          alpha1: a0 + (a1 - a0) * frac1,
        });
      }
    }
    return segs;
  }

  function computeAdaptiveSteps(seg, visSpan, lead) {
    if (seg.isStraight) return 1;
    const base = (seg.ease === 'linear' || seg.ease === 'l') ? 8 : 14;
    const ratio = Math.max(visSpan / Math.max(1, lead), 4.5399e-5);
    const steps = base + Math.round(Math.log(ratio));
    return steps < 2 ? 2 : (steps > MAX_RIBBON_STEPS ? MAX_RIBBON_STEPS : steps);
  }

  // Breathing hold color matching MikuMikuWorld holdline.frag / ScorePreview.cpp:1553
  function getHoldStyle(critical, headState, isLitHold, deltaActiveMs) {
    const pal = getSkin().longColors;
    if (headState !== 'pending' && !isLitHold) {
      const c = critical ? pal.critReleased : pal.released;
      return {
        fill: `rgba(${c.fill[0]},${c.fill[1]},${c.fill[2]},0.42)`,
        edge: `rgba(${c.edge[0]},${c.edge[1]},${c.edge[2]},0.35)`,
        glow: null,
      };
    }
    const base = critical ? pal.critNormal : pal.normal;
    if (!isLitHold) {
      return {
        fill: `rgba(${base.fill[0]},${base.fill[1]},${base.fill[2]},0.78)`,
        edge: `rgba(${base.edge[0]},${base.edge[1]},${base.edge[2]},0.55)`,
        glow: null,
      };
    }
    const act = critical ? pal.critActive : pal.active;
    const dtSec = Math.max(0, deltaActiveMs) * 0.001;
    const normalAlpha = (Math.cos(dtSec * Math.PI * 2) + 2) / 3;
    const mix = 1 - normalAlpha * 0.72;
    const fr = Math.round(base.fill[0] + (act.fill[0] - base.fill[0]) * mix);
    const fg = Math.round(base.fill[1] + (act.fill[1] - base.fill[1]) * mix);
    const fb = Math.round(base.fill[2] + (act.fill[2] - base.fill[2]) * mix);
    const er = Math.round(base.edge[0] + (act.edge[0] - base.edge[0]) * mix);
    const eg = Math.round(base.edge[1] + (act.edge[1] - base.edge[1]) * mix);
    const eb = Math.round(base.edge[2] + (act.edge[2] - base.edge[2]) * mix);
    const fa = (0.86 + 0.12 * mix).toFixed(3);
    return {
      fill: `rgba(${fr},${fg},${fb},${fa})`,
      edge: `rgba(${er},${eg},${eb},0.72)`,
      glow: `rgba(255,255,255,${(0.14 + 0.14 * mix).toFixed(3)})`,
    };
  }

  // Exact O(1) SV-aware ribbon renderer (zero hard border strokes, flush edges, exact negative-SV clipping!)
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
    glowFill,
    canvasDpr,
    scrollPosAt,
    projectInto,
    clampToElapsed,
    isGuide,
  ) {
    if (!segs || !segs.length) return;
    const minT = clampToElapsed ? elapsed : -1e9;
    const minVis = -normalBad * 0.65;
    const maxVis = lead;
    const halfCw = cw * 0.5;
    const invCh100 = ch / 100;
    const invCw100 = cw / 100;
    const invLanes = 1 / activeLaneCount;

    for (let sIdx = 0; sIdx < segs.length; sIdx += 1) {
      const seg = segs[sIdx];
      if (seg.t1 <= minT) continue;

      let tStart = seg.t0 < minT ? minT : seg.t0;
      let tEnd = seg.t1;
      if (tEnd <= tStart + 0.001) continue;

      // Because seg is split at every SV breakpoint, pos(t) is strictly LINEAR on [seg.t0, seg.t1]!
      const segDur = seg.t1 - seg.t0;
      const dPos = seg.pos1 - seg.pos0;
      const v0 = seg.pos0 + dPos * ((tStart - seg.t0) / segDur) - nowPos;
      const v1 = seg.pos0 + dPos * ((tEnd - seg.t0) / segDur) - nowPos;
      const vMin = v0 < v1 ? v0 : v1;
      const vMax = v0 > v1 ? v0 : v1;
      if (vMax < minVis || vMin > maxVis) continue;

      // Exact linear clipping of [tStart, tEnd] to vis in [minVis, maxVis] (works for BOTH positive AND negative SV!)
      if (Math.abs(dPos) > 1e-5) {
        const slope = dPos / segDur; // pos per ms
        const tA = seg.t0 + (nowPos + minVis - seg.pos0) / slope;
        const tB = seg.t0 + (nowPos + maxVis - seg.pos0) / slope;
        const clipLo = tA < tB ? tA : tB;
        const clipHi = tA > tB ? tA : tB;
        if (clipLo > tStart) tStart = clipLo;
        if (clipHi < tEnd) tEnd = clipHi;
      }
      if (tEnd <= tStart + 0.001) continue;

      const vis0 = seg.pos0 + dPos * ((tStart - seg.t0) / segDur) - nowPos;
      const vis1 = seg.pos0 + dPos * ((tEnd - seg.t0) / segDur) - nowPos;
      const visSpan = Math.abs(vis1 - vis0);
      const steps = computeAdaptiveSteps(seg, visSpan, lead);

      let validCount = 0;
      for (let i = 0; i <= steps; i += 1) {
        const frac = i / steps;
        const t = tStart + (tEnd - tStart) * frac;
        let vis = seg.pos0 + dPos * ((t - seg.t0) / segDur) - nowPos;
        if (vis < 0 && clampToElapsed) vis = 0;
        else if (vis < minVis) vis = minVis;
        else if (vis > maxVis) vis = maxVis;
        projectInto(vis, _proj);
        const y = _proj.yPct * invCh100;
        const trackW = _proj.trackW;
        const u = easeValue((t - seg.parentT0) / seg.parentDur, seg.ease);
        const laneL = seg.l0 + (seg.l1 - seg.l0) * u;
        const laneR = seg.r0 + (seg.r1 - seg.r0) * u;
        const pad = padRatio ? (trackW * invLanes * padRatio) : 0;
        _lx[i] = halfCw + ((laneL * invLanes - 0.5) * trackW + pad) * invCw100;
        _ly[i] = y;
        _rx[i] = halfCw + ((laneR * invLanes - 0.5) * trackW - pad) * invCw100;
        _ry[i] = y;
        validCount = i + 1;
      }
      if (validCount < 2) continue;

      let prevAlpha = 1;
      if (isGuide) {
        prevAlpha = ctx.globalAlpha;
        const midAlpha = 0.5 * (seg.alpha0 + seg.alpha1);
        ctx.globalAlpha = prevAlpha * Math.max(0.12, Math.min(1, midAlpha));
      }

      // Main luminous ribbon body (flush with note solid pill edges, zero hard outline!)
      ctx.beginPath();
      ctx.moveTo(_lx[0], _ly[0]);
      for (let i = 1; i < validCount; i += 1) ctx.lineTo(_lx[i], _ly[i]);
      for (let i = validCount - 1; i >= 0; i -= 1) ctx.lineTo(_rx[i], _ry[i]);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();

      // Luminous inner core highlight (recreates PJSK active hold sheen)
      if (!isGuide && validCount >= 2) {
        ctx.beginPath();
        for (let i = 0; i < validCount; i += 1) {
          const inset = (_rx[i] - _lx[i]) * 0.14;
          if (i === 0) ctx.moveTo(_lx[i] + inset, _ly[i]);
          else ctx.lineTo(_lx[i] + inset, _ly[i]);
        }
        for (let i = validCount - 1; i >= 0; i -= 1) {
          const inset = (_rx[i] - _lx[i]) * 0.14;
          ctx.lineTo(_rx[i] - inset, _ry[i]);
        }
        ctx.closePath();
        ctx.fillStyle = glowFill || 'rgba(255, 255, 255, 0.14)';
        ctx.fill();

        // Soft glowing side rails (LEFT & RIGHT rails ONLY — never top/bottom horizontal bars!)
        if (edge) {
          ctx.strokeStyle = edge;
          ctx.lineWidth = Math.max(1.0, 1.15 * canvasDpr);
          ctx.beginPath();
          ctx.moveTo(_lx[0], _ly[0]);
          for (let i = 1; i < validCount; i += 1) ctx.lineTo(_lx[i], _ly[i]);
          ctx.moveTo(_rx[0], _ry[0]);
          for (let i = 1; i < validCount; i += 1) ctx.lineTo(_rx[i], _ry[i]);
          ctx.stroke();
        }
      }

      if (isGuide) {
        ctx.globalAlpha = prevAlpha;
      }
    }
  }

  // --- 6. Pre-Baked Lane Flash, Hold Halo, Star Burst & Hit Ring ---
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

  function drawHitBurst(ctx, critical, cx, cy, sz, alpha) {
    ensureBaked();
    const spr = critical ? baked.starBurstCritical : baked.starBurstNormal;
    if (!spr || alpha <= 0.01) return;
    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = alpha;
    ctx.drawImage(spr, cx - sz * 0.5, cy - sz * 0.5, sz, sz);
    ctx.globalAlpha = prevAlpha;
  }

  function drawHitRing(ctx, critical, cx, cy, sz, alpha) {
    ensureBaked();
    const spr = critical ? baked.ringCritical : baked.ringNormal;
    if (!spr || alpha <= 0.01) return;
    const drawSz = sz * 1.9;
    const prevAlpha = ctx.globalAlpha;
    ctx.globalAlpha = alpha;
    ctx.drawImage(spr, cx - drawSz * 0.5, cy - drawSz * 0.5, drawSz, drawSz);
    ctx.globalAlpha = prevAlpha;
  }

  // --- 7. 120Hz-Priority Render-Resolution Governor (120Hz preferred, 60Hz fallback on 60Hz-only displays) ---
  const RENDER_TIERS = [1.0, 0.85, 0.7];
  const PREFERRED_MAX_FPS = 120;
  const CAP_120_MIN_DRAW_MS = 1000 / PREFERRED_MAX_FPS - 0.55; // ~7.78ms: never skips true 120Hz (~8.33ms), caps 144-240Hz to 120Hz
  function createAutoScaler(onScaleChange, storageKey = 'rank-finale:render-tier:v1') {
    let tier = 0;
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (Number.isInteger(saved) && saved >= 0 && saved < RENDER_TIERS.length) tier = saved;
    } catch {}
    let forced = null;
    const intervals = new Float32Array(512);
    const sorted = new Float32Array(512);
    let n = 0;
    let last = -1;
    let windowStart = -1;
    let badRun = 0;
    let badTotal = 0;
    let steps = 0;
    let lastChange = -1e9;
    let detectedHz = (typeof window !== 'undefined' && window.__FINALE_TARGET_FPS__) ? window.__FINALE_TARGET_FPS__ : 60;
    let capTo120 = false;
    let lastDrawMs = -1e9;
    const save = () => { try { localStorage.setItem(storageKey, String(tier)); } catch {} };
    const scaleNow = () => (forced != null ? forced : RENDER_TIERS[tier]);
    return {
      getScale() { return scaleNow(); },
      getDetectedHz() { return detectedHz; },
      setForced(scale) { forced = scale; },
      // Only throttle canvas redraws on >135Hz displays (144/165/240Hz) to hold 120Hz target;
      // on 120Hz and 60Hz displays, NEVER drop a frame!
      shouldSkipRender(nowMs) {
        if (!capTo120) {
          lastDrawMs = nowMs;
          return false;
        }
        if (nowMs - lastDrawMs < CAP_120_MIN_DRAW_MS) return true;
        lastDrawMs = nowMs;
        return false;
      },
      reset() {
        n = 0;
        last = -1;
        windowStart = -1;
        badRun = 0;
        badTotal = 0;
        steps = 0;
        lastChange = -1e9;
        lastDrawMs = -1e9;
        capTo120 = false;
      },
      pause() {
        last = -1;
        windowStart = -1;
        lastDrawMs = -1e9;
        n = 0;
      },
      finishSong() {
        if (forced == null && badTotal === 0 && tier > 0) {
          tier -= 1;
          save();
        }
      },
      tick(nowMs) {
        if (last >= 0) {
          const dt = nowMs - last;
          if (dt > 0 && dt < 250 && n < intervals.length) intervals[n++] = dt;
        }
        last = nowMs;
        if (windowStart < 0) {
          windowStart = nowMs;
          return false;
        }
        if (nowMs - windowStart < 1000 || n < 20) return false;
        windowStart = nowMs;
        for (let i = 0; i < n; i += 1) sorted[i] = intervals[i];
        const view = sorted.subarray(0, n);
        view.sort();
        const median = view[n >> 1];
        if (median > 1) {
          const rawHz = 1000 / median;
          detectedHz = rawHz >= 110 ? Math.min(PREFERRED_MAX_FPS, Math.round(rawHz)) : (rawHz >= 82 ? 90 : 60);
          capTo120 = rawHz > 135;
        }
        let longFrames = 0;
        const limit = Math.max(median * 1.6, median + 6);
        for (let i = 0; i < n; i += 1) if (intervals[i] > limit) longFrames += 1;
        const bad = longFrames / n > 0.12;
        n = 0;
        badRun = bad ? badRun + 1 : 0;
        if (bad) badTotal += 1;
        if (forced != null || !bad || badRun < 3 || steps >= 2 || tier >= RENDER_TIERS.length - 1) return false;
        if (nowMs - lastChange < 4000) return false;
        tier += 1;
        steps += 1;
        badRun = 0;
        lastChange = nowMs;
        save();
        if (typeof onScaleChange === 'function') onScaleChange(scaleNow());
        return true;
      },
    };
  }

  window.MMWRenderer = {
    ensureBaked,
    setSkin,
    getSkin,
    preloadSkins,
    hydrateLongNoteColors,
    drawNoteFromSheet,
    drawNote3Slice,
    drawTraceNote,
    compileRibbonSegments,
    computeAdaptiveSteps,
    getHoldStyle,
    drawCompiledRibbon,
    drawFlickArrow,
    drawHoldTick,
    drawLaneFlash,
    drawHoldHalo,
    drawHitBurst,
    drawHitRing,
    createAutoScaler,
  };
})();
