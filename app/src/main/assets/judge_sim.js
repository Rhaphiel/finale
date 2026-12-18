/* judge_sim.js — 「排位群终章」QA 判定模拟插件 (JUDGE SIM)
 *
 * 一个悬浮在应用最上层的 QA 小工具：读取当前 LIVE 的谱面/时钟，在正确的时间向
 * #rhythm-touch-surface 派发 PointerEvent（点击 / 滑动 / 长按），由游戏真实的
 * pointer 处理器送入 OpenSekai 判定引擎。它不调用 judgeSession.auto()，也不改分。
 *
 * 激活方式：主界面左上角「等级 500」图标连点 20 次（默认关闭并隐藏）。
 * 状态保存在 localStorage: rank-finale:judge-sim:v1
 */
(() => {
  'use strict';
  if (window.FinaleJudgeSim) return;

  const STORAGE_KEY = 'rank-finale:judge-sim:v1';
  const HOST = () => window.FinaleJudgeSimHost || null;
  const dbg = (...a) => { if (window.__JSIM_DEBUG) console.log('[JSIM]', ...a); };
  const traceRec = (...a) => { if (window.__JSIM_REC) window.__JSIM_REC.push(a); };

  // ---- 输入节奏参数（与 build/qa 的判定模拟验证脚本保持一致） ----
  const LEAD_MS = 10;            // 提前 10ms 发：60fps 帧量化后误差落在 [-10, +6.7]ms
  const LATE_SKIP_MS = 70;       // 中途开启/卡顿时，已经过去太久的音符直接放弃（避免乱按）
  const TAP_HOLD_MS = 48;        // 普通点击按住时长
  const HOLD_RELEASE_PAD_MS = 60;// 长按结束后多久松手
  const REUSE_KEEP_MS = 260;     // 被拿去滑动后延长的存活时间
  const FOLLOW_EPS = 0.3;        // 长按滑条：中心偏离超过 0.3 轨才发 move
  const EDGE_MARGIN = 0.02;      // 复用/覆盖判定时避开判定范围的正边界（浏览器坐标回算有 1e-12 级别误差）
  const H_MAG = 0.78;            // 横向滑动的位移（单位：轨宽）
  const FLICK_MAG = 56;          // 纵向滑动位移（px）
  const POINTER_ID_BASE = 70000;

  // ---------------- settings ----------------
  const DEFAULT_SETTINGS = { qa: false, enabled: false, bias: 0, pos: null };
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function loadSettings() {
    let s = { ...DEFAULT_SETTINGS };
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        s.bias = clamp(Math.round(Number(raw.bias) || 0), -150, 150);
        if (raw.pos && Number.isFinite(raw.pos.x) && Number.isFinite(raw.pos.y)) s.pos = { x: raw.pos.x, y: raw.pos.y };
      }
    } catch {}
    // 启动时始终默认关闭且隐藏，必须由主界面左上角「等级 500」图标连点 20 次唤出
    s.qa = false;
    s.enabled = false;
    return s;
  }
  let settings = loadSettings();
  let panelOpen = false;
  function saveSettings() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch {}
  }

  // ---------------- DOM refs ----------------
  let root = null;
  let pill = null;
  let panel = null;
  let elSwitch, elBias, elBiasVal, elStatus, elJudges, elProgressFill, elProgressText, elLast, elProgress;
  let touchSurface = null;
  let uiTimer = 0;
  let lastUiAt = -1e9;

  const STYLE = `
#judge-sim-root{position:fixed;left:10px;top:10px;z-index:2147483000;display:none;font-family:"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#eaf6ff;font-size:12px;line-height:1.35;text-align:left;pointer-events:none;}
#judge-sim-root.is-qa{display:block;}
#judge-sim-root *{box-sizing:border-box;}
#judge-sim-root button{appearance:none;-webkit-appearance:none;border:0;background:none;padding:0;margin:0;font:inherit;color:inherit;cursor:pointer;box-shadow:none;text-shadow:none;letter-spacing:normal;text-transform:none;line-height:1.2;min-width:0;min-height:0;}
#judge-sim-root [hidden]{display:none !important;}
#judge-sim-root .jsim-pill{pointer-events:auto;position:relative;display:flex;align-items:center;gap:7px;height:34px;padding:0 13px 0 11px;border-radius:999px;border:1px solid rgba(103,240,214,.48);background:rgba(9,13,29,.86);color:#d9fff6;font-size:11px;font-weight:800;letter-spacing:.14em;touch-action:none;user-select:none;-webkit-user-select:none;cursor:grab;box-shadow:0 4px 18px rgba(0,0,0,.5),0 0 0 1px rgba(0,0,0,.25) inset;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);}
#judge-sim-root .jsim-pill:active{cursor:grabbing;}
#judge-sim-root .jsim-dot{width:8px;height:8px;border-radius:50%;background:#70859a;box-shadow:0 0 0 2px rgba(255,255,255,.06);flex:none;transition:background .18s,box-shadow .18s;}
#judge-sim-root.is-on .jsim-dot{background:#67f0d6;box-shadow:0 0 8px rgba(103,240,214,.85);}
#judge-sim-root.is-running .jsim-dot{background:#7dffa8;box-shadow:0 0 10px rgba(125,255,168,.95);animation:jsimPulse 1.05s ease-in-out infinite;}
#judge-sim-root.is-warn .jsim-dot{background:#ffc24d;box-shadow:0 0 8px rgba(255,194,77,.9);}
#judge-sim-root.is-panel .jsim-pill{border-color:#67f0d6;}
@keyframes jsimPulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:.45;transform:scale(.78);}}
#judge-sim-root .jsim-panel{pointer-events:auto;position:absolute;left:0;bottom:calc(100% + 10px);top:auto;width:316px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);border-radius:15px;border:1px solid rgba(103,240,214,.32);background:linear-gradient(180deg,rgba(17,23,46,.97),rgba(8,12,27,.97));box-shadow:0 18px 50px rgba(0,0,0,.62),0 0 0 1px rgba(0,0,0,.35);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);overflow-x:hidden;overflow-y:auto;color:#eaf6ff;scrollbar-width:thin;scrollbar-color:rgba(103,240,214,.35) transparent;}
#judge-sim-root.is-below .jsim-panel{top:calc(100% + 10px);bottom:auto;}
#judge-sim-root .jsim-head{display:flex;align-items:center;gap:9px;padding:11px 12px 9px 14px;border-bottom:1px solid rgba(255,255,255,.07);}
#judge-sim-root .jsim-qa-badge{flex:none;font-size:9px;font-weight:900;letter-spacing:.08em;color:#1a0b17;background:#ff74b3;border-radius:5px;padding:2px 5px;line-height:1.3;}
#judge-sim-root .jsim-titles{display:flex;flex-direction:column;gap:1px;flex:1;min-width:0;}
#judge-sim-root .jsim-titles strong{font-size:13.5px;font-weight:800;letter-spacing:.02em;white-space:nowrap;}
#judge-sim-root .jsim-titles span{font-size:8.5px;font-weight:700;letter-spacing:.24em;color:rgba(181,214,234,.48);white-space:nowrap;}
#judge-sim-root .jsim-icon-btn{flex:none;width:26px;height:26px;border-radius:7px;color:rgba(234,246,255,.58);font-size:19px;line-height:1;display:flex;align-items:center;justify-content:center;}
#judge-sim-root .jsim-icon-btn:hover{background:rgba(255,255,255,.09);color:#ffffff;}
#judge-sim-root .jsim-body{padding:11px 14px 10px;}
#judge-sim-root .jsim-row{display:flex;align-items:center;justify-content:space-between;gap:12px;}
#judge-sim-root .jsim-row-text{display:flex;flex-direction:column;gap:2px;min-width:0;}
#judge-sim-root .jsim-label{font-size:12px;font-weight:800;color:#eef9ff;letter-spacing:.01em;}
#judge-sim-root .jsim-sub{font-size:10px;line-height:1.45;color:rgba(190,214,232,.6);}
#judge-sim-root .jsim-switch{flex:none;position:relative;width:44px;height:24px;border-radius:999px;background:rgba(255,255,255,.16);transition:background .18s;border:1px solid rgba(255,255,255,.12) !important;}
#judge-sim-root .jsim-switch i{position:absolute;left:2px;top:2px;width:18px;height:18px;border-radius:50%;background:#f4fbff;transition:transform .18s cubic-bezier(.3,1.4,.5,1);box-shadow:0 1px 3px rgba(0,0,0,.35);}
#judge-sim-root .jsim-switch[aria-checked="true"]{background:#2bd9b7;border-color:rgba(103,240,214,.65) !important;}
#judge-sim-root .jsim-switch[aria-checked="true"] i{transform:translateX(20px);background:#04231e;}
#judge-sim-root .jsim-bias{margin-top:10px;padding-top:9px;border-top:1px dashed rgba(255,255,255,.1);}
#judge-sim-root .jsim-bias-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:2px;}
#judge-sim-root .jsim-bias-head output{font-size:11.5px;font-weight:800;color:#67f0d6;font-variant-numeric:tabular-nums;}
#judge-sim-root input[type=range].jsim-range{-webkit-appearance:none;appearance:none;display:block;width:100%;height:18px;margin:0;padding:0;background:transparent;cursor:pointer;accent-color:#67f0d6;}
#judge-sim-root input[type=range].jsim-range::-webkit-slider-runnable-track{height:4px;border-radius:999px;background:linear-gradient(90deg,#ff8a5c 0%,#67f0d6 50%,#ff8a5c 100%);opacity:.75;}
#judge-sim-root input[type=range].jsim-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;margin-top:-5px;border-radius:50%;background:#f2fffc;border:2px solid #2bd9b7;box-shadow:0 0 8px rgba(103,240,214,.6);}
#judge-sim-root input[type=range].jsim-range::-moz-range-track{height:4px;border-radius:999px;background:linear-gradient(90deg,#ff8a5c 0%,#67f0d6 50%,#ff8a5c 100%);opacity:.75;}
#judge-sim-root input[type=range].jsim-range::-moz-range-thumb{width:12px;height:12px;border-radius:50%;background:#f2fffc;border:2px solid #2bd9b7;}
#judge-sim-root .jsim-bias-scale{display:flex;justify-content:space-between;font-size:9px;color:rgba(178,203,222,.48);letter-spacing:.02em;margin-top:1px;}
#judge-sim-root .jsim-status{margin-top:9px;display:flex;align-items:center;gap:6px;border-radius:8px;padding:6px 9px;font-size:10.5px;font-weight:700;letter-spacing:.01em;color:#b9fbf0;background:rgba(103,240,214,.075);border:1px solid rgba(103,240,214,.16);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#judge-sim-root.is-warn .jsim-status{color:#ffe0a3;background:rgba(255,194,77,.09);border-color:rgba(255,194,77,.24);}
#judge-sim-root .jsim-stats{margin-top:7px;border-radius:8px;padding:7px 9px 8px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.055);}
#judge-sim-root .jsim-judges{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;}
#judge-sim-root .jsim-judges span{display:flex;flex-direction:column;align-items:center;gap:1px;border-radius:6px;padding:3px 0 2px;background:rgba(0,0,0,.18);min-width:0;}
#judge-sim-root .jsim-judges em{font-style:normal;font-size:8.5px;font-weight:900;letter-spacing:.08em;opacity:.68;}
#judge-sim-root .jsim-judges b{font-size:13px;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.15;}
#judge-sim-root .jsim-judges span[data-k="PERFECT"]{color:#ffe27a;}
#judge-sim-root .jsim-judges span[data-k="GREAT"]{color:#ff9bd3;}
#judge-sim-root .jsim-judges span[data-k="GOOD"]{color:#67f0d6;}
#judge-sim-root .jsim-judges span[data-k="BAD"]{color:#ffa06b;}
#judge-sim-root .jsim-judges span[data-k="MISS"]{color:#ff6f86;}
#judge-sim-root .jsim-progress{display:flex;align-items:center;gap:8px;margin-top:7px;}
#judge-sim-root .jsim-progress-bar{flex:1;height:4px;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden;}
#judge-sim-root .jsim-progress-bar i{display:block;height:100%;width:0%;border-radius:999px;background:linear-gradient(90deg,#67f0d6,#4fa8ff);transition:width .12s linear;}
#judge-sim-root .jsim-progress-text{font-size:9.5px;font-weight:700;color:rgba(196,220,236,.62);font-variant-numeric:tabular-nums;white-space:nowrap;}
#judge-sim-root .jsim-last{margin-top:7px;border-radius:7px;padding:5px 8px;font-size:10px;line-height:1.45;font-weight:700;color:#ffd68a;background:rgba(255,194,77,.08);border:1px solid rgba(255,194,77,.2);word-break:break-all;}
#judge-sim-root .jsim-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 14px 9px;border-top:1px solid rgba(255,255,255,.07);font-size:9px;color:rgba(172,198,219,.45);}
#judge-sim-root .jsim-foot button{font-size:9.5px;font-weight:700;color:rgba(174,209,231,.72);text-decoration:underline;text-underline-offset:2px;white-space:nowrap;}
#judge-sim-root .jsim-foot button:hover{color:#ffffff;}
`;

  function createDom() {
    if (root) return;
    const st = document.createElement('style');
    st.id = 'judge-sim-style';
    st.textContent = STYLE;
    document.head.appendChild(st);

    root = document.createElement('div');
    root.id = 'judge-sim-root';
    root.className = 'jsim-root';
    root.innerHTML = [
      '<section class="jsim-panel" id="judge-sim-panel" role="dialog" aria-label="判定模拟插件" hidden>',
      '  <header class="jsim-head">',
      '    <span class="jsim-qa-badge">QA</span>',
      '    <div class="jsim-titles"><strong>判定模拟</strong><span>JUDGE SIM</span></div>',
      '    <button type="button" class="jsim-icon-btn" id="judge-sim-close" aria-label="收起面板">×</button>',
      '  </header>',
      '  <div class="jsim-body">',
      '    <div class="jsim-row">',
      '      <div class="jsim-row-text"><span class="jsim-label">自动输入</span><span class="jsim-sub" id="judge-sim-mode-hint">进入 LIVE 后自动点击 / 滑动 / 长按</span></div>',
      '      <button type="button" class="jsim-switch" id="judge-sim-switch" role="switch" aria-checked="false" aria-label="自动输入开关"><i></i></button>',
      '    </div>',
      '    <div class="jsim-bias">',
      '      <div class="jsim-bias-head"><span class="jsim-label">输入偏差</span><output id="judge-sim-bias-val">0 ms</output></div>',
      '      <input type="range" class="jsim-range" id="judge-sim-bias" min="-150" max="150" step="1" value="0" aria-label="输入偏差：负数提前，正数延后">',
      '      <div class="jsim-bias-scale"><span>提前 −150</span><span>准点 0</span><span>延后 +150</span></div>',
      '    </div>',
      '    <div class="jsim-status" id="judge-sim-status">待机</div>',
      '    <div class="jsim-stats">',
      '      <div class="jsim-judges" id="judge-sim-judges">',
      '        <span data-k="PERFECT"><em>PERFECT</em><b>0</b></span>',
      '        <span data-k="GREAT"><em>GREAT</em><b>0</b></span>',
      '        <span data-k="GOOD"><em>GOOD</em><b>0</b></span>',
      '        <span data-k="BAD"><em>BAD</em><b>0</b></span>',
      '        <span data-k="MISS"><em>MISS</em><b>0</b></span>',
      '      </div>',
      '      <div class="jsim-progress"><div class="jsim-progress-bar"><i id="judge-sim-progress-fill"></i></div><span class="jsim-progress-text" id="judge-sim-progress-text">0 / 0</span></div>',
      '    </div>',
      '    <div class="jsim-last" id="judge-sim-last" hidden></div>',
      '  </div>',
      '  <footer class="jsim-foot"><span>主界面等级500 ×20 可切换</span><button type="button" id="judge-sim-disable-qa">退出 QA</button></footer>',
      '</section>',
      '<button type="button" class="jsim-pill" id="judge-sim-pill" aria-expanded="false" aria-controls="judge-sim-panel" title="判定模拟（QA）"><i class="jsim-dot"></i><span>SIM</span></button>',
    ].join('\n');
    document.body.appendChild(root);

    pill = root.querySelector('#judge-sim-pill');
    panel = root.querySelector('#judge-sim-panel');
    elSwitch = root.querySelector('#judge-sim-switch');
    elBias = root.querySelector('#judge-sim-bias');
    elBiasVal = root.querySelector('#judge-sim-bias-val');
    elStatus = root.querySelector('#judge-sim-status');
    elJudges = root.querySelector('#judge-sim-judges');
    elProgress = root.querySelector('.jsim-progress');
    elProgressFill = root.querySelector('#judge-sim-progress-fill');
    elProgressText = root.querySelector('#judge-sim-progress-text');
    elLast = root.querySelector('#judge-sim-last');

    elBias.value = String(settings.bias);
    elBiasVal.textContent = fmtBias(settings.bias);

    elBias.addEventListener('input', () => {
      settings.bias = clamp(Math.round(Number(elBias.value) || 0), -150, 150);
      elBiasVal.textContent = fmtBias(settings.bias);
      saveSettings();
      refreshUi(true);
    });
    elSwitch.addEventListener('click', () => setEnabled(!settings.enabled));
    root.querySelector('#judge-sim-close').addEventListener('click', () => setPanelOpen(false));
    root.querySelector('#judge-sim-disable-qa').addEventListener('click', () => setQa(false));

    bindPillDrag();
    bindHomeRankGesture();
    applyPosition();
    syncSettingsUi();
    // Keep the HUD fresh even when no rAF is running (song select / result screens).
    uiTimer = window.setInterval(() => refreshUi(false), 400);
  }

  function fmtBias(v) { return (v > 0 ? '+' : '') + v + ' ms'; }

  // ---------------- pill drag & panel ----------------
  let drag = null;
  let suppressClick = false;

  function bindPillDrag() {
    pill.addEventListener('pointerdown', (e) => {
      if (typeof e.button === 'number' && e.button !== 0 && e.pointerType === 'mouse') return;
      const r = root.getBoundingClientRect();
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
      suppressClick = false;
      try { pill.setPointerCapture(e.pointerId); } catch {}
      e.stopPropagation();
    });
    pill.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      moveRootTo(drag.ox + dx, drag.oy + dy);
    });
    const endDrag = (e) => {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      const moved = drag.moved;
      drag = null;
      if (moved) {
        suppressClick = true;
        const w = window.innerWidth || 1;
        const h = window.innerHeight || 1;
        const r = root.getBoundingClientRect();
        settings.pos = { x: r.left / w, y: r.top / h };
        saveSettings();
        if (panelOpen) positionPanel();
      }
    };
    pill.addEventListener('pointerup', endDrag);
    pill.addEventListener('pointercancel', endDrag);
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      if (suppressClick) { suppressClick = false; e.preventDefault(); return; }
      setPanelOpen(!panelOpen);
    });
    window.addEventListener('resize', () => { applyPosition(); if (panelOpen) positionPanel(); });
  }

  function applyPosition() {
    if (!root) return;
    const w = window.innerWidth || 1280;
    const h = window.innerHeight || 720;
    let x = settings.pos ? settings.pos.x * w : 10;
    let y = settings.pos ? settings.pos.y * h : h - 48;
    moveRootTo(x, y);
  }
  function moveRootTo(x, y) {
    const w = window.innerWidth || 1280;
    const h = window.innerHeight || 720;
    const x2 = clamp(Math.round(x), 4, Math.max(4, w - 78));
    const y2 = clamp(Math.round(y), 4, Math.max(4, h - 40));
    root.style.left = x2 + 'px';
    root.style.top = y2 + 'px';
  }

  function setPanelOpen(open) {
    panelOpen = Boolean(open);
    if (panel) panel.hidden = !panelOpen;
    if (pill) pill.setAttribute('aria-expanded', String(panelOpen));
    if (root) root.classList.toggle('is-panel', panelOpen);
    if (panelOpen) { positionPanel(); refreshUi(true); }
  }
  function positionPanel() {
    if (!panel || panel.hidden) return;
    panel.style.left = '0px';
    panel.style.maxHeight = '';
    root.classList.remove('is-below');
    const rr = root.getBoundingClientRect();
    let pr = panel.getBoundingClientRect();
    const naturalH = pr.height;
    const spaceAbove = Math.max(0, rr.top - 12);
    const spaceBelow = Math.max(0, window.innerHeight - rr.bottom - 12);
    let below = naturalH > spaceAbove && (naturalH <= spaceBelow || spaceBelow > spaceAbove);
    if (below) root.classList.add('is-below');
    pr = panel.getBoundingClientRect();
    const avail = below ? spaceBelow : spaceAbove;
    if (naturalH > avail) {
      panel.style.maxHeight = Math.max(110, Math.floor(avail)) + 'px';
      pr = panel.getBoundingClientRect();
    }
    let shift = 0;
    if (pr.right > window.innerWidth - 6) shift -= pr.right - (window.innerWidth - 6);
    if (pr.left + shift < 6) shift += 6 - (pr.left + shift);
    panel.style.left = shift + 'px';
  }

  function syncSettingsUi() {
    if (!root) return;
    root.classList.toggle('is-qa', settings.qa);
    root.classList.toggle('is-on', Boolean(settings.enabled && settings.qa));
    if (elSwitch) elSwitch.setAttribute('aria-checked', String(Boolean(settings.enabled)));
    if (elBias) elBias.value = String(settings.bias);
    if (elBiasVal) elBiasVal.textContent = fmtBias(settings.bias);
    if (panel) panel.hidden = !panelOpen;
    if (pill) pill.setAttribute('aria-expanded', String(panelOpen));
    root.classList.toggle('is-panel', panelOpen);
  }

  function setQa(on) {
    settings.qa = Boolean(on);
    if (!settings.qa) {
      settings.enabled = false;
      stopDriver();
      releaseAllPointers();
    }
    saveSettings();
    syncSettingsUi(); // must make the root visible before measuring the panel
    setPanelOpen(Boolean(settings.qa));
    refreshUi(true);
  }
  function setEnabled(on) {
    const next = Boolean(on);
    if (next === settings.enabled) return;
    if (next) {
      const host = HOST();
      if (host && typeof host.disableAutoLive === 'function') host.disableAutoLive();
      settings.enabled = true;
    } else {
      settings.enabled = false;
      stopDriver();
      releaseAllPointers();
    }
    saveSettings();
    syncSettingsUi();
    refreshUi(true);
  }

  // ---------------- home-screen secret gesture (20 consecutive taps on top-left 等级 500 badge) ----------------
  function bindHomeRankGesture() {
    const REQUIRED_TAPS = 20;
    const MAX_TAP_GAP_MS = 1200;
    let tapCount = 0;
    let lastTapAt = 0;
    document.addEventListener('click', (e) => {
      const home = document.querySelector('section.screen[data-screen="home"]');
      if (!home || home.hidden) {
        tapCount = 0;
        return;
      }
      const badge = home.querySelector('#home-profile-bar .profile-rank-box');
      if (!badge) return;
      const inTarget = e.target && typeof e.target.closest === 'function' && badge.contains(e.target);
      const r = badge.getBoundingClientRect();
      const inRect = r.width > 0 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inTarget && !inRect) {
        tapCount = 0;
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      const now = performance.now();
      if (lastTapAt > 0 && now - lastTapAt > MAX_TAP_GAP_MS) {
        tapCount = 0;
      }
      lastTapAt = now;
      tapCount += 1;
      if (tapCount >= REQUIRED_TAPS) {
        tapCount = 0;
        lastTapAt = 0;
        setQa(!settings.qa);
      }
    }, true);
  }

  // ---------------- pure helpers (same interpolation as app.js) ----------------
  function easeCurve(t, ease) {
    const c = Math.max(0, Math.min(1, t));
    if (ease === 'in' || ease === 'i') return c * c;
    if (ease === 'out' || ease === 'o') return 1 - (1 - c) * (1 - c);
    if (ease === 'inout' || ease === 'io') return c < 0.5 ? 2 * c * c : 1 - 2 * (1 - c) * (1 - c);
    if (ease === 'outin' || ease === 'oi') return c < 0.5 ? 0.5 * (1 - (1 - 2 * c) * (1 - 2 * c)) : 0.5 + 0.5 * (2 * c - 1) * (2 * c - 1);
    return c;
  }
  function samplePathAt(points, t) {
    if (!points || !points.length) return { lane: 0, w: 1 };
    if (points.length === 1 || t <= points[0].at) return { lane: points[0].lane, w: points[0].w };
    const last = points[points.length - 1];
    if (t >= last.at) return { lane: last.lane, w: last.w };
    for (let i = 0; i < points.length - 1; i += 1) {
      const a = points[i];
      const b = points[i + 1];
      if (t >= a.at && t <= b.at) {
        const span = Math.max(0.001, b.at - a.at);
        const u = easeCurve((t - a.at) / span, a.ease);
        return { lane: a.lane + (b.lane - a.lane) * u, w: a.w + (b.w - a.w) * u };
      }
    }
    return { lane: last.lane, w: last.w };
  }
  function fmtMs(ms) {
    if (!Number.isFinite(ms) || ms < 0) ms = 0;
    const s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  // ---------------- simulation core ----------------
  const sim = {
    runId: null,
    notes: null,
    states: null,
    releaseTails: false,
    laneW: 72,
    originX: 0,
    baseY: 0,
    elapsed: 0,
    skipped: 0,
    nonPerfect: [],
    lastBad: null,
    song: null,
    total: 0,
    runStarted: false,
    lastFrameNow: 0,
    lastElapsed: 0,
    rate: 1,
    processedSeq: 0,
    currentElapsed: 0,
  };
  let driverTimer = 0;

  function kindOf(n) {
    if (n.isHold) return 'hold';
    if (n.type === 'trace') return n.flick ? 'traceFlick' : 'trace';
    return n.flick ? 'flick' : 'tap';
  }
  function tailKindOf(n, releaseTails) {
    if (n.hiddenTail) return 'hidden';
    if (n.tailTrace && n.tailFlick) return 'traceFlick';
    if (n.tailFlick) return 'flick';
    if (n.tailTrace) return 'trace';
    return releaseTails ? 'release' : 'silent';
  }
  function pointerIdFor(i) { return POINTER_ID_BASE + i; }

  function updateGeometry(host) {
    const stage = document.getElementById('rhythm-notes');
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const geo = host.getGeometry ? host.getGeometry() : { wJudge: 78.6, yJudge: 411.4 / 560 * 100 };
    if (rect.width > 0 && rect.height > 0) {
      sim.laneW = rect.width * (geo.wJudge / 100) / 12;
      sim.originX = rect.left + rect.width / 2 - 5.5 * sim.laneW;
      sim.baseY = rect.top + rect.height * (geo.yJudge / 100);
    }
  }

  function initRun(host, runId) {
    sim.runId = runId;
    sim.notes = host.getNotes();
    sim.releaseTails = Boolean(host.getReleaseTails());
    sim.song = host.getSongInfo ? host.getSongInfo() : null;
    sim.states = new Array(sim.notes.length);
    for (let i = 0; i < sim.notes.length; i += 1) {
      const n = sim.notes[i];
      sim.states[i] = {
        kind: kindOf(n),
        started: false,
        done: false,
        released: false,
        passive: false,
        tailSwiped: false,
        tailSwipeSeq: 0,
        recenter: false,
        lastCenter: 0,
        laneProcessed: 0,
        px: 0,
        py: 0,
        expiry: 0,
      };
    }
    sim.skipped = 0;
    sim.nonPerfect = [];
    sim.lastBad = null;
    sim.total = host.getTotalJudgements ? host.getTotalJudgements() : 0;
    sim.runStarted = true;
    sim.lastFrameNow = 0;
    sim.rate = 1;
    sim.processedSeq = 0;
    touchSurface = document.getElementById('rhythm-touch-surface');
    updateGeometry(host);
    // A new live starts collapsed so the panel never blocks the highway.
    if (panelOpen) setPanelOpen(false);
    syncSettingsUi();
  }

  function firePointer(type, pointerId, x, y, down) {
    if (!touchSurface) return;
    const ev = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId,
      pointerType: 'touch',
      isPrimary: false,
      button: 0,
      buttons: down ? 1 : 0,
      clientX: x,
      clientY: y,
      pressure: down ? 0.5 : 0,
      width: 1,
      height: 1,
    });
    touchSurface.dispatchEvent(ev);
  }

  function down(i, n, s) {
    const C = n.lane + (n.w || 1) / 2 - 0.5;
    s.started = true;
    s.lastCenter = C;
    traceRec('down', i, s.kind, +n.at.toFixed(2), Math.round(sim.currentElapsed * 100) / 100, +C.toFixed(3));
    s.px = sim.originX + C * sim.laneW;
    s.py = sim.baseY;
    firePointer('pointerdown', pointerIdFor(i), s.px, s.py, true);
  }
  function move(i, s, dx, dy) {
    s.px += dx;
    s.py += dy;
    s.lastCenter += dx / sim.laneW;
    firePointer('pointermove', pointerIdFor(i), s.px, s.py, true);
  }
  function up(i, s) {
    firePointer('pointerup', pointerIdFor(i), s.px, s.py, false);
    s.released = true;
  }

  function releaseAllPointers() {
    if (!sim.states || !sim.notes) return;
    for (let i = 0; i < sim.states.length; i += 1) {
      const s = sim.states[i];
      if (s && s.started && !s.passive && !s.released) {
        up(i, s);
        s.done = true;
      }
    }
  }

  function tailInRange(n, c) {
    const sp = samplePathAt(n.points, n.endAt);
    return c >= sp.lane - 1.5 - 1e-9 && c <= sp.lane + (sp.w || 1) - 1 + 1.5 + 1e-9;
  }

  function step(host, elapsed) {
    const notes = sim.notes;
    const states = sim.states;
    if (!notes || !states) return;
    sim.currentElapsed = elapsed;
    if (!touchSurface) touchSurface = document.getElementById('rhythm-touch-surface');
    if (!touchSurface || sim.laneW <= 0) return;
    const bias = settings.bias;
    const laneW = sim.laneW;
    const hMag = H_MAG;
    // 方向向量：左右滑动按轨宽缩放，保证不同屏幕宽度下行为一致；上滑满足全部方向判定。
    const fvec = (dir) => {
      if (dir === 'left') return [-laneW * hMag, 0];
      if (dir === 'right') return [laneW * hMag, 0];
      if (dir === 'down') return [0, FLICK_MAG];
      return [0, -FLICK_MAG];
    };

    for (let i = 0; i < notes.length; i += 1) {
      const n = notes[i];
      const s = states[i];
      if (!s || s.done) continue;

      if (!s.started) {
        const tHit = n.at + bias;
        if (elapsed < tHit - LEAD_MS) break; // charts are sorted by `at`; nothing later can be due yet
        if (elapsed > tHit + LATE_SKIP_MS) {
          // We joined mid-live, resumed from a pause, or the main thread stalled: don't spam late presses.
          s.started = true;
          s.passive = true;
          s.done = true;
          sim.skipped += 1;
          continue;
        }

        if (s.kind === 'traceFlick') {
          // 复用已经按下的手指：仅靠 move 样本就能完成 friction flick，且不会产生新的 began 去“偷走”后面的按键。
          const r0 = n.lane - 1.5;
          const r1 = n.lane + (n.w || 1) - 1 + 1.5;
          const vv = fvec(n.flick);
          const shift = vv[0] / laneW;
          let reusable = -1;
          for (let j = 0; j < notes.length; j += 1) {
            if (j === i) continue;
            const o = states[j];
            if (!o || !o.started || o.released || o.passive) continue;
            if (shift !== 0 && o.kind === 'hold') continue; // 不把长按中的手指横向拖走
            const nc = o.lastCenter + shift;
            if (nc >= r0 + EDGE_MARGIN && nc <= r1 - EDGE_MARGIN) { reusable = j; break; }
          }
          dbg('traceFlick idx=' + i + ' at=' + n.at.toFixed(2) + ' elapsed=' + elapsed.toFixed(2) + (reusable >= 0 ? ' reuse j=' + reusable + ' ownerAt=' + notes[reusable].at.toFixed(2) + ' kind=' + states[reusable].kind + ' center=' + states[reusable].lastCenter.toFixed(3) : ' fallback own press'));
          if (reusable >= 0) {
            const o = states[reusable];
            move(reusable, o, vv[0], vv[1]);
            o.expiry = Math.max(o.expiry || 0, elapsed + REUSE_KEEP_MS);
            s.started = true;
            s.passive = true;
            s.done = true;
            continue;
          }
        }

        if (s.kind === 'trace') {
          // 已有手指压在摩擦条范围内时，它的 stationary 样本就足以完成接触判定。
          const r0 = n.lane - 1.25;
          const r1 = n.lane + (n.w || 1) - 1 + 1.25;
          let covered = false;
          for (let j = 0; j < notes.length; j += 1) {
            if (j === i) continue;
            const o = states[j];
            if (!o || !o.started || o.released || o.passive) continue;
            if (o.lastCenter >= r0 + EDGE_MARGIN && o.lastCenter <= r1 - EDGE_MARGIN) { covered = true; break; }
          }
          if (covered) {
            s.started = true;
            s.passive = true;
            s.done = true;
            continue;
          }
        }

        // Normal press: tap / flick / hold / trace / traceFlick
        down(i, n, s);
        if (s.kind === 'flick' || s.kind === 'traceFlick') dbg('own flick press idx=' + i + ' at=' + n.at.toFixed(2) + ' elapsed=' + elapsed.toFixed(2) + ' kind=' + s.kind);
        if (s.kind === 'flick' || s.kind === 'traceFlick') {
          const v = fvec(n.flick);
          move(i, s, v[0], v[1]);
        }
        continue;
      }

      if (s.passive) continue;
      if (s.released) { s.done = true; continue; }

      if (s.kind === 'hold') {
        const E = n.endAt + bias;
        const tk = tailKindOf(n, sim.releaseTails);
        const flickTail = tk === 'flick' || tk === 'traceFlick';
        // 只有引擎已经处理过的手指位置（laneProcessed）才算数：timer 在新一帧处理前派发的多个 move 会被引擎合并成一个样本，
        // 若把“滑入尾范围”和“甩尾”合并，prevLane 仍在范围外，尾巴会 MISS/FLICK_MISS。
        if (flickTail && !s.tailSwiped && elapsed >= E - LEAD_MS && tailInRange(n, s.laneProcessed)) {
          const v = fvec(n.tailFlick);
          dbg('tailSwipe idx=' + i + ' startAt=' + n.at.toFixed(1) + ' endAt=' + n.endAt.toFixed(1) + ' elapsed=' + elapsed.toFixed(2) + ' dir=' + n.tailFlick + ' px=' + v[0].toFixed(1) + ' center=' + s.lastCenter.toFixed(3) + ' processed=' + s.laneProcessed.toFixed(3));
          move(i, s, v[0], v[1]);
          s.tailSwiped = true;
          s.tailSwipeSeq = sim.processedSeq;
          // 甩尾后不再回中：横向位移只有 0.78 轨宽，仍在这个 Long 的覆盖范围内（范围半宽 = w/2 + 1 轨）。
          // 若回中，move 的反向 dx 会被引擎当成第二次甩尾（方向相反），在 timer 驱动的密集帧里会把正确方向覆盖掉。
        } else if (!s.tailSwiped) {
          const sp = samplePathAt(n.points, Math.min(Math.max(elapsed, n.at), n.endAt));
          const target = sp.lane + sp.w / 2 - 0.5;
          if (Math.abs(target - s.lastCenter) > FOLLOW_EPS) move(i, s, (target - s.lastCenter) * laneW, 0);
        }
        if (elapsed >= E + HOLD_RELEASE_PAD_MS) {
          up(i, s);
          s.done = true;
        }
      } else {
        const exp = s.expiry || (n.at + bias + TAP_HOLD_MS);
        if (elapsed >= exp) {
          up(i, s);
          s.done = true;
        }
      }
    }
  }

  // ---------------- host hooks ----------------
  // rAF 在部分设备/模拟器上会被渲染管线拖延 100~200ms（而 JS 定时器照常触发）。
  // 所以调度器不只挂在 drawRhythm 的 rAF 上：额外的 4ms 定时器用“上一帧 elapsed + 真实经过时间 × rate”外推当前音乐时钟，
  // 在正确时刻派发 PointerEvent。事件自带的 timeStamp 会在下一帧被 liveClock.resolveInputMusicMs 换回对应的音乐时间，
  // 所以即使引擎晚一帧才处理这批事件，判定时刻仍是准确的。
  function driverTick() {
    const host = HOST();
    if (!host || !settings.qa || !settings.enabled) { stopDriver(); return; }
    if (!host.isLive() || host.isPaused() || host.isAutoLive()) return;
    if (!sim.states || host.getRunId() !== sim.runId) return;
    const pnow = performance.now();
    let est;
    if (typeof host.syncClock === 'function') {
      // 让宿主用同一套 heardContextTime()/LiveClock 推进到“现在”，拿到与引擎完全同源的 elapsed。
      // 这样即使 rAF 被绘制拖延，LiveClock 也不会停在上一帧（escape 掉 100ms dt 上限和 9 样本漂移窗口的滞后）。
      est = host.syncClock(pnow);
    } else {
      const dt = Math.max(0, Math.min(400, pnow - sim.lastFrameNow));
      est = sim.lastElapsed + dt * sim.rate;
    }
    step(host, est);
    refreshUi(false);
  }
  function startDriver() {
    if (driverTimer) return;
    const host = HOST();
    if (host) host._clockTimerDriven = true;
    driverTimer = window.setInterval(driverTick, 4);
  }
  function stopDriver() {
    if (!driverTimer) return;
    window.clearInterval(driverTimer);
    driverTimer = 0;
    const host = HOST();
    if (host) host._clockTimerDriven = false;
  }

  function onHostFrame(now, elapsed) {
    const host = HOST();
    if (!host) return;
    sim.elapsed = elapsed;
    if (!host.isLive()) { stopDriver(); return; }
    const runId = host.getRunId();
    if (runId !== sim.runId) initRun(host, runId);
    if (!settings.qa || !settings.enabled) { stopDriver(); return; }
    if (host.isAutoLive()) return; // 内置 AUTO LIVE 接管时无法走真实输入链路
    // 用连续两帧的 elapsed/now 斜率估计音乐时钟相对 rAF 时间的速率（正常约 1.0，LiveClock 的 PLL 会有 ±1% 的微调）
    if (sim.lastFrameNow > 0 && now > sim.lastFrameNow + 0.5) {
      const r = (elapsed - sim.lastElapsed) / (now - sim.lastFrameNow);
      if (r > 0.95 && r < 1.05) sim.rate += (r - sim.rate) * 0.12;
    }
    sim.lastFrameNow = now;
    sim.lastElapsed = elapsed;
    step(host, elapsed);
    startDriver();
    refreshUi(false);
  }

  function onHostFramePost() {
    // Called right after judgeSession.frame() consumed this frame's pending touch events:
    // the engine's per-touch lane now equals our lastCenter.
    if (!sim.states) return;
    for (let i = 0; i < sim.states.length; i += 1) {
      const s = sim.states[i];
      if (s && s.started && !s.passive && !s.released) s.laneProcessed = s.lastCenter;
    }
    sim.processedSeq += 1;
  }

  function onHostLifecycle(kind) {
    if (kind === 'pause' || kind === 'stop') { stopDriver(); releaseAllPointers(); }
    refreshUi(true);
  }

  function markPayload(p) {
    return {
      noteAt: p.noteAt,
      part: p.part,
      label: p.label,
      desc: p.desc,
      offsetMs: p.offsetMs,
      lane: p.lane,
      w: p.w,
    };
  }

  function onHostJudgement(payload) {
    if (!payload) return;
    if (payload.label === 'PERFECT') return;
    dbg('non-perfect judgement', JSON.stringify(payload));
    const rec = markPayload(payload);
    rec.at = sim.elapsed;
    traceRec('judge', payload.label, payload.part, +payload.noteAt.toFixed(2), Math.round(payload.offsetMs * 100) / 100);
    sim.lastBad = rec;
    if (sim.nonPerfect.length < 200) sim.nonPerfect.push(rec);
    if (settings.qa) refreshUi(false);
  }

  // ---------------- HUD ----------------
  const PART_LABEL = { tap: '点击', flick: '滑动', trace: '摩擦', traceFlick: '摩擦滑动', head: '长按头', tail: '长按尾', tick: '长按中段' };

  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  function refreshUi(force) {
    if (!root) return;
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (!force && now - lastUiAt < 110) return;
    lastUiAt = now;
    const host = HOST();
    let live = false, paused = false, auto = false, counts = null, total = 0, judged = 0;
    if (host) {
      live = Boolean(host.isLive());
      paused = Boolean(host.isPaused && host.isPaused());
      auto = Boolean(host.isAutoLive && host.isAutoLive());
      counts = host.getJudgements ? host.getJudgements() : null;
      if (counts) judged = (counts.PERFECT || 0) + (counts.GREAT || 0) + (counts.GOOD || 0) + (counts.BAD || 0) + (counts.MISS || 0);
      // The host starts with a placeholder totalJudgements = 1 before the first chart is loaded.
      total = (sim.runStarted || judged > 0) && host.getTotalJudgements ? host.getTotalJudgements() : 0;
    }
    const on = Boolean(settings.enabled && settings.qa);
    const runningNow = Boolean(on && live && !auto && !paused);
    root.classList.toggle('is-running', runningNow);
    root.classList.toggle('is-warn', Boolean(on && live && auto));

    let status;
    if (live) {
      if (auto) status = 'AUTO LIVE 接管中 · 模拟未生效';
      else if (paused) status = '已暂停 · 自动输入中断';
      else if (!settings.enabled) status = '自动输入关闭 · 打开右侧开关';
      else status = '自动输入中  ' + fmtMs(sim.elapsed) + ' / ' + fmtMs(sim.song ? sim.song.lastMoment : 0) + (sim.skipped ? '  ·  跳过 ' + sim.skipped : '');
    } else if (total > 0 && judged > 0 && counts) {
      const bad = total - (counts.PERFECT || 0);
      if (bad <= 0 && judged >= total) status = '上局结算 · ALL PERFECT ✓';
      else status = '上局结算 · 非 PERFECT ' + Math.max(0, bad) + ' 个';
    } else {
      status = settings.enabled ? '待机 · 进入 LIVE 后自动输入' : '待机 · 自动输入已关闭';
    }
    setText(elStatus, status);
    setText(elJudges ? elJudges.querySelector('[data-k="PERFECT"] b') : null, String(counts ? counts.PERFECT || 0 : 0));
    setText(elJudges ? elJudges.querySelector('[data-k="GREAT"] b') : null, String(counts ? counts.GREAT || 0 : 0));
    setText(elJudges ? elJudges.querySelector('[data-k="GOOD"] b') : null, String(counts ? counts.GOOD || 0 : 0));
    setText(elJudges ? elJudges.querySelector('[data-k="BAD"] b') : null, String(counts ? counts.BAD || 0 : 0));
    setText(elJudges ? elJudges.querySelector('[data-k="MISS"] b') : null, String(counts ? counts.MISS || 0 : 0));
    const denom = Math.max(total, judged, 0);
    if (elProgressFill) {
      const w = denom > 0 ? Math.max(0, Math.min(100, (judged / denom) * 100)) : 0;
      const ws = w.toFixed(1) + '%';
      if (elProgressFill.style.width !== ws) elProgressFill.style.width = ws;
    }
    setText(elProgressText, judged + ' / ' + denom);

    if (sim.lastBad && live) {
      const b = sim.lastBad;
      const desc = b.desc && b.desc !== 'NONE' ? ' · ' + b.desc : '';
      const label = '最近 ' + b.label + desc + ' · ' + (PART_LABEL[b.part] || b.part || '') + ' ' + fmtMs(b.noteAt) + (Number.isFinite(b.offsetMs) ? ' · ' + (b.offsetMs > 0 ? '+' : '') + Math.round(b.offsetMs) + 'ms' : '');
      setText(elLast, label);
      if (elLast.hidden) elLast.hidden = false;
    } else if (elLast && !elLast.hidden) {
      elLast.hidden = true;
    }
  }

  // ---------------- public API ----------------
  window.FinaleJudgeSim = {
    version: '1.0.0',
    onHostFrame,
    onHostFramePost,
    onHostLifecycle,
    onHostJudgement,
    show() { setQa(true); },
    hide() { setQa(false); },
    setEnabled,
    isEnabled() { return Boolean(settings.enabled); },
    isVisible() { return Boolean(settings.qa); },
    togglePanel() { setPanelOpen(!panelOpen); },
    getReport() {
      const host = HOST();
      return {
        qa: settings.qa,
        enabled: settings.enabled,
        bias: settings.bias,
        runId: sim.runId,
        elapsed: sim.elapsed,
        skipped: sim.skipped,
        total: host && host.getTotalJudgements ? host.getTotalJudgements() : 0,
        judgements: host && host.getJudgements ? host.getJudgements() : null,
        song: sim.song,
        nonPerfect: sim.nonPerfect.slice(),
      };
    },
  };

  function boot() {
    createDom();
    refreshUi(true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
