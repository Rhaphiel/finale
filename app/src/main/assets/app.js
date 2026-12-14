(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  // Block long-press text selection, copy, context menu & drag everywhere except editable inputs
  const isEditableEl = (el) => Boolean(el && el.closest?.('input, textarea, [contenteditable="true"]'));
  for (const evtName of ['contextmenu', 'selectstart', 'copy', 'cut', 'dragstart']) {
    document.addEventListener(evtName, (e) => {
      if (!isEditableEl(e.target)) e.preventDefault();
    });
  }
  const screens = [...document.querySelectorAll('[data-screen]')];
  const storageKey = 'rank-finale:story:v4';
  const legacyStoryKey = 'rank-finale:story:v3';
  const playerNameKey = 'rank-finale:player-name:v1';
  const registeredKey = 'rank-finale:registered:v1';
  const audioPrefKey = 'rank-finale:audio:v1';
  const liveSettingsKey = 'rank-finale:live-settings:v2';
  const songRecordsKey = 'rank-finale:song-records:v3';
  const bossStateKey = 'rank-finale:boss:v1';
  const unlockStateKey = 'rank-finale:unlocks:v1';
  let screen = 'title';

  // ====== PJSK OFFICIAL AUDIO ENGINE ======
  const audioState = {
    enabled: (() => {
      try { return localStorage.getItem(audioPrefKey) !== 'off'; } catch { return true; }
    })(),
    unlocked: false,
    currentBgmKey: null,
    bgmEl: null,
  };

  const bgmTracks = {
    title: 'pjsk/audio/bgm_title.mp3',
    register: 'pjsk/audio/bgm_story.mp3',
    home: 'pjsk/audio/bgm_title.mp3',
    storyselect: 'pjsk/audio/bgm_story.mp3',
    story: 'pjsk/audio/bgm_story.mp3',
    arcade: 'pjsk/audio/bgm_rank_top.mp3',
    songselect: 'pjsk/audio/bgm_rank_top.mp3',
    quiz: 'pjsk/audio/bgm_rank_top.mp3',
  };

  const seSources = {
    decide: 'pjsk/audio/se_decide.mp3',
    cancel: 'pjsk/audio/se_cancel.mp3',
    choice: 'pjsk/audio/se_choice.mp3',
    title: 'pjsk/audio/se_title_enter.mp3',
    dialog: 'pjsk/audio/se_dialog_open.mp3',
    happy: 'pjsk/audio/se_happy.mp3',
    sad: 'pjsk/audio/se_sad.mp3',
    rankup: 'pjsk/audio/se_rankup.mp3',
    tap: 'pjsk/audio/se_tap.mp3',
    countdown: 'pjsk/audio/se_countdown.mp3',
    livePerfect: 'pjsk/audio/se_live_perfect.mp3',
    liveCritical: 'pjsk/audio/se_live_critical.mp3',
    liveGreat: 'pjsk/audio/se_live_great.mp3',
    liveGood: 'pjsk/audio/se_live_good.mp3',
  };

  function syncAudioButtons() {
    for (const btn of document.querySelectorAll('[data-audio-toggle]')) {
      btn.setAttribute('aria-pressed', String(audioState.enabled));
      const lbl = btn.querySelector('[data-audio-label]');
      if (lbl) lbl.textContent = audioState.enabled ? '音效开' : '静音';
    }
  }

  // Zero-latency Web Audio API SE engine (handles iOS 'interrupted' state after backgrounding!)
  let seCtx = null;
  const seBuffers = new Map();
  const seLoading = new Set(); // in-flight keys: stops every tap from re-fetching SE that are still decoding
  let sePreloadStarted = false;
  let seDecodeGeneration = 0;

  function loadAllSeBuffers(ctx, gen) {
    for (const [k, url] of Object.entries(seSources)) {
      if (seBuffers.has(k) || seLoading.has(k)) continue;
      seLoading.add(k);
      fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((buf) => (buf && ctx && gen === seDecodeGeneration ? ctx.decodeAudioData(buf) : null))
        .then((decoded) => {
          if (decoded && gen === seDecodeGeneration) seBuffers.set(k, decoded);
        })
        .catch(() => {})
        .finally(() => {
          if (gen === seDecodeGeneration) seLoading.delete(k);
        });
    }
  }

  function kickSilentAudioBuffer(ctx) {
    if (!ctx) return;
    try {
      const b = ctx.createBuffer(1, 1, 22050);
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(ctx.destination);
      s.start(0);
    } catch {}
  }

  function ensureSeContext(forceRecreate = false) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (forceRecreate || (seCtx && seCtx.state === 'closed')) {
      try { seCtx?.close?.(); } catch {}
      seCtx = null;
      seBuffers.clear();
      seLoading.clear();
      songBuffers.clear();
      songLoadingPromises.clear();
      sePreloadStarted = false;
      seDecodeGeneration += 1;
    }
    if (!seCtx) {
      try {
        seCtx = new Ctx();
        const myCtx = seCtx;
        myCtx.onstatechange = () => {
          if (myCtx !== seCtx || myCtx.state === 'running') return;
          // iOS 'interrupted' (Control Center, Siri, call, alarm) freezes currentTime while the chart keeps
          // scrolling; pause the live instead of letting the PLL drag the chart out of sync.
          if (screen === 'rhythm' && running && !paused && songClockActive) openPause();
          if (!document.hidden && audioState.unlocked) {
            void myCtx.resume().catch(() => {});
          }
        };
      } catch {
        return null;
      }
    }
    if (seCtx.state !== 'running') {
      void seCtx.resume().catch(() => {});
    }
    if (!sePreloadStarted || seBuffers.size < Object.keys(seSources).length) {
      sePreloadStarted = true;
      loadAllSeBuffers(seCtx, seDecodeGeneration);
    }
    return seCtx;
  }

  function resumeAllAudio() {
    const ctx = ensureSeContext();
    if (ctx) {
      if (ctx.state !== 'running') {
        void ctx.resume().then(() => {
          kickSilentAudioBuffer(ctx);
        }).catch(() => {
          // If iOS permanently wedged the AudioContext after backgrounding, rebuild cleanly
          const rebuilt = ensureSeContext(true);
          if (rebuilt) {
            void rebuilt.resume().catch(() => {});
            kickSilentAudioBuffer(rebuilt);
          }
        });
      } else {
        kickSilentAudioBuffer(ctx);
      }
    }
    if (audioState.enabled && audioState.unlocked && !document.hidden && !cutsceneActive) {
      syncBgmForScreen(screen);
    }
  }
  window.finaleResumeAudio = resumeAllAudio;

  function playSe(key, volume = 0.65) {
    if (!audioState.enabled || !seSources[key]) return;
    const ctx = ensureSeContext();
    const buf = seBuffers.get(key);
    if (ctx && buf) {
      try {
        if (ctx.state !== 'running') void ctx.resume().catch(() => {});
        const src = ctx.createBufferSource();
        const gain = ctx.createGain();
        src.buffer = buf;
        gain.gain.value = volume;
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(0);
        return;
      } catch { /* fallback below */ }
    }
    // Never spin up HTMLAudio for in-live hit SE (AAudio stream leaks / audio focus ducking on Android);
    // a hit sound that is still decoding is simply skipped.
    if (key.startsWith('live')) return;
    try {
      const a = new Audio(seSources[key]);
      a.volume = volume;
      void a.play().catch(() => {});
    } catch { /* Ignore audio errors. */ }
  }

  // Persistent single BGM <audio> element (preserves iOS WebKit user-gesture autoplay grant across screen switches!)
  const sharedBgmEl = new Audio();
  sharedBgmEl.preload = 'auto';
  sharedBgmEl.setAttribute('playsinline', '');
  let sharedBgmPreviewStart = 0;
  sharedBgmEl.addEventListener('loadedmetadata', () => {
    if (sharedBgmPreviewStart > 0) {
      try {
        if (sharedBgmEl.duration && sharedBgmPreviewStart < sharedBgmEl.duration - 4) {
          sharedBgmEl.currentTime = sharedBgmPreviewStart;
        }
      } catch {}
    }
  });
  sharedBgmEl.addEventListener('timeupdate', () => {
    if (sharedBgmPreviewStart > 0 && sharedBgmEl.currentTime >= sharedBgmPreviewStart + 28) {
      try { sharedBgmEl.currentTime = sharedBgmPreviewStart; } catch {}
    }
  });
  audioState.bgmEl = sharedBgmEl;

  function syncBgmForScreen(targetScreen) {
    let src = bgmTracks[targetScreen] || null;
    let previewStartSec = 0;
    if (targetScreen === 'songselect' && typeof songData !== 'undefined' && songData?.audioUrl) {
      src = songData.audioUrl;
      previewStartSec = (songData.previewMs || 0) / 1000;
    }
    if (!audioState.enabled || !src) {
      sharedBgmEl.pause();
      if (!src) audioState.currentBgmKey = null;
      return;
    }
    const bgmKey = `${src}#${previewStartSec}`;
    if (audioState.currentBgmKey === bgmKey) {
      if (audioState.unlocked && sharedBgmEl.paused) {
        void sharedBgmEl.play().catch(() => {});
      }
      return;
    }
    sharedBgmEl.pause();
    sharedBgmPreviewStart = previewStartSec;
    sharedBgmEl.loop = previewStartSec <= 0;
    sharedBgmEl.volume = previewStartSec > 0 ? 0.48 : 0.36;
    sharedBgmEl.src = src;
    sharedBgmEl.load();
    audioState.currentBgmKey = bgmKey;
    if (audioState.unlocked) {
      void sharedBgmEl.play().catch(() => {});
    }
  }

  function unlockAudio() {
    const ctx = ensureSeContext();
    if (ctx && ctx.state !== 'running') {
      void ctx.resume().then(() => kickSilentAudioBuffer(ctx)).catch(() => {});
    } else if (!audioState.unlocked && ctx) {
      kickSilentAudioBuffer(ctx);
    }
    if (cutsceneActive) {
      // A tap on the cutscene (skip) must not restart the song-select preview underneath it.
      audioState.unlocked = true;
      return;
    }
    if (!audioState.unlocked) {
      audioState.unlocked = true;
      syncBgmForScreen(screen);
    } else if (audioState.enabled && sharedBgmEl.paused && audioState.currentBgmKey) {
      void sharedBgmEl.play().catch(() => {});
    }
  }

  document.addEventListener('pointerdown', unlockAudio, { passive: true });
  document.addEventListener('touchstart', unlockAudio, { passive: true });
  document.addEventListener('keydown', unlockAudio, { passive: true });

  for (const btn of document.querySelectorAll('[data-audio-toggle]')) {
    btn.addEventListener('click', () => {
      audioState.unlocked = true;
      audioState.enabled = !audioState.enabled;
      try { localStorage.setItem(audioPrefKey, audioState.enabled ? 'on' : 'off'); } catch {}
      syncAudioButtons();
      if (audioState.enabled) {
        playSe('decide');
        syncBgmForScreen(screen);
      } else if (audioState.bgmEl) {
        audioState.bgmEl.pause();
      }
    });
  }

  document.addEventListener('click', (event) => {
    const target = event.target.closest?.('[data-se]');
    if (!target || target.disabled) return;
    playSe(target.dataset.se);
  });

  syncAudioButtons();

  function buttonText(button, text) {
    const label = button.querySelector('[data-action-label]');
    if (label) {
      label.textContent = text;
      return;
    }
    const existingText = [...button.childNodes].find((node) => node.nodeType === 3 && node.textContent.trim());
    if (existingText) existingText.textContent = button.childElementCount ? `${text} ` : text;
    else button.prepend(document.createTextNode(text));
  }

  // ====== PLAYER NAME (<Player>), REGISTRATION & EPISODE 1 BRANCHING STORY ENGINE (剧情.txt) ======
  const DEFAULT_PLAYER_NAME = '「排位群」的群友';
  const MAX_PLAYER_NAME_LEN = 10;

  let playerRegistered = (() => {
    try { return localStorage.getItem(registeredKey) === '1'; } catch { return false; }
  })();

  let playerName = (() => {
    try {
      const saved = (localStorage.getItem(playerNameKey) || '').trim();
      return saved ? Array.from(saved).slice(0, MAX_PLAYER_NAME_LEN).join('') : DEFAULT_PLAYER_NAME;
    } catch {
      return DEFAULT_PLAYER_NAME;
    }
  })();

  function getPlayerName() {
    return playerName || DEFAULT_PLAYER_NAME;
  }

  function formatStoryText(text) {
    return String(text || '').replace(/<Player>/g, () => getPlayerName());
  }

  const EP1_META = {
    id: 1,
    num: '第1话',
    title: '真白なセカイ',
    location: '真白なセカイ',
    scene: 'purewhite',
  };

  const EP1_NODES = {
    p1: { speaker: '<Player>', text: '......', figure: 'none', next: 'p2' },
    p2: { speaker: '<Player>', text: '这里是...？', figure: 'none', next: 'p3' },
    p3: { speaker: '<Player>', text: '一片纯白的空间', figure: 'none', next: 'p4' },
    p4: { speaker: '<Player>', text: '不过，什么也没有...?', figure: 'none', next: 'p5' },
    p5: { speaker: '<Player>', text: '有一种熟悉的感觉，就像——', figure: 'none', next: 'p6' },
    p6: { speaker: '<Player>', text: '等一下，前面出现了一个人影？', figure: 'dim', next: 'p7' },
    p7: { speaker: '？？？', text: '......?', figure: 'glow', next: 'p8' },
    p8: {
      speaker: '？？？',
      text: '你...为什么会出现在这里...?',
      figure: 'glow',
      choices: [
        { label: '你是谁？', next: 'b1_1', branchId: '1-1' },
        { label: '这里是什么地方？', next: 'b2_1', branchId: '1-2' },
        { label: '我是谁？', next: 'b3_1', branchId: '1-3' },
      ],
    },
    // 分支 1-1：你是谁？
    b1_1: { speaker: '？？？', text: '我是谁并不重要，重要的是，你本不应该来这里的。', figure: 'glow', next: 'b1_2' },
    b1_2: { speaker: '？？？', text: '这里不是你应该待的地方，我这就送你出去，不然的话，你的存在就无法被观测到了。', figure: 'glow', next: 'b1_3' },
    b1_3: { speaker: '？？？', text: '这样吧，讲人话就是：', figure: 'glow', next: 'b1_4' },
    b1_4: { speaker: '？？？', text: '长时间待在这里的话，你的存在会被抹消的。', figure: 'glow', next: 'b1_5' },
    b1_5: { speaker: '？？？', text: '跟我来。', figure: 'glow', next: 'a_1' },

    // 分支 1-2：这里是什么地方？
    b2_1: { speaker: '？？？', text: '这里？你在说什么呢，这里还是“排位群”啊。', figure: 'glow', next: 'b2_2' },
    b2_2: { speaker: '？？？', text: '不信？其实我一开始也不信，排位群里居然还有这样的地方。', figure: 'glow', next: 'b2_3' },
    b2_3: { speaker: '？？？', text: '不过，比起这个，我得先把你送出去。', figure: 'glow', next: 'b2_4' },
    b2_4: { speaker: '？？？', text: '长时间待在这个地方的话，你的存在会被抹消的。', figure: 'glow', next: 'b2_5' },
    b2_5: { speaker: '？？？', text: '跟我来，这边有一条出去的路。', figure: 'glow', next: 'a_1' },

    // 分支 1-3：我是谁？
    b3_1: { speaker: '？？？', text: '.....？你在说什么呢？你是谁也记不起来了吗？', figure: 'glow', next: 'b3_2' },
    b3_2: { speaker: '？？？', text: '啊！我看到你在坏笑了，你这人啊......都要消失了还在开玩笑？', figure: 'glow', next: 'b3_3' },
    b3_3: { speaker: '？？？', text: '果然啥都不知道啊，真亏你有这心态。', figure: 'glow', next: 'b3_4' },
    b3_4: { speaker: '？？？', text: '我直说了吧，长时间待在这个地方的话，你的存在会被抹消的。', figure: 'glow', next: 'b3_5' },
    b3_5: { speaker: '？？？', text: '跟我来，这边有一条出去的路。', figure: 'glow', next: 'a_1' },

    // 1-A 汇合
    a_1: { speaker: '？？？', text: '你是说，刚才想打排位，然后“现在没到举办时间”，紧接着一阵白光环绕着你，你就来到了这里？', figure: 'glow', next: 'a_2' },
    a_2: { speaker: '？？？', text: '......', figure: 'glow', next: 'a_3' },
    a_3: {
      speaker: '？？？',
      text: '开什么玩笑...你真的什么都能做到诶。',
      figure: 'glow',
      choices: [
        { label: '所以，你到底是谁？', nextIfBranch: { '1-1': 'a1_1' }, next: 'obs_1' },
      ],
    },
    // if 1-1 专属反应
    a1_1: { speaker: '？？？', text: '哇...你是真的很好奇我是谁...？没那么重要吧？', figure: 'glow', next: 'a1_2' },
    a1_2: { speaker: '？？？', text: '好吧我会告诉你的别这样看着我...', figure: 'glow', next: 'obs_1' },

    // 1-B 觀測者
    obs_1: { speaker: '？？？', text: '......', figure: 'glow', next: 'obs_2' },
    obs_2: { speaker: '？？？', text: '暂且叫我觀測者吧。', figure: 'glow', next: 'obs_3' },
    obs_3: { speaker: '觀測者', text: '如你所见，如我所名，这里是排位群的一个小角落，一个不可观测的区域。', figure: 'glow', next: 'obs_4' },
    obs_4: { speaker: '觀測者', text: '而我，就隐居在这里观察你们的一举一动。', figure: 'glow', next: 'obs_5' },
    obs_5: { speaker: '觀測者', text: '为什么不现身？拜托...觀測者怎么可能可以出来？会出现悖论的。', figure: 'glow', next: 'obs_6' },
    obs_6: { speaker: '觀測者', text: '我只需要观望着你们就好。', figure: 'glow', next: 'c_1' },

    // 1-C 报幕与高潮
    c_1: { speaker: '觀測者', text: '到了，这里就可以出去了。', figure: 'glow', telop: '走了好一会儿', next: 'c_2' },
    c_2: { speaker: '觀測者', text: '就那，看到那个白点了吗，碰一下那个就行。出去了之后就别再回来了。', figure: 'glow', next: 'c_3' },
    c_3: { speaker: '', text: '试探性地触碰了一下这个小白点。', figure: 'dim', next: 'c_4' },
    c_4: { speaker: '', text: '和之前不一样，这一次有一种阻力在强烈抵抗着我。', figure: 'dim', next: 'c_5' },
    c_5: { speaker: '', text: '好吃力。', figure: 'dim', next: 'c_6' },
    c_6: { speaker: '', text: '（将手缩了回来）', figure: 'dim', next: 'c_7' },
    c_7: { speaker: '<Player>', text: '那个，觀測者...先生？小姐？', figure: 'dim', next: 'c_8' },
    c_8: { speaker: '觀測者', text: '...怎么了？你不想出去了？', figure: 'glow', next: 'c_9' },
    c_9: { speaker: '<Player>', text: '不是的，我好像...在被什么东西...像是一股能量？一样的东西，强烈地抗拒着我，不让我出去。', figure: 'dim', next: 'c_10' },
    c_10: { speaker: '觀測者', text: '？！', figure: 'glow', next: 'c_11' },
    c_11: { speaker: '觀測者', text: '这，这怎么可能呢？！！', figure: 'glow', next: 'c_12' },
    c_12: { speaker: '觀測者', text: '......', figure: 'glow', next: 'c_13' },
    c_13: { speaker: '觀測者', text: '我需要冷静一下...', figure: 'glow', next: 'c_14' },
    c_14: {
      speaker: '觀測者',
      text: '（深呼吸）',
      figure: 'glow',
      choices: [
        { label: '你...你还好吗？', next: 'c_15' },
      ],
    },
    c_15: { speaker: '觀測者', text: '...我没事，谢谢。', figure: 'glow', next: 'c_16' },
    c_16: { speaker: '觀測者', text: '......？', figure: 'glow', next: 'c_17' },
    c_17: { speaker: '觀測者', text: '我大概有思路了。', figure: 'glow', next: 'c_18' },
    c_18: { speaker: '觀測者', text: '经历过这么多事情后，你应该有所发现。', figure: 'glow', next: 'c_19' },
    c_19: { speaker: '觀測者', text: '——你，是不是有过和别人一起生成歌曲的经验？', figure: 'glow', next: 'c_20' },
    c_20: { speaker: '<Player>', text: '？！', figure: 'dim', next: 'c_21' },
    c_21: { speaker: '觀測者', text: '果然是这样...', figure: 'glow', next: 'c_22' },
    c_22: { speaker: '觀測者', text: '虽然很不甘心，但这似乎是一种很，奇怪的规则。', figure: 'glow', next: 'c_23' },
    c_23: { speaker: '觀測者', text: '就像是，你可以借这个行为，解释一些你完成的根本不可能做到的事情。', figure: 'glow', next: 'c_24' },
    c_24: { speaker: '觀測者', text: '——比如说，你来到这里的这一行为。', figure: 'glow', next: 'c_25' },
    c_25: { speaker: '觀測者', text: '很巧的是，你生成歌曲的行为，虽然，我是知晓的。', figure: 'glow', next: 'c_26' },
    c_26: { speaker: '觀測者', text: '但是，我无法观测到这种行为。', figure: 'glow', next: 'c_27' },
    c_27: { speaker: '觀測者', text: '同时，这种行为虽然提升了你的能力上限，但是，一旦遇到了困难一点的东西，就必须得借助生成歌曲的行为去突破你的能力上限。', figure: 'glow', next: 'c_28' },
    c_28: { speaker: '觀測者', text: '现在大概是这种情况。', figure: 'glow', next: 'c_29' },
    c_29: { speaker: '<Player>', text: '那，现在该怎么办？', figure: 'dim', next: 'c_30' },
    c_30: { speaker: '觀測者', text: '唉...只能靠你自己了。你自己去生成一个属于你的歌曲来突破这个困难吧。', figure: 'glow', next: 'c_31' },
    c_31: { speaker: '觀測者', text: '......', figure: 'glow', next: 'c_32' },
    c_32: { speaker: '觀測者', text: '喂，别这样看着我，我是没办法——', figure: 'glow', next: 'c_33' },
    c_33: { speaker: '<Player>', text: '（揭开觀測者的面纱）', figure: 'koyuki', next: 'c_34' },
    c_34: { speaker: '觀測者', text: '！！！', figure: 'koyuki', next: 'c_35' },
    c_35: { speaker: '<Player>', text: '我就说，你的声音怎么这么熟悉。', figure: 'koyuki', next: 'c_36' },
    c_36: { speaker: '<Player>', text: '果然是你。', figure: 'koyuki', next: 'c_37' },
    c_37: { speaker: '觀測者', text: '......', figure: 'koyuki', next: 'c_38' },
    c_38: { speaker: 'KOYUKI.', text: '那，那又怎么样，就算你知道是我，我也不能和你生成歌曲啊...', figure: 'koyuki', next: 'c_39' },
    c_39: { speaker: '<Player>', text: '（牵住她的手）', figure: 'koyuki', next: 'c_40' },
    c_40: { speaker: '<Player>', text: '我相信你，是你的话一定可以的。', figure: 'koyuki', next: 'c_41' },
    c_41: { speaker: '<Player>', text: '即便你是觀測者，你依然是“排位群”的一员，不是吗？', figure: 'koyuki', next: 'c_42' },
    c_42: { speaker: 'KOYUKI.', text: '......', figure: 'koyuki', next: 'c_43' },
    c_43: { speaker: 'KOYUKI.', text: '啊啊...你说得对。', figure: 'koyuki', next: 'c_44' },
    c_44: { speaker: 'KOYUKI.', text: '即便我变成了觀測者，即便我已经待在这里长达500天...', figure: 'koyuki', next: 'c_45' },
    c_45: {
      speaker: 'KOYUKI.',
      text: '我也想要做到，和你生成歌曲！',
      figure: 'koyuki',
      choices: [
        { label: '那么，试试看吧？', next: 'c_46' },
      ],
    },
    c_46: { speaker: 'KOYUKI.', text: '嗯！', figure: 'koyuki', next: 'c_47' },
    c_47: { speaker: 'KOYUKI.', text: '哪怕不是我们自己的歌曲，我也不会留下遗憾！', figure: 'koyuki', next: 'c_48' },
    c_48: { speaker: '<Player> & KOYUKI.', text: '让我们奏响，属于我们，属于排位群的合奏吧！', figure: 'koyuki', finishToReady: true },
  };

  function restoreStory() {
    const initial = {
      ep1Status: 'unread', // 'unread' | 'skipped' | 'read'
      ep1Branches: [],
      started: false,
      unlockedQuiz: false,
      unlockedLive: false,
    };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved && typeof saved === 'object') {
        const ep1Status = ['unread', 'skipped', 'read'].includes(saved.ep1Status) ? saved.ep1Status : 'unread';
        const ep1Branches = Array.isArray(saved.ep1Branches)
          ? [...new Set(saved.ep1Branches.filter((b) => ['1-1', '1-2', '1-3'].includes(b)))]
          : [];
        const completed = ep1Status === 'read' || ep1Status === 'skipped';
        return {
          ep1Status,
          ep1Branches,
          started: Boolean(saved.started || completed),
          unlockedQuiz: Boolean(saved.unlockedQuiz || completed),
          unlockedLive: Boolean(saved.unlockedLive || completed),
        };
      }
      const legacy = JSON.parse(localStorage.getItem(legacyStoryKey));
      if (legacy && typeof legacy === 'object' && legacy.unlockedLive) {
        return {
          ep1Status: 'unread',
          ep1Branches: [],
          started: Boolean(legacy.started),
          unlockedQuiz: true,
          unlockedLive: true,
        };
      }
    } catch { /* ignore */ }
    return initial;
  }

  const storyState = restoreStory();
  let storySession = {
    nodeId: 'p1',
    trail: [{ nodeId: 'p1', choiceText: null }],
    activeBranch: null,
  };
  let autoTimer = 0;
  let autoplay = false;
  let fastForward = false;
  let typeTimer = 0;
  let typingFull = '';
  let typingActive = false;
  let storyUiHidden = false;
  let telopTimer = 0;
  let storyToastTimer = 0;

  const historyDialog = $('history-dialog');
  const skipDialog = $('story-skip-dialog');
  const completeDialog = $('story-complete-dialog');
  const epInfoDialog = $('ep-info-dialog');
  const titleMenuDialog = $('title-menu-dialog');
  const titleResetDialog = $('title-reset-dialog');
  const storyDrawer = $('story-drawer');
  const storyMenuOpen = $('story-menu-open');
  const autoButton = $('story-auto');
  const fastButton = $('story-fast');
  const hideButton = $('story-hide');
  const modePill = $('story-mode-pill');

  function blurDialogFocus(dlg) {
    if (dlg && document.activeElement && dlg.contains(document.activeElement) && !isEditableEl(document.activeElement)) {
      document.activeElement.blur();
    }
  }
  function openModalEl(dlg) {
    if (!dlg) return;
    dlg.hidden = false;
    if (typeof dlg.showModal === 'function' && !dlg.open) dlg.showModal();
    blurDialogFocus(dlg);
  }
  function closeModalEl(dlg) {
    if (!dlg) return;
    if (typeof dlg.close === 'function') {
      if (dlg.open) dlg.close();
    } else {
      dlg.hidden = true;
    }
  }
  function isModalOpen(dlg) {
    if (!dlg) return false;
    return typeof dlg.close === 'function' ? dlg.open : !dlg.hidden;
  }

  function showStorySelectToast(msg) {
    const el = $('storyselect-toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    window.clearTimeout(storyToastTimer);
    storyToastTimer = window.setTimeout(() => { el.hidden = true; }, 2400);
  }

  function syncPlayerNameUi() {
    const name = getPlayerName();
    if ($('home-player-sub')) $('home-player-sub').textContent = name;
    if ($('story-player-label')) $('story-player-label').textContent = name;
    if ($('title-ver-line')) {
      $('title-ver-line').textContent = playerRegistered
        ? `v5.0.0 (Player: ${name})`
        : 'v5.0.0 (500th Day · Finale)';
    }
  }

  let screenFlashTimer = 0;
  function transitionWithWhiteFlash(nextScreen) {
    const flash = $('live-white-flash');
    if (!flash) {
      show(nextScreen);
      return;
    }
    window.clearTimeout(screenFlashTimer);
    flash.classList.remove('is-fading');
    flash.classList.add('is-on');
    screenFlashTimer = window.setTimeout(() => {
      show(nextScreen);
      flash.classList.remove('is-on');
      flash.classList.add('is-fading');
      screenFlashTimer = window.setTimeout(() => flash.classList.remove('is-fading'), 420);
    }, 170);
  }

  function syncStorySelectUi() {
    syncPlayerNameUi();
    const status = storyState.ep1Status;
    const isDone = status === 'read' || status === 'skipped';
    if ($('ep1-badge-unread')) $('ep1-badge-unread').hidden = isDone;
    if ($('ep1-badge-read')) $('ep1-badge-read').hidden = status !== 'read';
    if ($('ep1-badge-skip')) $('ep1-badge-skip').hidden = status !== 'skipped';

    const progEl = $('storyselect-progress-text');
    if (progEl) {
      if (status === 'read') {
        progEl.textContent = `已阅读 1 / 1 话 · 已探索分支 ${storyState.ep1Branches.length} / 3`;
      } else if (status === 'skipped') {
        progEl.textContent = '已跳过第1话 · 可随时重温三条剧情分支';
      } else {
        progEl.textContent = '阅读完第1话即可解锁「歌曲演奏」与「群友语录」';
      }
    }

    const songBtn = $('story-song-shortcut');
    const songLock = $('story-song-lock');
    if (songBtn) songBtn.classList.toggle('is-locked', !storyState.unlockedLive);
    if (songLock) songLock.style.display = storyState.unlockedLive ? 'none' : '';

    if ($('info-ep1-status')) {
      $('info-ep1-status').textContent = status === 'read' ? '已读' : status === 'skipped' ? '已跳过' : '未读';
    }
    if ($('info-ep1-branches')) {
      $('info-ep1-branches').textContent = `${storyState.ep1Branches.length} / 3`;
    }

    const ep2Unlocked = Boolean(typeof unlockState !== 'undefined' && unlockState.ep2Unlocked);
    const ep2Card = $('ep-card-2');
    if (ep2Card) {
      ep2Card.classList.toggle('is-locked', !ep2Unlocked);
      ep2Card.classList.toggle('is-ep2-unlocked', ep2Unlocked);
      ep2Card.dataset.se = ep2Unlocked ? 'decide' : 'cancel';
    }
    if ($('ep2-subtitle')) {
      $('ep2-subtitle').textContent = ep2Unlocked
        ? '已达成解锁条件（制作中，敬请期待）'
        : '解锁条件：ADIEU 分数 ≥ 970,000';
    }
    if ($('ep2-thumb')) {
      $('ep2-thumb').className = ep2Unlocked ? 'ep-thumb ep-thumb-unlocked' : 'ep-thumb ep-thumb-locked';
    }
    if ($('ep2-lock-icon')) {
      $('ep2-lock-icon').style.display = ep2Unlocked ? 'none' : '';
    }
  }

  function setDrawerOpen(open) {
    if (!storyDrawer) return;
    storyDrawer.hidden = !open;
    if (storyMenuOpen) {
      storyMenuOpen.hidden = open;
      storyMenuOpen.setAttribute('aria-expanded', String(open));
    }
  }

  function closeSkipDialog() { closeModalEl(skipDialog); }
  function skipDialogIsOpen() { return isModalOpen(skipDialog); }
  function openSkipDialog() {
    setAutoplay(false);
    setFastForward(false);
    setDrawerOpen(false);
    openModalEl(skipDialog);
  }

  function finishTypewriter() {
    window.clearInterval(typeTimer);
    typeTimer = 0;
    if (typingActive) {
      typingActive = false;
      $('story-text').textContent = typingFull;
    }
  }

  function startTypewriter(fullText, instant = false) {
    window.clearInterval(typeTimer);
    typingFull = fullText;
    const target = $('story-text');
    if (instant) {
      typingActive = false;
      target.textContent = fullText;
      return;
    }
    let pos = 0;
    typingActive = true;
    target.textContent = '';
    // Code points, not UTF-16 units: an emoji in the player name must not flash as a broken half-glyph.
    const glyphs = Array.from(fullText);
    typeTimer = window.setInterval(() => {
      pos += 1;
      target.textContent = glyphs.slice(0, pos).join('');
      if (pos >= glyphs.length) {
        finishTypewriter();
      }
    }, 26);
  }

  function setStoryUiHidden(hidden) {
    storyUiHidden = hidden;
    const stage = $('story-stage');
    if (stage) stage.dataset.uiHidden = String(hidden);
    if (hideButton) hideButton.setAttribute('aria-pressed', String(hidden));
    const hint = $('story-restore-hint');
    if (hint) hint.hidden = !hidden;
    if (hidden) {
      setAutoplay(false);
      setFastForward(false);
    }
  }

  function syncModePill() {
    if (!modePill) return;
    if (fastForward) {
      modePill.textContent = '快进';
      modePill.hidden = false;
    } else if (autoplay) {
      modePill.textContent = 'AUTO';
      modePill.hidden = false;
    } else {
      modePill.hidden = true;
    }
  }

  function syncHomeDock() {
    if (storyState.ep1Status === 'read' || storyState.ep1Status === 'skipped') {
      storyState.unlockedQuiz = true;
      storyState.unlockedLive = true;
    }
    const quizBtn = $('home-quiz-btn');
    const liveBtn = $('home-live-btn');
    const arcadeMenu = $('home-arcade-menu');
    if (quizBtn) quizBtn.hidden = !storyState.unlockedQuiz;
    if (liveBtn) liveBtn.hidden = !storyState.unlockedLive;
    if (arcadeMenu) arcadeMenu.hidden = !storyState.unlockedLive;
    syncPlayerNameUi();
  }

  function saveStory() {
    syncHomeDock();
    syncStorySelectUi();
    try { localStorage.setItem(storageKey, JSON.stringify(storyState)); } catch { /* Continue without storage. */ }
    if ($('home-resume')) {
      const label = $('home-resume').querySelector('[data-resume-label]') || $('home-resume');
      label.textContent = storyState.ep1Status === 'read' ? '已读 · 回顾' : storyState.started ? '继续阅读' : '开始阅读';
    }
  }

  function triggerStoryTelop(locationText) {
    const telop = $('story-telop');
    if (!telop) return;
    $('story-location').textContent = locationText;
    telop.classList.remove('is-faded');
    window.clearTimeout(telopTimer);
    telopTimer = window.setTimeout(() => telop.classList.add('is-faded'), 2400);
  }

  function startEpisode1() {
    storySession = {
      nodeId: 'p1',
      trail: [{ nodeId: 'p1', choiceText: null }],
      activeBranch: null,
    };
    storyState.started = true;
    saveStory();
    show('story');
    triggerStoryTelop(EP1_META.location);
  }

  function completeEpisode1(viaSkip = false) {
    setAutoplay(false);
    setFastForward(false);
    setDrawerOpen(false);
    if (viaSkip) {
      if (storyState.ep1Status !== 'read') storyState.ep1Status = 'skipped';
    } else {
      storyState.ep1Status = 'read';
      if (storySession.activeBranch && !storyState.ep1Branches.includes(storySession.activeBranch)) {
        storyState.ep1Branches.push(storySession.activeBranch);
      }
    }
    storyState.unlockedQuiz = true;
    storyState.unlockedLive = true;
    saveStory();

    if (viaSkip) {
      show('storyselect');
    } else {
      playSe('rankup', 0.72);
      enterStoryToReadyCountdown();
    }
  }

  function renderStory() {
    const node = EP1_NODES[storySession.nodeId] || EP1_NODES.p1;
    const stage = $('story-stage');
    if (stage) {
      stage.dataset.scene = EP1_META.scene;
      stage.dataset.speaker = !node.speaker
        ? 'narration'
        : node.speaker === '<Player> & KOYUKI.'
          ? 'duo'
          : node.speaker === '<Player>'
            ? 'player'
            : 'observer';
    }
    const fig = $('story-figure');
    if (fig) fig.dataset.state = node.figure || 'none';

    if (node.telop) {
      triggerStoryTelop(node.telop);
    }

    $('story-chapter').textContent = `${EP1_META.num} ${EP1_META.title}`;
    $('story-speaker').textContent = formatStoryText(node.speaker);
    const fullText = formatStoryText(node.text);
    startTypewriter(fullText, fastForward);
    const totalSteps = storySession.activeBranch === '1-1' ? 72 : 70;
    const curStep = Math.min(totalSteps, storySession.trail.length);
    $('story-progress').textContent = `${String(curStep).padStart(2, '0')} / ${String(totalSteps).padStart(2, '0')}`;
    if ($('story-prev')) $('story-prev').disabled = storySession.trail.length <= 1;

    const hasChoices = Array.isArray(node.choices) && node.choices.length > 0;
    const nextButton = $('story-next');
    if (nextButton) {
      buttonText(nextButton, node.finishToReady ? '前往演出准备' : '下一句');
      nextButton.disabled = hasChoices;
      nextButton.hidden = hasChoices;
    }

    const choices = $('story-choices');
    choices.hidden = !hasChoices;
    choices.replaceChildren();
    if (hasChoices) {
      setAutoplay(false);
      setFastForward(false);
      for (const option of node.choices) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'choice-option';
        button.textContent = formatStoryText(option.label);
        button.addEventListener('click', (e) => {
          e.stopPropagation();
          playSe('choice');
          if (option.finish) {
            completeEpisode1(false);
            return;
          }
          if (option.branchId) storySession.activeBranch = option.branchId;
          const resolvedNext = (option.nextIfBranch && storySession.activeBranch && option.nextIfBranch[storySession.activeBranch])
            || option.next;
          storySession.trail.push({ nodeId: resolvedNext, choiceText: option.label });
          storySession.nodeId = resolvedNext;
          renderStory();
        });
        choices.append(button);
      }
    }
  }

  function scheduleStoryStep() {
    window.clearTimeout(autoTimer);
    if (screen !== 'story') return;
    const node = EP1_NODES[storySession.nodeId];
    if (!node || (node.choices && node.choices.length)) {
      setAutoplay(false);
      setFastForward(false);
      return;
    }
    if (fastForward) {
      autoTimer = window.setTimeout(() => {
        if (fastForward && screen === 'story') goNextStoryNode();
      }, 240);
    } else if (autoplay) {
      const duration = Math.min(6800, Math.max(2200, 1200 + formatStoryText(node.text).length * 82));
      autoTimer = window.setTimeout(() => {
        if (autoplay && screen === 'story') goNextStoryNode();
      }, duration);
    }
  }

  function goNextStoryNode() {
    const node = EP1_NODES[storySession.nodeId];
    if (!node) return;
    if (node.finishToReady) {
      completeEpisode1(false);
      return;
    }
    if (!node.next) return;
    storySession.nodeId = node.next;
    storySession.trail.push({ nodeId: node.next, choiceText: null });
    renderStory();
    scheduleStoryStep();
  }

  function advanceStory() {
    if (storyUiHidden) {
      setStoryUiHidden(false);
      return;
    }
    const telop = $('story-telop');
    if (telop && !telop.classList.contains('is-faded')) {
      telop.classList.add('is-faded');
      window.clearTimeout(telopTimer);
    }
    if (typingActive) {
      finishTypewriter();
      return;
    }
    const node = EP1_NODES[storySession.nodeId];
    if (node && !(node.choices && node.choices.length)) {
      if (node.finishToReady || node.next) goNextStoryNode();
    }
  }

  function setAutoplay(enabled) {
    window.clearTimeout(autoTimer);
    autoplay = enabled;
    if (enabled && fastForward) setFastForward(false);
    if (autoButton) {
      autoButton.setAttribute('aria-pressed', String(enabled));
      buttonText(autoButton, 'AUTO');
    }
    syncModePill();
    if (enabled && screen === 'story') scheduleStoryStep();
  }

  function setFastForward(enabled) {
    window.clearTimeout(autoTimer);
    fastForward = enabled;
    if (enabled && autoplay) {
      autoplay = false;
      if (autoButton) autoButton.setAttribute('aria-pressed', 'false');
    }
    if (fastButton) {
      fastButton.setAttribute('aria-pressed', String(enabled));
      buttonText(fastButton, '快进');
    }
    syncModePill();
    if (enabled && screen === 'story') {
      finishTypewriter();
      scheduleStoryStep();
    }
  }

  function closeHistory() { closeModalEl(historyDialog); }
  function historyIsOpen() { return isModalOpen(historyDialog); }

  function openHistory() {
    setAutoplay(false);
    setFastForward(false);
    const list = $('history-list');
    const items = [];
    for (const step of storySession.trail) {
      if (step.choiceText) {
        const liChoice = document.createElement('li');
        liChoice.className = 'history-entry';
        const nm = document.createElement('strong');
        nm.textContent = `${getPlayerName()}（选项）`;
        const ct = document.createElement('p');
        ct.textContent = formatStoryText(step.choiceText);
        liChoice.append(nm, ct);
        items.push(liChoice);
      }
      const node = EP1_NODES[step.nodeId];
      if (!node) continue;
      const li = document.createElement('li');
      li.className = 'history-entry';
      const name = document.createElement('strong');
      name.textContent = node.speaker ? formatStoryText(node.speaker) : '旁白';
      const content = document.createElement('p');
      content.textContent = formatStoryText(node.text);
      li.append(name, content);
      items.push(li);
    }
    list.replaceChildren(...items);
    openModalEl(historyDialog);
    setTimeout(() => { list.scrollTop = list.scrollHeight; }, 20);
  }

  // Story Select Screen Bindings
  $('ep-card-1')?.addEventListener('click', () => startEpisode1());
  $('ep-card-2')?.addEventListener('click', () => {
    if (unlockState.ep2Unlocked) {
      showStorySelectToast('第2话已解锁！剧情正在制作中，敬请期待。');
    } else {
      showStorySelectToast('解锁条件：You & 合図 ADIEU 难度得分 ≥ 970,000');
    }
  });
  $('ep1-info-btn')?.addEventListener('click', () => {
    $('ep-info-title').textContent = '第1话 真白なセカイ';
    $('ep-info-desc').textContent =
      `地点：真白なセカイ\n当前状态：${storyState.ep1Status === 'read' ? '已读' : storyState.ep1Status === 'skipped' ? '已跳过' : '未读'}\n已探索分支：${storyState.ep1Branches.length} / 3 条（「你是谁？」/「这里是什么地方？」/「我是谁？」）`;
    openModalEl(epInfoDialog);
  });
  $('ep2-info-btn')?.addEventListener('click', () => {
    $('ep-info-title').textContent = '第2话 敬请期待';
    $('ep-info-desc').textContent = unlockState.ep2Unlocked
      ? '已达成第2话解锁条件（You & 合図 ADIEU 分数 ≥ 970,000）！\n与 KOYUKI. 合奏之后的后续剧情正在制作中，将在后续版本更新。'
      : '解锁条件：You & 合図 ADIEU VII 难度得分 ≥ 970,000。\n达成条件后即可解锁第2话（后续剧情制作中）。';
    openModalEl(epInfoDialog);
  });
  $('ep-info-close-x')?.addEventListener('click', () => closeModalEl(epInfoDialog));
  $('ep-info-ok')?.addEventListener('click', () => closeModalEl(epInfoDialog));

  $('story-tab-episodes')?.addEventListener('click', () => {
    $('story-tab-episodes').classList.add('is-active');
    $('story-tab-episodes').setAttribute('aria-selected', 'true');
    $('story-tab-info')?.classList.remove('is-active');
    $('story-tab-info')?.setAttribute('aria-selected', 'false');
    if ($('story-panel-episodes')) $('story-panel-episodes').hidden = false;
    if ($('story-panel-info')) $('story-panel-info').hidden = true;
  });
  $('story-tab-info')?.addEventListener('click', () => {
    $('story-tab-info').classList.add('is-active');
    $('story-tab-info').setAttribute('aria-selected', 'true');
    $('story-tab-episodes')?.classList.remove('is-active');
    $('story-tab-episodes')?.setAttribute('aria-selected', 'false');
    if ($('story-panel-episodes')) $('story-panel-episodes').hidden = true;
    if ($('story-panel-info')) $('story-panel-info').hidden = false;
    syncStorySelectUi();
  });

  $('story-song-shortcut')?.addEventListener('click', () => {
    if (!storyState.unlockedLive) {
      playSe('cancel');
      showStorySelectToast('请先阅读第1话以解锁「歌曲演奏」！');
      return;
    }
    show('songselect');
  });

  // ====== TITLE SCREEN & FIRST-LAUNCH REGISTRATION BINDINGS ======
  let titleEntering = false;
  function handleTitleStart() {
    if (titleEntering || isModalOpen(titleMenuDialog) || isModalOpen(titleResetDialog)) return;
    titleEntering = true;
    audioState.unlocked = true;
    ensureSeContext();
    playSe('title', 0.72);
    const dest = playerRegistered ? 'home' : 'register';
    transitionWithWhiteFlash(dest);
    window.setTimeout(() => { titleEntering = false; }, 650);
  }

  $('title-tap-surface')?.addEventListener('click', handleTitleStart);
  $('title-tap-surface')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleTitleStart();
    }
  });
  $('title-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openModalEl(titleMenuDialog);
  });
  $('title-menu-close-x')?.addEventListener('click', () => closeModalEl(titleMenuDialog));
  $('title-menu-close')?.addEventListener('click', () => closeModalEl(titleMenuDialog));
  $('title-reset-btn')?.addEventListener('click', () => {
    closeModalEl(titleMenuDialog);
    openModalEl(titleResetDialog);
  });
  $('reset-cancel-x')?.addEventListener('click', () => closeModalEl(titleResetDialog));
  $('reset-cancel')?.addEventListener('click', () => closeModalEl(titleResetDialog));
  $('reset-confirm')?.addEventListener('click', () => {
    closeModalEl(titleResetDialog);
    try {
      localStorage.removeItem(registeredKey);
      localStorage.removeItem(playerNameKey);
      localStorage.removeItem(storageKey);
      localStorage.removeItem(legacyStoryKey);
      localStorage.removeItem(songRecordsKey);
      localStorage.removeItem(bossStateKey);
      localStorage.removeItem(unlockStateKey);
    } catch {}
    cancelReadyCountdown();
    playerRegistered = false;
    playerName = DEFAULT_PLAYER_NAME;
    storyState.ep1Status = 'unread';
    storyState.ep1Branches = [];
    storyState.started = false;
    storyState.unlockedQuiz = false;
    storyState.unlockedLive = false;
    songRecords = {};
    unlockState.hopeUnlocked = false;
    unlockState.adieuUnlocked = false;
    unlockState.ep2Unlocked = false;
    autoLiveEnabled = false;
    autoLiveRun = false;
    pendingBossUnlock = false;
    abortCutscene();
    selectedDiffBySong.you_and_aizu = 'hard';
    activeSongId = 'you_and_aizu';
    songData = songCatalog.you_and_aizu;
    selectedDiff = 'hard';
    bossState.younithmUnlocked = false;
    bossState.younithmCleared = false;
    bossState.unlockPending = false;
    bossState.failSeen = false;
    saveStory();
    syncPlayerNameUi();
    renderSongSelect();
    show('title');
  });

  function confirmRegistration() {
    const inputEl = $('register-name-input');
    const raw = (inputEl?.value || '').trim();
    const cleaned = Array.from(raw).slice(0, MAX_PLAYER_NAME_LEN).join('');
    playerName = cleaned || DEFAULT_PLAYER_NAME;
    playerRegistered = true;
    try {
      localStorage.setItem(playerNameKey, playerName);
      localStorage.setItem(registeredKey, '1');
    } catch {}
    syncPlayerNameUi();
    transitionWithWhiteFlash('home');
  }

  $('register-confirm-btn')?.addEventListener('click', confirmRegistration);
  $('register-name-input')?.addEventListener('input', (e) => {
    const chars = Array.from(e.target.value);
    if (chars.length > MAX_PLAYER_NAME_LEN) {
      e.target.value = chars.slice(0, MAX_PLAYER_NAME_LEN).join('');
    }
  });
  $('register-name-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      playSe('decide');
      confirmRegistration();
    }
  });

  // Story Complete Modal Bindings
  $('complete-close-x')?.addEventListener('click', () => {
    closeModalEl(completeDialog);
    show('storyselect');
  });
  $('complete-to-list')?.addEventListener('click', () => {
    closeModalEl(completeDialog);
    show('storyselect');
  });
  $('complete-to-arcade')?.addEventListener('click', () => {
    closeModalEl(completeDialog);
    show('songselect');
  });

  // Story Reader Control Bindings
  $('story-prev')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setAutoplay(false);
    setFastForward(false);
    setDrawerOpen(false);
    if (storySession.trail.length > 1) {
      storySession.trail.pop();
      storySession.nodeId = storySession.trail[storySession.trail.length - 1].nodeId;
      renderStory();
    }
  });
  $('story-next')?.addEventListener('click', (e) => {
    e.stopPropagation();
    advanceStory();
  });
  $('story-tap-area')?.addEventListener('click', () => {
    if (storyDrawer && !storyDrawer.hidden) {
      setDrawerOpen(false);
      return;
    }
    if (storyUiHidden) {
      setStoryUiHidden(false);
      return;
    }
    playSe('decide', 0.4);
    advanceStory();
  });
  $('story-dialogue')?.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    if (storyDrawer && !storyDrawer.hidden) {
      setDrawerOpen(false);
      return;
    }
    playSe('decide', 0.4);
    advanceStory();
  });
  storyMenuOpen?.addEventListener('click', () => setDrawerOpen(true));
  $('story-menu-close')?.addEventListener('click', () => setDrawerOpen(false));
  hideButton?.addEventListener('click', () => {
    setDrawerOpen(false);
    setStoryUiHidden(!storyUiHidden);
  });
  $('story-skip')?.addEventListener('click', openSkipDialog);
  $('skip-cancel')?.addEventListener('click', closeSkipDialog);
  $('skip-cancel-x')?.addEventListener('click', closeSkipDialog);
  $('skip-continue')?.addEventListener('click', closeSkipDialog);
  $('skip-to-list')?.addEventListener('click', () => {
    closeSkipDialog();
    completeEpisode1(true);
  });
  $('story-restart')?.addEventListener('click', () => {
    closeHistory();
    setAutoplay(false);
    setFastForward(false);
    startEpisode1();
  });
  autoButton?.addEventListener('click', () => {
    setAutoplay(!autoplay);
    setDrawerOpen(false);
  });
  fastButton?.addEventListener('click', () => {
    setFastForward(!fastForward);
    setDrawerOpen(false);
  });
  $('story-history')?.addEventListener('click', () => {
    setDrawerOpen(false);
    openHistory();
  });
  $('history-close')?.addEventListener('click', closeHistory);
  $('history-ok')?.addEventListener('click', closeHistory);
  historyDialog?.addEventListener('click', (event) => {
    if (event.target !== historyDialog || !historyDialog.open) return;
    const rect = historyDialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeHistory();
  });

  const quizBank = (Array.isArray(window.QUIZ_BANK) && window.QUIZ_BANK.length)
    ? window.QUIZ_BANK
    : [
      { line: '所有人，开始排位', speaker: '1221', i: 164 },
      { line: '怎么你们打 37 跟打小歌似的', speaker: '七海', i: 180 },
      { line: '这都让我 ap 了', speaker: '无笙', i: 576 },
      { line: '对不起嘛，没事继续', speaker: '橘九', i: 406 },
    ];
  const quizSpeakers = [...new Set(quizBank.map((q) => q.speaker))];
  const QUIZ_ROUND_SIZE = 10;

  function shuffle(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function buildQuizRound() {
    const picked = shuffle(quizBank).slice(0, Math.min(QUIZ_ROUND_SIZE, quizBank.length));
    return picked.map((item) => {
      const custom = Array.isArray(item.distractors)
        ? [...new Set(item.distractors.filter((d) => d && d !== item.speaker))]
        : [];
      const fallback = shuffle(quizSpeakers.filter((s) => s !== item.speaker && !custom.includes(s)));
      const distractors = [...custom, ...fallback].slice(0, 3);
      return {
        line: item.line,
        speaker: item.speaker,
        prompt: item.prompt || '',
        options: shuffle([item.speaker, ...distractors]),
      };
    });
  }

  let quiz = buildQuizRound();
  const quizState = { index: 0, score: 0, selected: null };

  function renderQuiz() {
    const question = quiz[quizState.index];
    $('quiz-progress').textContent = question ? `${quizState.index + 1} / ${quiz.length}` : '本轮结束';
    const badge = $('quiz-badge');
    if (badge) {
      badge.textContent = !question ? '本轮成绩' : (question.prompt || '群友发言');
      badge.classList.toggle('has-prompt', Boolean(question && question.prompt));
    }
    $('quiz-quote').textContent = question ? question.line : `猜中了 ${quizState.score} / ${quiz.length} 句`;
    const feedback = $('quiz-feedback');
    const hasAnswer = quizState.selected !== null;
    feedback.textContent = !question ? '再玩一次，会从群友语录题库中重新随机抽 10 题。'
      : !hasAnswer ? (question.prompt ? `提示：${question.prompt}` : '根据群友经典发言，选出真正的发言者。')
      : quizState.selected === question.speaker ? `答对了！正确答案是「${question.speaker}」。`
      : `答错了，正确答案是「${question.speaker}」。`;
    const next = $('quiz-next');
    next.disabled = !hasAnswer;
    next.hidden = !question || !hasAnswer;
    $('quiz-restart').hidden = Boolean(question);
    buttonText(next, quizState.index === quiz.length - 1 ? '查看结果' : '下一题');
    const options = $('quiz-options');
    options.replaceChildren();
    if (!question) return;
    const buttons = question.options.map((name, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'quiz-option';
      button.disabled = hasAnswer;
      if (hasAnswer && name === question.speaker) button.dataset.result = 'correct';
      else if (hasAnswer && name === quizState.selected) button.dataset.result = 'incorrect';
      const letter = document.createElement('span');
      letter.className = 'quiz-letter';
      letter.textContent = 'ABCD'[index];
      const label = document.createElement('span');
      label.className = 'quiz-name';
      label.textContent = name;
      button.append(letter, label);
      button.addEventListener('click', () => {
        if (quizState.selected !== null) return;
        quizState.selected = name;
        if (name === question.speaker) {
          quizState.score += 1;
          playSe('happy');
        } else {
          playSe('sad');
        }
        renderQuiz();
        $('quiz-next').focus();
      });
      return button;
    });
    options.append(...buttons);
  }

  $('quiz-next').addEventListener('click', () => {
    if (quizState.selected === null) return;
    quizState.index += 1;
    quizState.selected = null;
    if (quizState.index >= quiz.length) playSe('rankup');
    renderQuiz();
    const focus = $('quiz-options').querySelector('button') || $('quiz-restart');
    focus.focus();
  });
  $('quiz-restart').addEventListener('click', () => {
    quiz = buildQuizRound();
    Object.assign(quizState, { index: 0, score: 0, selected: null });
    renderQuiz();
  });

  const noteField = $('rhythm-notes');
  const rhythmCanvas = $('rhythm-canvas');
  const rhythmCtx = rhythmCanvas
    ? (rhythmCanvas.getContext('2d', { alpha: true, desynchronized: true }) || rhythmCanvas.getContext('2d'))
    : null;
  const MMW = window.MMWRenderer || null;
  let canvasW = 1280;
  let canvasH = 720;
  let canvasDpr = 1;
  let canvasClipTopPct = 64 / 560 * 100;
  const fxBursts = [];
  const fxRings = [];
  const fxSparks = [];
  const fxLaneFlashes = [];
  // Pre-allocated frame scratch buffers (zero per-frame array allocations in drawRhythm)
  const _frameVisibleHolds = [];
  const _frameVisibleSingles = [];
  const _frameActiveHalos = [];
  const _projScratch = { s: 0, yPct: 0, trackW: 0, visible: false };
  const mmwAutoScaler = MMW ? MMW.createAutoScaler(() => { if (screen === 'rhythm') resizeRhythmCanvas(); }) : null;
  const laneSvg = document.querySelector('.pjsk-lane-svg');
  const touchSurfaceEl = $('rhythm-touch-surface');
  const judgeImg = $('rhythm-judge-img');
  const timingImg = $('rhythm-timing-img');
  const comboWrap = $('rhythm-combo-wrap');
  const songSelectScreen = document.querySelector('[data-screen="songselect"]');
  const rhythmScreen = document.querySelector('[data-screen="rhythm"]');
  const startOverlay = $('live-start-overlay');
  const endBanner = $('live-end-banner');
  const endRibbon = $('live-end-ribbon');
  const endTextEl = $('live-end-text');
  const clearScreen = $('live-clear-screen');
  const clearGaugeFill = $('clear-gauge-fill');
  const clearRankImg = $('clear-rank-img');
  const clearRankSs = $('clear-rank-ss');
  const clearRankF = $('clear-rank-f');
  const rankImg = $('live-rank-img');
  const rankSs = $('live-rank-ss');
  const rankF = $('live-rank-f');
  const scoreFill = $('live-score-fill');
  const scoreGainEl = $('live-score-gain');
  const lifeNumEl = $('live-life-num');
  const lifeFillEl = $('live-life-fill');
  const pauseDialog = $('rhythm-pause-dialog');
  const retryDialog = $('rhythm-retry-dialog');
  const resumeCountdownEl = $('live-resume-countdown');
  const settingsDialog = $('live-settings-dialog');
  const importDialog = $('ss-import-dialog');
  const lanes12k = Array.from({ length: 6 }, (_, index) => $(`rhythm-12k-beam-${index}`));
  const whiteFlashEl = $('live-white-flash');
  const cutsceneOverlay = $('cutscene-overlay');
  const cutsceneCanvas = $('cutscene-canvas');

  const defaultLiveSettings = {
    speed: 10.0,
    offset: 0,
    cover: 0,
    holdAlpha: 65,
    bgBright: 60,
    laneAlpha: 85,
    syncLine: true,
    showFastLate: true,
    mirror: false,
  };
  const liveSettings = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(liveSettingsKey));
      if (!saved || typeof saved !== 'object') return { ...defaultLiveSettings };
      return {
        speed: Math.min(12, Math.max(1, Math.round((Number(saved.speed) || 10) * 10) / 10)),
        offset: Math.min(150, Math.max(-150, Math.round(Number(saved.offset) || 0))),
        cover: Math.min(60, Math.max(0, Math.round(Number(saved.cover) || 0))),
        holdAlpha: Math.min(100, Math.max(20, Math.round(Number(saved.holdAlpha) || 65))),
        bgBright: Math.min(100, Math.max(10, Math.round(Number(saved.bgBright) || 60))),
        laneAlpha: Math.min(100, Math.max(20, Math.round(Number(saved.laneAlpha) || 85))),
        syncLine: saved.syncLine !== false,
        showFastLate: saved.showFastLate !== false,
        mirror: Boolean(saved.mirror),
      };
    } catch {
      return { ...defaultLiveSettings };
    }
  })();
  // Exact OpenSekai Atlas (MIT) 60fps reference timing & playback engine
  const OSE = window.OpenSekaiEngine;
  const timing = {
    beat: 480,
    lead: Math.round(OSE ? OSE.noteDisplayOffsetTimeMs(liveSettings.speed) : (5507 / liveSettings.speed)),
    firstNote: 1800,
    hitWindow: 125.0,
    normalPerfect: 41.7,
    normalGreat: 83.3,
    normalGood: 108.3,
    normalBad: 125.0,
    critPerfect: 55.0,
    critGreat: 75.0,
    critGood: 108.3,
    critBad: 125.0,
    flickLateBad: 141.7,
    holdEndEarlyPerfect: 58.3,
    holdEndEarlyGreat: 108.3,
    holdEndEarlyGood: 125.0,
    holdEndEarlyBad: 125.0,
    holdEndLatePerfect: 66.7,
    holdEndLateGreat: 133.3,
    holdEndLateGood: 141.7,
    holdEndLateBad: 141.7,
    hitLine: 73.47,
  };
  const JUDGE_LANE_OFFSET_NORMAL = OSE ? OSE.JUDGE_TUNING.NORMAL_LANE_OFFSET : 1.25;
  const JUDGE_LANE_OFFSET_LONG = OSE ? OSE.JUDGE_TUNING.LONG_LANE_OFFSET : 1.5;
  const JUDGE_LANE_OFFSET_FLICK = OSE ? OSE.JUDGE_TUNING.FLICK_LANE_OFFSET : 1.5;
  const liveClock = OSE ? new OSE.LiveClock() : null;
  const pendingTouchEvents = [];
  const judgedTouchTimes = new Map();
  let lastInputFrameNow = 0;

  function getNoteLaneOffset(note) {
    if (note.flick || note.tailFlick) return JUDGE_LANE_OFFSET_FLICK;
    if (note.isHold) return JUDGE_LANE_OFFSET_LONG;
    return JUDGE_LANE_OFFSET_NORMAL;
  }

  function isFlickDirectionValid(dir, dx, dy) {
    if (!OSE) {
      if (!dir || dir === 'up') return true;
      const ady = Math.abs(dy || 0);
      if (dir === 'left') return !(dx > 6 && dx > ady * 0.45);
      if (dir === 'right') return !(dx < -6 && -dx > ady * 0.45);
      return true;
    }
    return OSE.FlickGesture.tryUpdate(dx || 0, dy || -20, OSE.REFERENCE_FRAME_SECONDS, dir, 0.01).trueDirection;
  }

  function calcScoreRank(sc) {
    if (sc >= 1000000) return 'SS';
    if (sc >= 990000) return 'S';
    if (sc >= 950000) return 'A';
    if (sc >= 900000) return 'B';
    if (sc >= 800000) return 'C';
    return 'D';
  }

  // Piecewise linear bar fill aligned to C(40%) B(60%) A(78%) S(92%) SS(100%)
  function calcGaugePct(sc) {
    const s = Math.max(0, Math.min(1000000, sc));
    if (s <= 800000) return (s / 800000) * 40;
    if (s <= 900000) return 40 + ((s - 800000) / 100000) * 20;
    if (s <= 950000) return 60 + ((s - 900000) / 50000) * 18;
    if (s <= 990000) return 78 + ((s - 950000) / 40000) * 14;
    return 92 + ((s - 990000) / 10000) * 8;
  }

  function applyRankVisual(rank, imgEl, ssEl, noneEl = null, fEl = null) {
    if (rank === 'F') {
      if (imgEl) imgEl.hidden = true;
      if (ssEl) ssEl.hidden = true;
      if (fEl) fEl.hidden = false;
      if (noneEl) noneEl.hidden = true;
    } else if (rank === 'SS') {
      if (imgEl) imgEl.hidden = true;
      if (ssEl) ssEl.hidden = false;
      if (fEl) fEl.hidden = true;
      if (noneEl) noneEl.hidden = true;
    } else if (rank && rankSprites[rank]) {
      if (imgEl) {
        if (!imgEl.src.endsWith(rankSprites[rank])) imgEl.src = rankSprites[rank];
        imgEl.alt = `Rank ${rank}`;
        imgEl.hidden = false;
      }
      if (ssEl) ssEl.hidden = true;
      if (fEl) fEl.hidden = true;
      if (noneEl) noneEl.hidden = true;
    } else {
      if (imgEl) imgEl.hidden = true;
      if (ssEl) ssEl.hidden = true;
      if (fEl) fEl.hidden = true;
      if (noneEl) noneEl.hidden = false;
    }
  }

  // ====== MULTI-SONG CATALOG (UNIFIED 12-LANE HIGHWAY: 4K = 3-LANE WIDE NOTES + 12K NATIVE PJSK SUS) ======
  function unpackBundledNotes(tuples) {
    return (tuples || []).map((t) => {
      const col = Math.max(0, Math.min(3, Number(t[0]) || 0));
      const endAt = t[2] > 0 ? t[2] : undefined;
      return {
        type: endAt && endAt > t[1] ? 'slide' : 'tap',
        lane: col * 3,
        w: 3,
        at: t[1],
        endAt,
        isHold: Boolean(endAt && endAt > t[1]),
        critical: Boolean(t[3]),
        flick: '',
      };
    });
  }

  function decodeFlickCode(code) {
    if (code === 'u') return 'up';
    if (code === 'l') return 'left';
    if (code === 'r') return 'right';
    return '';
  }

  function decodeEaseCode(code) {
    if (code === 'i') return 'in';
    if (code === 'o') return 'out';
    return 'linear';
  }

  function unpack12kNotes(list) {
    return (list || []).map((n) => {
      if (n.t === 's') {
        const pts = (n.p || []).map((p) => ({
          at: p[0],
          lane: p[1],
          w: p[2],
          ease: decodeEaseCode(p[3]),
        }));
        return {
          type: 'slide',
          lane: n.l,
          w: n.w,
          at: n.a,
          endAt: n.e,
          isHold: true,
          critical: Boolean(n.c),
          headTrace: Boolean(n.ht),
          tailTrace: Boolean(n.tt),
          tailCritical: Boolean(n.tc),
          tailFlick: decodeFlickCode(n.tf),
          points: pts,
          flick: '',
        };
      }
      return {
        type: n.t === 'f' ? 'trace' : 'tap',
        lane: n.l,
        w: n.w,
        at: n.a,
        isHold: false,
        critical: Boolean(n.c),
        flick: decodeFlickCode(n.k),
      };
    });
  }

  function unpack12kGuides(list) {
    return (list || []).map((g) => ({
      at: g.a,
      endAt: g.e,
      critical: Boolean(g.c),
      points: (g.p || []).map((p) => ({
        at: p[0],
        lane: p[1],
        w: p[2],
        ease: decodeEaseCode(p[3]),
      })),
    }));
  }

  const songCatalog = (() => {
    const map = {};
    const b = window.BUNDLED_SONG;
    if (b && b.diffs) {
      const diffs = {};
      for (const id of ['hard', 'expert', 'master']) {
        const d = b.diffs[id];
        if (!d) continue;
        diffs[id] = {
          id: d.id,
          label: d.label,
          version: d.version || d.label,
          creator: d.creator || '',
          level: d.level,
          color: d.color,
          beatMs: d.beatMs || 333.333,
          audioLeadInMs: d.audioLeadInMs || 1500,
          sv: Array.isArray(d.sv) && d.sv.length ? d.sv : [[0, 1.0]],
          custom: true,
          notes: unpackBundledNotes(d.notes),
          guides: [],
        };
      }
      map.you_and_aizu = {
        id: 'you_and_aizu',
        mode: '12k',
        keyScheme: '4k',
        laneCount: 12,
        tag: '',
        title: b.title || 'You & 合図',
        artist: b.artist || 'TAK',
        charter: 'Malody 4K',
        vocal: b.vocal || '音乃瀬奏',
        vocalDisplay: `Vo. ${b.vocal || '音乃瀬奏'}`,
        creditsLine1: `作词：${b.artist || 'TAK'}　作曲：${b.artist || 'TAK'}　编曲：${b.artist || 'TAK'}`,
        creditsLine2: `演唱：${b.vocal || '音乃瀬奏'}`,
        showCharterInIntro: true,
        jacket: b.jacket || 'charts/you_and_aizu_cover.png',
        audioUrl: b.audioUrl || 'charts/you_and_aizu.mp3',
        audioName: b.audioName || b.title || 'You & 合図',
        previewMs: b.previewMs || 31500,
        defaultDiff: 'hard',
        diffOrder: ['hard', 'expert', 'master'],
        diffs,
      };
    } else {
      map.you_and_aizu = {
        id: 'you_and_aizu',
        mode: '12k',
        keyScheme: '4k',
        laneCount: 12,
        tag: '',
        title: 'You & 合図',
        artist: 'TAK',
        charter: 'Malody 4K',
        vocal: '音乃瀬奏',
        vocalDisplay: 'Vo. 音乃瀬奏',
        creditsLine1: '作词：TAK　作曲：TAK　编曲：TAK',
        creditsLine2: '演唱：音乃瀬奏',
        showCharterInIntro: true,
        jacket: 'pjsk/bg/bg_virtual_singer.png',
        audioUrl: null,
        audioName: '',
        previewMs: 0,
        defaultDiff: 'hard',
        diffOrder: ['hard', 'expert', 'master'],
        diffs: {
          hard: { id: 'hard', label: 'WISH', version: 'WISH', creator: '“us”', level: 'III', color: '#26d99a', beatMs: 333.333, audioLeadInMs: 0, sv: [[0, 1.0]], custom: false, notes: [], guides: [] },
          expert: { id: 'expert', label: 'HOPE', version: 'HOPE', creator: '“YOU”', level: 'V', color: '#38b8ff', beatMs: 333.333, audioLeadInMs: 0, sv: [[0, 1.0]], custom: false, notes: [], guides: [] },
          master: { id: 'master', label: 'ADIEU', version: 'ADIEU', creator: '“Memories of 「pwq」 with TEAM{A&B}”', level: 'VII', color: '#e838a8', beatMs: 333.333, audioLeadInMs: 0, sv: [[0, 1.0]], custom: false, notes: [], guides: [] },
        },
      };
    }

    for (const s of (window.BUNDLED_SONGS || [])) {
      if (!s || !s.id || !s.difficulties) continue;
      const diffs = {};
      const order = [];
      for (const [k, d] of Object.entries(s.difficulties)) {
        order.push(k);
        diffs[k] = {
          id: k,
          label: d.label || k.toUpperCase(),
          version: d.label || k.toUpperCase(),
          creator: d.charter || '',
          level: d.level || 'X',
          color: d.color || '#b078ff',
          beatMs: d.beatMs || 230.769,
          audioLeadInMs: d.audioLeadInMs ?? 1450,
          sv: Array.isArray(d.sv) && d.sv.length ? d.sv : [[0, 1.0]],
          custom: true,
          notes: s.mode === '12k' ? unpack12kNotes(d.notes) : unpackBundledNotes(d.notes),
          guides: s.mode === '12k' ? unpack12kGuides(d.guides) : [],
        };
      }
      map[s.id] = {
        id: s.id,
        mode: s.mode || '12k',
        laneCount: s.laneCount || 12,
        tag: s.tag || '',
        title: s.title || s.id,
        artist: s.artist || '',
        charter: '',
        vocal: s.vocal || '',
        vocalDisplay: s.vocal || '',
        creditsLine1: s.creditsLine1 || `作词：-　作曲：${s.artist || ''}　编曲：${s.artist || ''}`,
        creditsLine2: s.creditsLine2 || `演唱：${s.vocal || ''}`,
        showCharterInIntro: false,
        jacket: s.jacket || '',
        audioUrl: s.audioUrl || null,
        audioName: s.title || s.id,
        previewMs: s.previewMs || 0,
        defaultDiff: s.defaultDiff || order[0],
        diffOrder: order,
        diffs,
      };
    }
    return map;
  })();

  let activeSongId = 'you_and_aizu';
  let songData = songCatalog[activeSongId];
  const selectedDiffBySong = { you_and_aizu: 'hard', younithm: 'aethereal' };
  let selectedDiff = selectedDiffBySong[activeSongId] || songData.defaultDiff;
  let ssMode = 'select'; // 'select' | 'ready'

  function loadSongRecords() {
    try {
      const parsed = JSON.parse(localStorage.getItem(songRecordsKey));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {}
    return {};
  }

  let songRecords = loadSongRecords();

  function loadUnlockState() {
    const base = { hopeUnlocked: false, adieuUnlocked: false, ep2Unlocked: false };
    try {
      const parsed = JSON.parse(localStorage.getItem(unlockStateKey));
      if (parsed && typeof parsed === 'object') {
        base.hopeUnlocked = Boolean(parsed.hopeUnlocked);
        base.adieuUnlocked = Boolean(parsed.adieuUnlocked);
        base.ep2Unlocked = Boolean(parsed.ep2Unlocked);
      }
    } catch {}
    const hardRec = songRecords['you_and_aizu:hard'] || songRecords.hard;
    const masterRec = songRecords['you_and_aizu:master'] || songRecords.master;
    if (hardRec?.status === 'ap') base.hopeUnlocked = true;
    if ((masterRec?.hiScore || 0) >= 970000) base.ep2Unlocked = true;
    return base;
  }

  const unlockState = loadUnlockState();

  function saveUnlockState() {
    try { localStorage.setItem(unlockStateKey, JSON.stringify(unlockState)); } catch {}
  }

  function isDiffUnlocked(songId, diffId) {
    if (songId === 'you_and_aizu') {
      if (diffId === 'expert') return unlockState.hopeUnlocked;
      if (diffId === 'master') return unlockState.adieuUnlocked;
      return true;
    }
    return true;
  }

  function getDiffLockReason(songId, diffId) {
    if (songId === 'you_and_aizu') {
      if (diffId === 'expert') return '解锁条件：WISH 达成 ALL PERFECT';
      if (diffId === 'master') return '解锁条件：HOPE 达成 BAD+MISS ≤ 10';
    }
    return '';
  }

  // Built-in AUTO LIVE Mode:
  // - Pre-release (< 2027-01-15 12:00 UTC+8): available on all unlocked charts and triggers unlocks/cutscenes for testing.
  // - Post-release (>= 2027-01-15 12:00 UTC+8): pure spectator mode (no record save/unlocks) and requires LIVE CLEAR per chart.
  const AUTO_LIVE_RELEASE_MS = Date.parse('2027-01-15T12:00:00+08:00');
  let autoLiveEnabled = false;
  let autoLiveRun = false;

  function isPostRelease(nowMs = Date.now()) {
    return nowMs >= AUTO_LIVE_RELEASE_MS;
  }

  function isChartCleared(songId, diffId) {
    const st = getSongRecord(songId, diffId)?.status || 'none';
    return st === 'clear' || st === 'fc' || st === 'ap';
  }

  function isAutoAllowedForChart(songId, diffId, nowMs = Date.now()) {
    return !isPostRelease(nowMs) || isChartCleared(songId, diffId);
  }

  function syncAnomalyUi() {
    const btn = $('ss-ready-anomaly-btn');
    const lbl = $('ss-anomaly-btn-label');
    if (!btn || !songData) return;
    const showAnomaly = Boolean(bossState.younithmUnlocked && songData.id === 'you_and_aizu' && selectedDiff === 'master');
    btn.hidden = !showAnomaly;
    if (!showAnomaly) return;
    if (lbl) lbl.textContent = '异象';
  }

  function syncAutoLiveUi() {
    const btn = $('ss-ready-auto-btn');
    const lbl = $('ss-auto-btn-label');
    if (!btn || !songData) return;
    const allowed = isAutoAllowedForChart(songData.id, selectedDiff);
    if (!allowed) autoLiveEnabled = false;
    btn.classList.toggle('is-locked', !allowed);
    btn.disabled = !allowed;
    btn.setAttribute('aria-pressed', String(Boolean(allowed && autoLiveEnabled)));
    if (lbl) {
      lbl.textContent = !allowed ? 'AUTO' : (autoLiveEnabled ? 'AUTO ON' : 'AUTO OFF');
    }
    syncAnomalyUi();
  }

  // 10-Second Auto-Start Ready Countdown (after Episode 1)
  let pendingReadyCountdown = false;
  let readyCountdownTimer = 0;
  let readyCountdownRemainMs = 0;
  let readyCountdownLastTickAt = 0;
  let readyCountdownDurationMs = 10000;

  function cancelReadyCountdown() {
    if (readyCountdownTimer) {
      window.clearInterval(readyCountdownTimer);
      readyCountdownTimer = 0;
    }
    readyCountdownRemainMs = 0;
    readyCountdownLastTickAt = 0;
    const box = $('ready-auto-countdown');
    if (box) box.hidden = true;
  }

  function startReadyCountdown(seconds = 10) {
    cancelReadyCountdown();
    readyCountdownDurationMs = seconds * 1000;
    readyCountdownRemainMs = readyCountdownDurationMs;
    readyCountdownLastTickAt = performance.now();
    const box = $('ready-auto-countdown');
    const txt = $('ready-countdown-text');
    const fill = $('ready-countdown-fill');
    if (box) box.hidden = false;
    const tick = () => {
      if (screen !== 'songselect' || ssMode !== 'ready') {
        cancelReadyCountdown();
        return;
      }
      const nowMs = performance.now();
      const dt = Math.max(0, nowMs - readyCountdownLastTickAt);
      readyCountdownLastTickAt = nowMs;
      // Pause countdown while player is inspecting/editing Settings or app is backgrounded
      if (!settingsIsOpen() && !document.hidden) {
        readyCountdownRemainMs = Math.max(0, readyCountdownRemainMs - dt);
      }
      const remainMs = readyCountdownRemainMs;
      const remainSec = Math.ceil(remainMs / 1000);
      if (txt) txt.textContent = `${remainSec} 秒后自动开始`;
      if (fill) fill.style.width = `${((remainMs / readyCountdownDurationMs) * 100).toFixed(1)}%`;
      if (remainMs <= 0) {
        cancelReadyCountdown();
        primeLiveSongAudio();
        triggerWhiteFlash();
        show('rhythm');
      }
    };
    tick();
    readyCountdownTimer = window.setInterval(tick, 120);
  }

  function enterStoryToReadyCountdown() {
    activeSongId = 'you_and_aizu';
    songData = songCatalog.you_and_aizu;
    selectedDiff = 'hard';
    selectedDiffBySong.you_and_aizu = 'hard';
    pendingReadyCountdown = true;
    ssMode = 'ready';
    transitionWithWhiteFlash('songselect');
  }

  function loadBossState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(bossStateKey));
      if (parsed && typeof parsed === 'object') {
        return {
          younithmUnlocked: Boolean(parsed.younithmUnlocked),
          younithmCleared: Boolean(parsed.younithmCleared),
          // Earned on ADIEU FC/AP but the unlock cutscene has not played yet (survives app kill on the result screen)
          unlockPending: Boolean(parsed.unlockPending && !parsed.younithmUnlocked),
          // FAILED cutscene watched to the end at least once -> later replays may be skipped by tapping
          failSeen: Boolean(parsed.failSeen),
        };
      }
    } catch {}
    return { younithmUnlocked: false, younithmCleared: false, unlockPending: false, failSeen: false };
  }

  const bossState = loadBossState();
  let pendingBossUnlock = false;
  let cutsceneActive = false;
  let glitchTimer = 0;
  const GLITCH_POOL = '▓▒░█#@$%&?!§¥∆ΩЖЯФΨλΞ0123456789ABCDEF';

  // YOUNITHM 解禁条件缓和表（总血量 2000，北京时间 UTC+8 24小时制）
  const YOUNITHM_BOSS_MAX_LIFE = 2000;
  const YOUNITHM_EASING_START_MS = Date.parse('2027-01-15T12:00:00+08:00');
  const YOUNITHM_EASING_END_MS = Date.parse('2027-02-01T04:00:00+08:00');
  const YOUNITHM_EASING_TIERS = [
    { startMs: YOUNITHM_EASING_START_MS, nextMs: Date.parse('2027-01-16T12:00:00+08:00'), great: 5, good: 10, bad: 15, miss: 20 },
    { startMs: Date.parse('2027-01-16T12:00:00+08:00'), nextMs: Date.parse('2027-01-18T12:00:00+08:00'), great: 4, good: 7, bad: 10, miss: 15 },
    { startMs: Date.parse('2027-01-18T12:00:00+08:00'), nextMs: Date.parse('2027-01-20T12:00:00+08:00'), great: 3, good: 5, bad: 7, miss: 10 },
    { startMs: Date.parse('2027-01-20T12:00:00+08:00'), nextMs: Date.parse('2027-01-25T12:00:00+08:00'), great: 2, good: 3, bad: 5, miss: 7 },
    { startMs: Date.parse('2027-01-25T12:00:00+08:00'), nextMs: null, endMs: YOUNITHM_EASING_END_MS, great: 1, good: 2, bad: 3, miss: 5 },
  ];

  function getYounithmEasingTier(nowMs = Date.now()) {
    let active = YOUNITHM_EASING_TIERS[0];
    for (const tier of YOUNITHM_EASING_TIERS) {
      if (nowMs >= tier.startMs) active = tier;
      else break;
    }
    return active;
  }

  function formatYounithmEasingCountdown(nowMs = Date.now()) {
    const tier = getYounithmEasingTier(nowMs);
    if (!tier.nextMs) {
      return '当前已为最终缓和条件';
    }
    const diffMs = tier.nextMs - nowMs;
    if (diffMs <= 0) return '距离下一次条件缓和还剩不足一小时';
    if (diffMs < 3600000) return '距离下一次条件缓和还剩不足一小时';
    const hours = Math.ceil(diffMs / 3600000);
    return `距离下一次条件缓和还剩${hours}小时`;
  }

  function isBossChallengeActive() {
    return Boolean(songData?.id === 'younithm' && !bossState.younithmCleared);
  }

  function getCurrentMaxLife() {
    return isBossChallengeActive() ? YOUNITHM_BOSS_MAX_LIFE : 1000;
  }

  function getLifePenalty(label, isTick = false) {
    if (isBossChallengeActive()) {
      const tier = getYounithmEasingTier();
      if (label === 'GREAT') return tier.great;
      if (label === 'GOOD') return tier.good;
      if (label === 'BAD') return tier.bad;
      if (label === 'MISS') return tier.miss;
      return 0;
    }
    if (label === 'GOOD') return 50;
    if (label === 'BAD') return 60;
    if (label === 'MISS') return isTick ? 40 : 80;
    return 0;
  }

  function updateBossEasingBanner() {
    const bar = $('ss-boss-easing-bar');
    if (!bar) return;
    const nowMs = Date.now();
    // Hide easing countdown before 2027-01-15 12:00 UTC+8 and from 2027-02-01 04:00 UTC+8 onward
    const inEasingWindow = nowMs >= YOUNITHM_EASING_START_MS && nowMs < YOUNITHM_EASING_END_MS;
    const showBar = Boolean(bossState.younithmUnlocked && !bossState.younithmCleared && songData?.id === 'younithm' && inEasingWindow);
    bar.hidden = !showBar;
    if (!showBar) return;
    const tier = getYounithmEasingTier(nowMs);
    if ($('ss-boss-easing-countdown')) {
      $('ss-boss-easing-countdown').textContent = formatYounithmEasingCountdown(nowMs);
    }
    if ($('ss-boss-easing-rule')) {
      $('ss-boss-easing-rule').textContent =
        `总血量 ${YOUNITHM_BOSS_MAX_LIFE} · GREAT -${tier.great} / GOOD -${tier.good} / BAD -${tier.bad} / MISS -${tier.miss}`;
    }
  }

  function saveBossState() {
    try { localStorage.setItem(bossStateKey, JSON.stringify(bossState)); } catch {}
  }

  function isYounithmGlitched() {
    return Boolean(bossState.younithmUnlocked && !bossState.younithmCleared);
  }

  function glitchStr(len) {
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += GLITCH_POOL[Math.floor(Math.random() * GLITCH_POOL.length)];
    }
    return out;
  }

  let easingTickCount = 0;
  function applyGlitchTexts() {
    // None of the glitch targets are visible while notes are falling or a cutscene covers the screen;
    // skipping the 75ms DOM writes there keeps style/layout work out of 120Hz gameplay frames.
    if (cutsceneActive || (screen === 'rhythm' && running)) return;
    const glitched = isYounithmGlitched();
    const isBoss = songData.id === 'younithm';
    if (screen === 'songselect' && isBoss) {
      easingTickCount += 1;
      if (easingTickCount >= 30) {
        easingTickCount = 0;
        updateBossEasingBanner();
      }
    }
    const gridLv = $('ss-grid-lv-younithm');
    if (gridLv) {
      gridLv.classList.toggle('is-glitching', glitched);
      if (glitched) gridLv.textContent = glitchStr(2);
      else if (songCatalog.younithm?.diffs?.aethereal) gridLv.textContent = String(songCatalog.younithm.diffs.aethereal.level);
    }

    const targets = [
      $('ss-lv-aethereal'),
      $('ss-name-aethereal'),
      $('ss-ready-diff-pill'),
      $('ready-diff-summary'),
      $('ready-charter-line'),
      $('intro-diff-label'),
      $('result-diff-pill'),
      $('result-lv-pill'),
    ];
    for (const el of targets) {
      if (el) el.classList.toggle('is-glitching', glitched && isBoss);
    }

    if (glitched && isBoss) {
      const gLv = glitchStr(2);
      const gName = glitchStr(9);
      const gCharter = glitchStr(16);
      if ($('ss-lv-aethereal')) $('ss-lv-aethereal').textContent = gLv;
      if ($('ss-name-aethereal')) $('ss-name-aethereal').textContent = gName;
      if ($('ss-ready-diff-pill')) $('ss-ready-diff-pill').textContent = gName;
      if ($('ready-diff-summary')) $('ready-diff-summary').textContent = `${gName} ${gLv}`;
      if ($('ready-charter-line')) $('ready-charter-line').textContent = `Chart Designer: ${gCharter}`;
      if ($('intro-diff-label')) $('intro-diff-label').textContent = gName;
      if ($('result-diff-pill')) $('result-diff-pill').textContent = gName;
      if ($('result-lv-pill')) $('result-lv-pill').textContent = `歌曲等级 ${gLv}`;
    } else if (isBoss) {
      const diff = getActiveDiff();
      if ($('ss-lv-aethereal')) $('ss-lv-aethereal').textContent = String(diff.level);
      if ($('ss-name-aethereal')) $('ss-name-aethereal').textContent = diff.label;
      if ($('ss-ready-diff-pill')) $('ss-ready-diff-pill').textContent = diff.label;
      if ($('ready-diff-summary')) $('ready-diff-summary').textContent = `${diff.label} ${diff.level}`;
      if ($('ready-charter-line')) $('ready-charter-line').textContent = diff.creator ? `Chart Designer: ${diff.creator}` : '';
      if ($('intro-diff-label')) $('intro-diff-label').textContent = diff.label;
      if ($('result-diff-pill')) $('result-diff-pill').textContent = diff.label;
      if ($('result-lv-pill')) $('result-lv-pill').textContent = `歌曲等级 ${diff.level}`;
    }
  }

  function syncGlitchTicker() {
    const needTick = isYounithmGlitched() && !cutsceneActive && (screen === 'songselect' || screen === 'rhythm');
    if (needTick && !glitchTimer) {
      applyGlitchTexts();
      glitchTimer = window.setInterval(applyGlitchTexts, 75);
    } else if (!needTick && glitchTimer) {
      window.clearInterval(glitchTimer);
      glitchTimer = 0;
      applyGlitchTexts();
    }
  }

  // Real-time Canvas + Web Audio cutscenes (cutscene.js). No <video> decoding at all, so the iPad
  // hev1 black screen cannot happen; a watchdog guarantees onDone fires even if rendering stalls.
  let activeCutscene = null;
  function playCutscene(kind, onDone, { skippable = false } = {}) {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      activeCutscene = null;
      cutsceneActive = false;
      try {
        onDone?.();
      } finally {
        if (cutsceneOverlay) cutsceneOverlay.hidden = true;
        syncGlitchTicker();
      }
    };
    const player = window.FinaleCutscene;
    if (!cutsceneOverlay || !cutsceneCanvas || !player || typeof player.play !== 'function') {
      finish();
      return;
    }
    if (audioState.bgmEl) audioState.bgmEl.pause();
    stopSongAudio();
    cutsceneActive = true;
    syncGlitchTicker();
    cutsceneOverlay.hidden = false;
    try {
      const bossAudioUrl = kind === 'unlock' ? songCatalog.younithm?.audioUrl : null;
      const previewBuffer = (kind === 'unlock' && audioState.enabled && bossAudioUrl)
        ? preloadSongBuffer(bossAudioUrl)
        : null;
      activeCutscene = player.play(kind, {
        canvas: cutsceneCanvas,
        audioCtx: audioState.enabled ? ensureSeContext() : null,
        playerName: getPlayerName(),
        skippable,
        previewBuffer,
        onDone: finish,
      });
    } catch {
      finish();
    }
  }
  function abortCutscene() {
    // Silent teardown (save reset): no onDone, so nothing navigates afterwards.
    if (activeCutscene) activeCutscene.abort();
    activeCutscene = null;
    if (cutsceneActive) {
      cutsceneActive = false;
      if (cutsceneOverlay) cutsceneOverlay.hidden = true;
    }
  }

  function saveSongRecords() {
    try { localStorage.setItem(songRecordsKey, JSON.stringify(songRecords)); } catch {}
  }

  function getSongRecord(songId, diffId) {
    return songRecords[`${songId}:${diffId}`] || (songId === 'you_and_aizu' ? songRecords[diffId] : null) || null;
  }

  function setSongRecord(songId, diffId, value) {
    songRecords[`${songId}:${diffId}`] = value;
  }

  function selectSong(songId, force = false) {
    if (!songCatalog[songId]) return;
    if (songId === 'younithm' && !bossState.younithmUnlocked && !force) return;
    activeSongId = songId;
    songData = songCatalog[songId];
    selectedDiff = selectedDiffBySong[songId] || songData.defaultDiff;
    if (!songData.diffs[selectedDiff]) selectedDiff = songData.defaultDiff;
    if (!force) {
      renderSongSelect();
      if (screen === 'songselect' && !cutsceneActive) {
        syncBgmForScreen('songselect');
        if (songData.audioUrl && audioState.enabled) void preloadSongBuffer(songData.audioUrl);
      }
    }
  }

  function getActiveDiff() {
    return songData.diffs[selectedDiff] || songData.diffs[songData.defaultDiff] || Object.values(songData.diffs)[0];
  }

  function buildHoldTickTimes(at, endAt, beatMs) {
    const step = Math.max(80, (beatMs || 333.333) / 2);
    const out = [];
    for (let t = at + step; t <= endAt - step * 0.55; t += step) {
      out.push(Math.round(t));
    }
    return out;
  }

  function countDiffJudgements(diff) {
    const beatMs = diff.beatMs || 333.333;
    return diff.notes.reduce((sum, n) => {
      if (n.isHold && n.endAt > n.at) {
        const tailJudges = n.tailFlick ? 1 : 0;
        return sum + 1 + tailJudges + buildHoldTickTimes(n.at, n.endAt, beatMs).length;
      }
      return sum + 1;
    }, 0);
  }

  function setSongSelectMode(mode) {
    ssMode = mode === 'ready' ? 'ready' : 'select';
    if (ssMode !== 'ready') cancelReadyCountdown();
    if (songSelectScreen) songSelectScreen.dataset.ssMode = ssMode;
    if ($('ss-grid-wrap')) $('ss-grid-wrap').hidden = ssMode !== 'select';
    if ($('ss-ready-panel')) $('ss-ready-panel').hidden = ssMode !== 'ready';
    if ($('ss-phone-select-box')) $('ss-phone-select-box').hidden = ssMode !== 'select';
    if ($('ss-phone-ready-box')) $('ss-phone-ready-box').hidden = ssMode !== 'ready';
    renderSongSelect();
  }

  function beatToNumber(beat) {
    if (!Array.isArray(beat) || beat.length < 1) return 0;
    const whole = Number(beat[0]) || 0;
    const num = Number(beat[1]) || 0;
    const den = Number(beat[2]) || 1;
    return whole + (den ? num / den : 0);
  }

  function parseMalodyChart(rawText) {
    const data = JSON.parse(rawText);
    if (!data || typeof data !== 'object' || !Array.isArray(data.note)) {
      throw new Error('不是有效的 Malody .mc 谱面文件（缺少 note 数组）');
    }
    const timeList = (Array.isArray(data.time) && data.time.length ? data.time : [{ beat: [0, 0, 1], bpm: 120 }])
      .map((t) => ({ beat: beatToNumber(t.beat), bpm: Math.max(1, Number(t.bpm) || 120) }))
      .sort((a, b) => a.beat - b.beat);

    const segments = [];
    let accMs = 0;
    for (let i = 0; i < timeList.length; i += 1) {
      const cur = timeList[i];
      if (i > 0) {
        const prev = timeList[i - 1];
        accMs += (cur.beat - prev.beat) * (60000 / prev.bpm);
      }
      segments.push({ beat: cur.beat, bpm: cur.bpm, startMs: accMs });
    }

    function beatToMs(b) {
      let seg = segments[0];
      for (let i = 1; i < segments.length; i += 1) {
        if (b >= segments[i].beat) seg = segments[i];
        else break;
      }
      return seg.startMs + (b - seg.beat) * (60000 / seg.bpm);
    }

    let soundOffset = 0;
    for (const item of data.note) {
      if (item && (item.type === 1 || (item.sound && item.column === undefined))) {
        if (typeof item.offset === 'number') soundOffset = item.offset;
      }
    }

    const cols = Math.max(4, Number(data.meta?.mode_ext?.column) || 4);
    const rawNotes = [];
    for (const item of data.note) {
      if (!item || typeof item.column !== 'number' || !Array.isArray(item.beat)) continue;
      const col = cols === 4
        ? Math.max(0, Math.min(3, Math.floor(item.column)))
        : Math.max(0, Math.min(3, Math.floor((item.column / cols) * 4)));
      const lane = col * 3;
      const at = Math.round(beatToMs(beatToNumber(item.beat)) - soundOffset);
      let endAt = null;
      if (Array.isArray(item.endbeat)) {
        const computedEnd = Math.round(beatToMs(beatToNumber(item.endbeat)) - soundOffset);
        if (computedEnd > at + 45) endAt = computedEnd;
      }
      rawNotes.push({ lane, w: 3, at, endAt, isHold: endAt !== null, critical: false });
    }

    if (!rawNotes.length) {
      throw new Error('谱面中没有可游玩的音符');
    }

    rawNotes.sort((a, b) => a.at - b.at || a.lane - b.lane);
    const minAt = rawNotes[0].at;
    const leadIn = minAt < 1500 ? Math.ceil(1500 - minAt) : 0;
    const parsedNotes = rawNotes.map((n) => ({
      type: n.isHold ? 'slide' : 'tap',
      lane: n.lane,
      w: n.w,
      at: n.at + leadIn,
      endAt: n.endAt !== null ? n.endAt + leadIn : undefined,
      isHold: n.isHold,
      critical: false,
      flick: '',
    }));

    // Highlight simultaneous chords with gold critical notes
    for (let i = 0; i < parsedNotes.length; i += 1) {
      const a = parsedNotes[i];
      if (a.isHold) continue;
      const prev = parsedNotes[i - 1];
      const next = parsedNotes[i + 1];
      if ((prev && Math.abs(prev.at - a.at) <= 14) || (next && Math.abs(next.at - a.at) <= 14)) {
        a.critical = true;
      }
    }

    const meta = data.meta || {};
    const songMeta = meta.song || {};
    const versionStr = String(meta.version || '');
    const lvMatch = versionStr.match(/(\d{1,2})/);
    const firstBpm = segments[0]?.bpm || 120;

    // Parse Malody SV ("effect": [{ beat, scroll }])
    const effRaw = [];
    if (Array.isArray(data.effect)) {
      for (const eff of data.effect) {
        if (!eff || !Array.isArray(eff.beat) || typeof eff.scroll !== 'number') continue;
        const tMs = Math.round((beatToMs(beatToNumber(eff.beat)) - soundOffset + leadIn) * 100) / 100;
        effRaw.push([tMs, eff.scroll]);
      }
    }
    effRaw.sort((a, b) => a[0] - b[0]);
    const svList = [[0, 1.0]];
    for (const [tMs, svVal] of effRaw) {
      if (tMs <= 0) svList[0][1] = svVal;
      else if (Math.abs(tMs - svList[svList.length - 1][0]) < 0.05) svList[svList.length - 1][1] = svVal;
      else svList.push([tMs, svVal]);
    }

    return {
      title: songMeta.titleorg || songMeta.title || '',
      artist: songMeta.artistorg || songMeta.artist || '',
      creator: meta.creator || '',
      version: versionStr,
      level: lvMatch ? Number(lvMatch[1]) : null,
      beatMs: Math.round((60000 / firstBpm) * 1000) / 1000,
      audioLeadInMs: leadIn - soundOffset,
      sv: svList,
      notes: parsedNotes,
    };
  }

  const statusLabels = {
    none: '未游玩',
    finish: 'LIVE FINISH',
    clear: 'LIVE CLEAR',
    fc: 'FULL COMBO!',
    ap: 'ALL PERFECT!!',
  };

  function renderSongSelect() {
    if (!bossState.younithmUnlocked && !cutsceneActive && activeSongId === 'younithm') {
      activeSongId = 'you_and_aizu';
      songData = songCatalog.you_and_aizu;
      selectedDiff = selectedDiffBySong.you_and_aizu || 'hard';
    }
    if ($('ss-song-card-younithm')) $('ss-song-card-younithm').hidden = !bossState.younithmUnlocked;
    if ($('ss-slot-lead-empty')) $('ss-slot-lead-empty').hidden = bossState.younithmUnlocked;

    const diff = getActiveDiff();
    const rec = getSongRecord(songData.id, diff.id);
    if ($('ss-song-title')) $('ss-song-title').textContent = songData.title;
    if ($('ss-song-artist')) $('ss-song-artist').textContent = songData.artist;
    if ($('ss-song-vocal')) $('ss-song-vocal').textContent = songData.vocalDisplay || `Vo. ${songData.vocal}`;
    if ($('ss-phone-jacket-img')) $('ss-phone-jacket-img').src = songData.jacket;
    const tagEl = $('ss-phone-tag');
    if (tagEl) {
      if (songData.tag) {
        tagEl.textContent = songData.tag;
        tagEl.hidden = false;
      } else {
        tagEl.hidden = true;
      }
    }

    // Update both song cards in the 3x3 grid
    for (const card of document.querySelectorAll('#ss-jacket-grid .song-item')) {
      const sid = card.dataset.song;
      const s = songCatalog[sid];
      if (!s) continue;
      card.classList.toggle('is-selected', sid === activeSongId);
      const cardDiffKey = selectedDiffBySong[sid] || s.defaultDiff;
      const cardDiff = s.diffs[cardDiffKey] || s.diffs[s.defaultDiff];
      const badge = card.querySelector('.ss-lv-badge');
      if (badge && cardDiff) {
        badge.textContent = String(cardDiff.level);
        badge.className = `ss-lv-badge diff-${cardDiff.id}`;
      }
      const img = card.querySelector('img');
      if (img && s.jacket) img.src = s.jacket;
      for (const diam of card.querySelectorAll('.ss-diamonds i')) {
        const dId = diam.dataset.diff;
        const st = getSongRecord(sid, dId)?.status || 'none';
        diam.classList.toggle('is-ap', st === 'ap');
        diam.classList.toggle('is-fc', st === 'fc');
        diam.classList.toggle('is-clear', st === 'clear');
      }
    }

    // Dynamically show & activate only the difficulties belonging to the selected song
    for (const btn of document.querySelectorAll('#ss-diff-row .diff-circle')) {
      const id = btn.dataset.diff;
      const d = songData.diffs[id];
      btn.hidden = !d;
      if (!d) continue;
      const lvEl = $(`ss-lv-${id}`);
      if (lvEl) lvEl.textContent = String(d.level);
      const nameEl = $(`ss-name-${id}`);
      if (nameEl) nameEl.textContent = d.label;
      const isActive = id === selectedDiff;
      const isLocked = !isDiffUnlocked(songData.id, id);
      btn.classList.toggle('is-active', isActive);
      btn.classList.toggle('is-locked', isLocked);
      btn.setAttribute('aria-checked', String(isActive));
    }

    // Show ONLY the first locked difficulty's unlock condition during difficulty selection
    const curDiffLocked = !isDiffUnlocked(songData.id, selectedDiff);
    const lockBanner = $('ss-diff-lock-banner');
    if (lockBanner) {
      let firstLockedText = '';
      if (songData.id === 'you_and_aizu') {
        if (!unlockState.hopeUnlocked) {
          firstLockedText = 'HOPE V 解锁条件：WISH 达成 ALL PERFECT';
        } else if (!unlockState.adieuUnlocked) {
          firstLockedText = 'ADIEU VII 解锁条件：HOPE 达成 BAD+MISS ≤ 10';
        }
      }
      lockBanner.hidden = !firstLockedText;
      if (firstLockedText) lockBanner.textContent = firstLockedText;
    }
    const confirmBtn = $('ss-confirm-btn');
    if (confirmBtn) {
      confirmBtn.disabled = curDiffLocked;
      confirmBtn.textContent = curDiffLocked ? '未解锁' : '确定';
    }

    applyRankVisual(
      isBossChallengeActive() ? 'F' : (rec?.rank || ''),
      $('ss-best-rank-img'),
      $('ss-best-rank-ss'),
      $('ss-best-rank-none'),
      $('ss-best-rank-f'),
    );
    updateBossEasingBanner();

    const readyPill = $('ss-ready-diff-pill');
    if (readyPill) {
      readyPill.textContent = diff.label;
      readyPill.className = `ss-ready-diff-pill diff-${diff.id}`;
    }
    if ($('ready-diff-summary')) {
      $('ready-diff-summary').textContent = `${diff.label} ${diff.level}`;
    }
    if ($('ready-charter-line')) {
      $('ready-charter-line').textContent = diff.creator ? `Chart Designer: ${diff.creator}` : '';
    }
    if ($('ready-best-score')) $('ready-best-score').textContent = String(rec?.hiScore || 0).padStart(7, '0');
    if ($('ready-best-status')) $('ready-best-status').textContent = statusLabels[rec?.status || 'none'] || '未游玩';
    if ($('ready-note-count')) $('ready-note-count').textContent = String(countDiffJudgements(diff));

    const statusEl = $('ss-import-status');
    if (statusEl) {
      const parts = [];
      const kindLabel = songData.mode === '12k' ? '已载入 12 轨 SUS 谱面' : (diff.custom ? '已载入 Malody 4K 谱面' : '内置示例谱');
      parts.push(`${songData.title} · ${diff.label} ${kindLabel}（${countDiffJudgements(diff)} 判定点）`);
      if (songData.audioName) parts.push(`音频：${songData.audioName}`);
      statusEl.textContent = parts.join(' · ');
    }
    syncAutoLiveUi();
    syncGlitchTicker();
    applyGlitchTexts();
  }

  const judgeSprites = {
    AUTO: 'pjsk/live/judge_auto.png',
    PERFECT: 'pjsk/live/judge_perfect.png',
    GREAT: 'pjsk/live/judge_great.png',
    GOOD: 'pjsk/live/judge_good.png',
    BAD: 'pjsk/live/judge_bad.png',
    MISS: 'pjsk/live/judge_miss.png',
  };
  const rankSprites = {
    D: 'pjsk/live/rank_d.png',
    C: 'pjsk/live/rank_c.png',
    B: 'pjsk/live/rank_b.png',
    A: 'pjsk/live/rank_a.png',
    S: 'pjsk/live/rank_s.png',
  };
  const spriteImgs = {};
  const spriteSources = {
    tap: 'pjsk/live/note_tap.png',
    critical: 'pjsk/live/note_critical.png',
    flick: 'pjsk/live/note_flick.png',
    hold: 'pjsk/live/note_hold.png',
    longLine: 'pjsk/live/longnoteline.png',
    sync: 'pjsk/live/simultaneousline.png',
    flare: 'pjsk/live/tap_flare.png',
  };
  for (const [k, src] of Object.entries(spriteSources)) {
    const img = new Image();
    if (k === 'longLine' && MMW) {
      img.addEventListener('load', () => MMW.hydrateLongNoteColors(img), { once: true });
    }
    img.src = src;
    spriteImgs[k] = img;
  }
  for (const src of [
    ...Object.values(judgeSprites),
    ...Object.values(rankSprites),
    'pjsk/live/judge_fast.png',
    'pjsk/live/judge_late.png',
  ]) {
    const img = new Image();
    img.src = src;
  }
  const notes = [];
  const guides = [];
  const syncBars = [];
  const heldKeys = new Set();
  const heldKeys12k = new Set(); // 6 zones (0..5) covering lanes [z*2, z*2+2]
  const pointerLanes = new Map();
  const activeTouches12k = new Map(); // pointerId -> { lane, startX, startY, flicked }
  let activeLaneCount = 12;
  let is12kMode = true;
  let frameId = 0;
  let introTimer = 0;
  let introFadeTimer = 0;
  let endBannerTimer = 0;
  let resumeTimer = 0;
  let pendingResultFn = null;
  // Sample-accurate Web Audio API Live Song Engine (zero HTMLAudio jitter, zero chart twitching!)
  const songBuffers = new Map();
  const songLoadingPromises = new Map();
  let songSourceNode = null;
  let songGainNode = null;
  let songClockActive = false;
  let songClockZeroCtx = 0;
  let songStartSeq = 0;
  const liveSongAudio = new Audio();
  liveSongAudio.preload = 'auto';
  liveSongAudio.setAttribute('playsinline', '');
  let liveSongPrimedUrl = '';
  let songAudioEl = null;
  let songAudioTimer = 0;

  // A decoded song is ~40-60 MB of float PCM. Keep only the one about to be played so an older iPad's
  // WebContent process is not killed for memory (which shows up as a blank/black WKWebView).
  function evictSongBuffersExcept(keepUrl) {
    const playingBuf = songSourceNode?.buffer || null;
    for (const [key, buf] of [...songBuffers.entries()]) {
      if (key !== keepUrl && buf !== playingBuf) songBuffers.delete(key);
    }
  }

  function preloadSongBuffer(url) {
    if (!url) return Promise.resolve(null);
    if (songBuffers.has(url)) return Promise.resolve(songBuffers.get(url));
    if (songLoadingPromises.has(url)) return songLoadingPromises.get(url);
    const ctx = ensureSeContext();
    if (!ctx) return Promise.resolve(null);
    evictSongBuffersExcept(url);
    const prom = fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((arr) => (arr ? ctx.decodeAudioData(arr) : null))
      .then((buf) => {
        if (buf) songBuffers.set(url, buf);
        songLoadingPromises.delete(url);
        return buf || null;
      })
      .catch(() => {
        songLoadingPromises.delete(url);
        return null;
      });
    songLoadingPromises.set(url, prom);
    return prom;
  }

  function startHtmlSongFallback(url, seq) {
    if (seq !== songStartSeq || !running || paused || !audioState.enabled) return;
    const audio = liveSongAudio;
    if (liveSongPrimedUrl !== url) {
      audio.src = url;
      audio.load();
      liveSongPrimedUrl = url;
    }
    audio.muted = false;
    audio.volume = 0.82;
    songAudioEl = audio;
    const curElapsed = performance.now() - startedAt;
    const audioPosSec = (curElapsed - activeAudioLeadInMs) / 1000;
    if (audioPosSec >= 0) {
      try { audio.currentTime = audioPosSec; } catch {}
      void audio.play().catch(() => {});
    } else {
      songAudioTimer = window.setTimeout(() => {
        if (seq === songStartSeq && running && !paused && songAudioEl === audio) {
          try { audio.currentTime = 0; } catch {}
          void audio.play().catch(() => {});
        }
      }, Math.max(0, -audioPosSec * 1000));
    }
  }

  function startLiveSongAt(elapsedMs) {
    stopSongAudio();
    if (!songData.audioUrl || !audioState.enabled) return;
    const url = songData.audioUrl;
    const seq = ++songStartSeq;
    const ctx = ensureSeContext();
    let resumeWaits = 0;
    const launchBuffer = (buf) => {
      if (seq !== songStartSeq || !running || paused || !audioState.enabled || !ctx) return;
      if (ctx.state !== 'running') {
        // Scheduling on a suspended/interrupted context anchors the song clock to a frozen currentTime:
        // the audio would start late while the chart keeps moving. Wait for the resume first.
        if (resumeWaits < 6) {
          resumeWaits += 1;
          const retry = () => launchBuffer(buf);
          void ctx.resume().then(retry, () => window.setTimeout(retry, 120));
          return;
        }
        startHtmlSongFallback(url, seq);
        return;
      }
      const curElapsed = liveClock ? liveClock.musicMs : (performance.now() - startedAt);
      const audioPosSec = (curElapsed - activeAudioLeadInMs) / 1000;
      if (audioPosSec >= buf.duration - 0.05) return;
      try {
        const src = ctx.createBufferSource();
        const gain = ctx.createGain();
        src.buffer = buf;
        gain.gain.value = 0.82;
        src.connect(gain);
        gain.connect(ctx.destination);
        const nowCtx = ctx.currentTime;
        if (audioPosSec >= 0) {
          src.start(nowCtx, audioPosSec);
          songClockZeroCtx = nowCtx - curElapsed / 1000;
        } else {
          const delaySec = Math.max(0, -audioPosSec);
          src.start(nowCtx + delaySec, 0);
          songClockZeroCtx = nowCtx + delaySec - activeAudioLeadInMs / 1000;
        }
        songSourceNode = src;
        songGainNode = gain;
        songClockActive = true;
      } catch {
        startHtmlSongFallback(url, seq);
      }
    };

    const cached = songBuffers.get(url);
    if (cached && ctx) {
      launchBuffer(cached);
      return;
    }
    if (ctx) {
      void preloadSongBuffer(url).then((buf) => {
        if (buf) {
          launchBuffer(buf);
        } else {
          startHtmlSongFallback(url, seq);
        }
      });
    } else {
      startHtmlSongFallback(url, seq);
    }
  }

  function primeLiveSongAudio() {
    const ctx = ensureSeContext();
    if (ctx && ctx.state !== 'running') {
      void ctx.resume().then(() => kickSilentAudioBuffer(ctx)).catch(() => {});
    }
    if (songData.audioUrl && audioState.enabled) {
      const url = songData.audioUrl;
      void preloadSongBuffer(url);
      // Synchronously prime HTMLAudio inside the Play tap so iOS WebKit grants playback even if decodeAudioData falls back
      if (!running) {
        try {
          if (liveSongPrimedUrl !== url) {
            liveSongAudio.src = url;
            liveSongAudio.load();
            liveSongPrimedUrl = url;
          }
          liveSongAudio.muted = true;
          const p = liveSongAudio.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (!running) {
                liveSongAudio.pause();
                liveSongAudio.currentTime = 0;
              }
              liveSongAudio.muted = false;
            }).catch(() => { liveSongAudio.muted = false; });
          } else {
            liveSongAudio.pause();
            liveSongAudio.muted = false;
          }
        } catch {}
      }
    }
  }
  let running = false;
  let paused = false;
  let pausedAt = 0;
  let startedAt = 0;
  let audioContext;
  let soundEnabled = true;
  let nextBeat = 0;
  let judgement = '';
  let judgementExpiresAt = 0;
  let gainTimer = 0;
  let score = 0;
  let totalJudgements = 1;
  let baseNoteUnit = 0;
  let unitRemainder = 0;
  let resolvedUnits = 0;
  let chartLastMoment = 0;
  let activeAudioLeadInMs = 0;
  let activeNoteCursor = 0;
  let activeBarCursor = 0;
  let activeGuideCursor = 0;
  let life = 1000;
  let maxLife = 1000;
  let combo = 0;
  let bestCombo = 0;
  let hitCount = 0;
  let judgeCounts = { PERFECT: 0, GREAT: 0, GOOD: 0, BAD: 0, MISS: 0 };
  let timingCounts = { fast: 0, late: 0 };

  function nextNotePoints(label) {
    const full = baseNoteUnit + (resolvedUnits < unitRemainder ? 1 : 0);
    resolvedUnits += 1;
    if (label === 'PERFECT') return full;
    if (label === 'GREAT') return Math.round(full * 0.8);
    if (label === 'GOOD') return Math.round(full * 0.5);
    return 0;
  }

  function saveLiveSettings() {
    try { localStorage.setItem(liveSettingsKey, JSON.stringify(liveSettings)); } catch {}
  }

  function applyLiveSettings() {
    // Exact OpenSekai / Project SEKAI speed curve (LiveConfig.NoteDisplayOffsetTimeFor)
    timing.lead = Math.round(OSE ? OSE.noteDisplayOffsetTimeMs(liveSettings.speed) : (5507 / liveSettings.speed));
    // Invisible soft-edge top clip mask for Upper Hidden (no black box blocking lane/jacket!)
    const yTopPct = 64 / 560 * 100;
    const yJudgePct = 411.4 / 560 * 100;
    const maskTop = yTopPct + (yJudgePct - yTopPct) * (liveSettings.cover / 100);
    canvasClipTopPct = maskTop;
    if (laneSvg) laneSvg.style.opacity = String(liveSettings.laneAlpha / 100);
    if (rhythmScreen) {
      const dim = Math.max(0.05, Math.min(0.92, 1 - liveSettings.bgBright / 100));
      rhythmScreen.style.setProperty('--live-bg-dim', dim.toFixed(2));
    }

    const speedStr = liveSettings.speed.toFixed(1);
    const offsetStr = `${liveSettings.offset > 0 ? '+' : ''}${liveSettings.offset} ms`;
    const coverStr = `${liveSettings.cover}%`;
    if ($('val-speed')) $('val-speed').textContent = speedStr;
    if ($('val-offset')) $('val-offset').textContent = offsetStr;
    if ($('val-cover')) $('val-cover').textContent = coverStr;
    if ($('val-hold-alpha')) $('val-hold-alpha').textContent = `${liveSettings.holdAlpha}%`;
    if ($('val-bg-bright')) $('val-bg-bright').textContent = `${liveSettings.bgBright}%`;
    if ($('val-lane-alpha')) $('val-lane-alpha').textContent = `${liveSettings.laneAlpha}%`;
    if ($('ps-preview-cover')) $('ps-preview-cover').style.height = `${Math.round(liveSettings.cover * 0.72)}%`;
    if ($('ps-preview-cap')) $('ps-preview-cap').textContent = `流速 ${speedStr} · 上隐 ${coverStr}`;
    if ($('ready-settings-chip')) {
      const signedOffset = liveSettings.offset > 0 ? `+${liveSettings.offset}` : String(liveSettings.offset);
      $('ready-settings-chip').textContent = `流速 ${speedStr} 延迟 ${signedOffset}`;
    }

    for (const pair of document.querySelectorAll('[data-toggle-key]')) {
      const key = pair.dataset.toggleKey;
      const curVal = String(Boolean(liveSettings[key]));
      for (const btn of pair.querySelectorAll('.ps-radio')) {
        btn.classList.toggle('is-checked', btn.dataset.val === curVal);
      }
    }
  }

  function closeSettingsModal() {
    if (!settingsDialog) return;
    if (typeof settingsDialog.close === 'function') {
      if (settingsDialog.open) settingsDialog.close();
    } else {
      settingsDialog.hidden = true;
    }
    if (running && paused && !pauseIsOpen()) openPause();
  }

  function settingsIsOpen() {
    if (!settingsDialog) return false;
    return typeof settingsDialog.close === 'function' ? settingsDialog.open : !settingsDialog.hidden;
  }

  function openSettingsModal() {
    applyLiveSettings();
    if (!settingsDialog) return;
    settingsDialog.hidden = false;
    if (typeof settingsDialog.showModal === 'function' && !settingsDialog.open) settingsDialog.showModal();
    blurDialogFocus(settingsDialog);
  }

  function closeImportModal() {
    if (!importDialog) return;
    if (typeof importDialog.close === 'function') {
      if (importDialog.open) importDialog.close();
    } else {
      importDialog.hidden = true;
    }
  }

  function importIsOpen() {
    if (!importDialog) return false;
    return typeof importDialog.close === 'function' ? importDialog.open : !importDialog.hidden;
  }

  function openImportModal() {
    renderSongSelect();
    if (!importDialog) return;
    importDialog.hidden = false;
    if (typeof importDialog.showModal === 'function' && !importDialog.open) importDialog.showModal();
    blurDialogFocus(importDialog);
  }

  function renderPaddedDigits(el, value, digits) {
    if (!el) return;
    const str = String(Math.max(0, Math.floor(value))).padStart(digits, '0');
    const firstNonZero = str.search(/[1-9]/);
    const leadCount = firstNonZero === -1 ? digits - 1 : firstNonZero;
    const lead = str.slice(0, leadCount);
    const body = str.slice(leadCount);
    el.replaceChildren();
    if (lead) {
      const span = document.createElement('span');
      span.className = 'dim-zero';
      span.textContent = lead;
      el.append(span);
    }
    el.append(document.createTextNode(body));
  }

  function computeFinishStatus(finalLife, totalJudgeCount, counts) {
    if (finalLife <= 0) return 'finish';
    if (totalJudgeCount > 0 && counts.PERFECT === totalJudgeCount) return 'ap';
    if (totalJudgeCount > 0 && counts.GOOD === 0 && (counts.BAD || 0) === 0 && counts.MISS === 0) return 'fc';
    return 'clear';
  }

  // 'F' (boss-fail placeholder) must rank below every real grade, otherwise the first real
  // clear after a YOUNITHM fail could never replace the stored 'F'.
  const RANK_ORDER = { '': 0, F: 0, D: 1, C: 2, B: 3, A: 4, S: 5, SS: 6 };
  const STATUS_ORDER = { none: 0, finish: 1, clear: 2, fc: 3, ap: 4 };

  // Commit the run (records, unlocks, boss state) the moment the chart ends, so leaving during the
  // end banner (back key, app switch, process kill) can no longer drop an AP/FC or an unlock.
  function commitLiveResult(finalScore, finalBestCombo, totalJudgeCount, finalLife, counts, tCounts) {
    const diff = getActiveDiff();
    const intScore = Math.max(0, Math.min(1000000, Math.round(finalScore)));
    const rank = calcScoreRank(intScore);
    const finishStatus = computeFinishStatus(finalLife, totalJudgeCount, counts);
    const prevRec = getSongRecord(songData.id, diff.id) || { hiScore: 0, rank: '', status: 'none' };
    const prevHi = prevRec.hiScore || 0;
    const spectatorOnly = Boolean((autoLiveRun || diff.imported) && isPostRelease());
    const isNewRecord = !spectatorOnly && intScore > prevHi && intScore > 0;
    if (!spectatorOnly) {
      setSongRecord(songData.id, diff.id, {
        hiScore: Math.max(prevHi, intScore),
        rank: (RANK_ORDER[rank] ?? 0) >= (RANK_ORDER[prevRec.rank || ''] ?? 0) ? rank : prevRec.rank,
        status: (STATUS_ORDER[finishStatus] ?? 0) >= (STATUS_ORDER[prevRec.status || 'none'] ?? 0) ? finishStatus : prevRec.status,
      });
      saveSongRecords();
    }

    // Progressive Difficulty & Episode 2 Unlocks (disabled in post-release AUTO spectator mode)
    const newlyUnlocked = [];
    if (!spectatorOnly) {
      if (songData.id === 'you_and_aizu' && diff.id === 'hard' && finishStatus === 'ap' && !unlockState.hopeUnlocked) {
        unlockState.hopeUnlocked = true;
        newlyUnlocked.push('HOPE V 难度');
      }
      if (songData.id === 'you_and_aizu' && diff.id === 'expert' && ((counts.BAD || 0) + (counts.MISS || 0)) <= 10 && !unlockState.adieuUnlocked) {
        unlockState.adieuUnlocked = true;
        newlyUnlocked.push('ADIEU VII 难度');
      }
      if (songData.id === 'you_and_aizu' && diff.id === 'master' && intScore >= 970000 && !unlockState.ep2Unlocked) {
        unlockState.ep2Unlocked = true;
        newlyUnlocked.push('第2话 解锁条件');
      }
      if (newlyUnlocked.length) {
        saveUnlockState();
        syncStorySelectUi();
      }
    }

    // Boss Unlock / Clear progression hooks (disabled in post-release AUTO spectator mode)
    const earnedBossUnlock = !spectatorOnly && Boolean(
      songData.id === 'you_and_aizu'
      && diff.id === 'master'
      && (finishStatus === 'fc' || finishStatus === 'ap')
      && !bossState.younithmUnlocked
    );
    if (earnedBossUnlock) {
      // Persist the earned unlock immediately; the cutscene itself plays when the player leaves the result.
      bossState.unlockPending = true;
      saveBossState();
    }
    pendingBossUnlock = Boolean(bossState.unlockPending && !bossState.younithmUnlocked);
    // Render the unlock soundtrack while the end banner / result are on screen.
    if (pendingBossUnlock && audioState.enabled) void window.FinaleCutscene?.prepare?.('unlock');
    if (!spectatorOnly && songData.id === 'younithm' && finishStatus !== 'finish') {
      bossState.younithmCleared = true;
      saveBossState();
    }

    return {
      intScore, rank, finishStatus, prevHi, isNewRecord, spectatorOnly, newlyUnlocked,
      finalBestCombo, counts, tCounts,
    };
  }

  function renderLiveResult(result) {
    const diff = getActiveDiff();
    const {
      intScore, rank, finishStatus, prevHi, isNewRecord, spectatorOnly, newlyUnlocked,
      finalBestCombo, counts, tCounts,
    } = result;
    const gaugePct = calcGaugePct(intScore);

    if ($('result-jacket-img')) {
      $('result-jacket-img').src = songData.jacket;
      $('result-jacket-img').style.borderColor = diff.color;
    }
    if ($('result-song-name')) $('result-song-name').textContent = songData.title;
    const diffPill = $('result-diff-pill');
    if (diffPill) {
      diffPill.textContent = diff.label;
      diffPill.className = `result-diff-pill diff-${diff.id}`;
    }
    if ($('result-lv-pill')) $('result-lv-pill').textContent = `歌曲等级 ${diff.level}`;

    const unlockBanner = $('result-unlock-banner');
    if (unlockBanner) {
      if (spectatorOnly) {
        unlockBanner.textContent = autoLiveRun ? 'AUTO 观赏模式 · 不计入记录' : '导入谱面 · 不计入记录';
        unlockBanner.hidden = false;
      } else if (newlyUnlocked.length) {
        unlockBanner.textContent = `✦ 已解锁：${newlyUnlocked.join(' / ')} ✦`;
        unlockBanner.hidden = false;
      } else {
        unlockBanner.hidden = true;
      }
    }

    const resultRank = isBossChallengeActive() ? 'F' : rank;
    applyRankVisual(resultRank, clearRankImg, clearRankSs, null, clearRankF);
    if (clearGaugeFill) clearGaugeFill.style.width = `${gaugePct.toFixed(1)}%`;

    renderPaddedDigits($('result-score-digits'), intScore, 7);
    renderPaddedDigits($('result-hiscore-digits'), prevHi, 7);
    if ($('result-new-record')) $('result-new-record').hidden = !isNewRecord;

    renderPaddedDigits($('res-perfect'), counts.PERFECT, 4);
    renderPaddedDigits($('res-great'), counts.GREAT, 4);
    renderPaddedDigits($('res-good'), counts.GOOD, 4);
    renderPaddedDigits($('res-bad'), counts.BAD || 0, 4);
    renderPaddedDigits($('res-miss'), counts.MISS, 4);

    if ($('res-combo')) $('res-combo').textContent = String(finalBestCombo);
    const fcTag = $('result-fc-tag');
    if (fcTag) {
      fcTag.hidden = false;
      fcTag.className = `result-fc-tag is-${finishStatus}`;
      fcTag.textContent = finishStatus === 'ap' ? '✦ALL PERFECT!!✦'
        : finishStatus === 'fc' ? '✦FULL COMBO!✦'
        : finishStatus === 'clear' ? 'LIVE CLEAR'
        : 'LIVE FINISH';
    }

    if ($('res-late')) $('res-late').textContent = String(tCounts.late);
    if ($('res-fast')) $('res-fast').textContent = String(tCounts.fast);
    const totalFL = tCounts.late + tCounts.fast;
    const latePct = totalFL === 0 ? 50 : Math.min(84, Math.max(16, (tCounts.late / totalFL) * 100));
    if ($('res-late-bar')) $('res-late-bar').style.width = `${latePct.toFixed(1)}%`;
    if ($('res-fast-bar')) $('res-fast-bar').style.width = `${(100 - latePct).toFixed(1)}%`;

    if (endBanner) endBanner.hidden = true;
    if (startOverlay) startOverlay.hidden = true;
    if (clearScreen) clearScreen.hidden = false;
    if (rhythmScreen) rhythmScreen.dataset.livePhase = 'result';

    syncAutoLiveUi();
    syncGlitchTicker();
    applyGlitchTexts();
  }

  function triggerBossFail() {
    const diff = getActiveDiff();
    const intScore = Math.max(0, Math.min(1000000, Math.round(score)));
    const prevRec = getSongRecord('younithm', diff.id) || { hiScore: 0, rank: '', status: 'none' };
    const statusOrder = { none: 0, finish: 1, clear: 2, fc: 3, ap: 4 };
    setSongRecord('younithm', diff.id, {
      hiScore: Math.max(prevRec.hiScore || 0, intScore),
      rank: bossState.younithmCleared ? (prevRec.rank || calcScoreRank(intScore)) : 'F',
      status: statusOrder.finish >= statusOrder[prevRec.status || 'none'] ? 'finish' : prevRec.status,
    });
    saveSongRecords();

    bossState.younithmUnlocked = true;
    bossState.unlockPending = false;
    saveBossState();
    stopRhythm();

    playCutscene('failed', () => {
      if (!bossState.failSeen) {
        bossState.failSeen = true;
        saveBossState();
      }
      selectSong('younithm');
      setSongSelectMode('select');
      show('songselect');
    }, { skippable: bossState.failSeen });
  }

  // ADIEU FC/AP -> unlock cutscene -> forced YOUNITHM entry. Every way out of the result screen
  // (继续 / 再来一次 / back key) and a pending unlock left by an app kill all funnel through here.
  function runBossUnlockSequence() {
    pendingBossUnlock = false;
    stopRhythm();
    autoLiveEnabled = false;
    // Keep bossState.unlockPending=true & bossState.younithmUnlocked=false during the first-time cutscene
    // so an app kill/reload mid-cutscene replays the unlock sequence and forced first live cleanly.
    selectSong('younithm', true);
    populateIntroOverlay();
    const bossSong = songCatalog.younithm;
    if (bossSong?.audioUrl && audioState.enabled) {
      evictSongBuffersExcept(bossSong.audioUrl);
      void preloadSongBuffer(bossSong.audioUrl);
    }
    playCutscene('unlock', () => {
      bossState.younithmUnlocked = true;
      bossState.unlockPending = false;
      saveBossState();
      selectSong('younithm');
      primeLiveSongAudio();
      triggerWhiteFlash();
      show('rhythm'); // also (re)launches the intro when we are already on the rhythm screen
    });
  }

  function checkBossLifeFail() {
    if (running && isBossChallengeActive() && life <= 0) {
      triggerBossFail();
      return true;
    }
    return false;
  }

  applyLiveSettings();

  // OpenSekai center-lane coverage test: laneStart=lane, laneEnd=lane+w-1, widened by offset (1.25 / 1.5)
  function isSpanPressed(lane, w = 1, offset = JUDGE_LANE_OFFSET_LONG) {
    const laneStart = lane;
    const laneEnd = lane + Math.max(1, w) - 1;
    const minC = laneStart - offset;
    const maxC = laneEnd + offset;
    for (const pt of activeTouches12k.values()) {
      const cLane = pt.centerLane != null ? pt.centerLane : (pt.lane - 0.5);
      if (cLane >= minC && cLane <= maxC) return true;
    }
    for (const c of heldKeys) {
      // 4K key column c covers lanes [c*3 .. c*3+2], center = c*3 + 1.0
      const kMin = c * 3;
      const kMax = c * 3 + 2;
      if (kMax >= minC && kMin <= maxC) return true;
    }
    for (const z of heldKeys12k) {
      const zMin = z * 2;
      const zMax = z * 2 + 1;
      if (zMax >= minC && zMin <= maxC) return true;
    }
    return false;
  }

  function triggerLaneFlash(lane, critical, w = 1) {
    // Pure Canvas lane flash (zero DOM/SVG reflow!)
    const now = performance.now();
    if (fxLaneFlashes.length > 24) fxLaneFlashes.shift();
    fxLaneFlashes.push({ lane, w, critical: Boolean(critical), start: now, dur: 210 });
  }

  function triggerWhiteFlash() {
    if (!whiteFlashEl) return;
    whiteFlashEl.classList.remove('is-flashing');
    void whiteFlashEl.offsetWidth;
    whiteFlashEl.classList.add('is-flashing');
  }

  let lastRenderedScore = -1;
  let lastRenderedCombo = -1;
  let lastRenderedLife = -1;
  let lastRenderedRank = '';

  function rhythmValues(lastGain = 0, comboBumped = false) {
    if (score !== lastRenderedScore) {
      lastRenderedScore = score;
      $('rhythm-score').textContent = String(score).padStart(7, '0');
      const pct = calcGaugePct(score);
      if (scoreFill) scoreFill.style.width = `${pct.toFixed(1)}%`;
      const rank = isBossChallengeActive() ? 'F' : calcScoreRank(score);
      if (rank !== lastRenderedRank) {
        lastRenderedRank = rank;
        applyRankVisual(rank, rankImg, rankSs, null, rankF);
      }
    }
    if (combo !== lastRenderedCombo) {
      lastRenderedCombo = combo;
      const comboEl = $('rhythm-combo');
      if (comboEl) {
        comboEl.textContent = String(combo);
        const stillAp = combo > 0 && judgeCounts.GREAT === 0 && judgeCounts.GOOD === 0 && judgeCounts.BAD === 0 && judgeCounts.MISS === 0;
        comboEl.classList.toggle('is-ap-glow', stillAp);
      }
      if (comboWrap) comboWrap.dataset.hasCombo = String(combo > 0);
    }
    if (life !== lastRenderedLife) {
      lastRenderedLife = life;
      if (lifeNumEl) lifeNumEl.textContent = String(life);
      if (lifeFillEl) {
        const lifePct = (life / Math.max(1, maxLife)) * 100;
        lifeFillEl.style.width = `${Math.max(0, Math.min(100, lifePct))}%`;
        const wantSrc = life <= maxLife * 0.25 ? 'pjsk/live/bar_life_rd.png' : 'pjsk/live/bar_life_gn.png';
        if (!lifeFillEl.src.endsWith(wantSrc)) lifeFillEl.src = wantSrc;
      }
    }
    if (lastGain > 0 && scoreGainEl) {
      scoreGainEl.textContent = `+${lastGain}`;
      scoreGainEl.classList.add('show');
      window.clearTimeout(gainTimer);
      gainTimer = window.setTimeout(() => scoreGainEl.classList.remove('show'), 420);
    }
  }

  function spawnTapBurst(lane, critical, subtle = false, w = 1) {
    const now = performance.now();
    const cx = 50 + ((lane + w * 0.5) / activeLaneCount - 0.5) * laneGeo.wJudge;
    if (fxBursts.length > 28) fxBursts.shift();
    fxBursts.push({ cx, cy: laneGeo.yJudge, start: now, dur: 250, critical: Boolean(critical), subtle });

    if (!subtle) {
      if (fxRings.length > 20) fxRings.shift();
      fxRings.push({ cx, cy: laneGeo.yJudge, start: now, dur: 270, critical: Boolean(critical) });
      triggerLaneFlash(lane, critical, w);
    }

    const sparkCount = subtle ? 2 : 5;
    for (let k = 0; k < sparkCount; k += 1) {
      if (fxSparks.length >= 56) fxSparks.shift();
      fxSparks.push({
        cx: cx + (Math.random() - 0.5) * 6,
        cy: laneGeo.yJudge,
        dx: (Math.random() - 0.5) * 7.5,
        dy: -(5.5 + Math.random() * 11),
        start: now,
        dur: 360,
        critical: Boolean(critical),
      });
    }
  }

  // The metronome shares the one Web Audio context with SE and the live song. A second AudioContext
  // costs an extra hardware stream on iOS and gets its own 'interrupted' state to recover from.
  function synthOn() {
    if (!soundEnabled) return;
    audioContext = ensureSeContext();
  }

  function tone(pitch = 464, volume = 0.08) {
    if (!audioState.enabled || !soundEnabled || !audioContext || audioContext !== seCtx || audioContext.state !== 'running') return;
    const start = audioContext.currentTime;
    const osc = audioContext.createOscillator();
    const gain = audioContext.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch, start);
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.09);
    osc.connect(gain);
    gain.connect(audioContext.destination);
    osc.addEventListener('ended', () => {
      osc.disconnect();
      gain.disconnect();
    });
    osc.start(start);
    osc.stop(start + 0.1);
  }

  function setPadState() {
    for (let z = 0; z < 6; z += 1) {
      const zMin = z * 2;
      const zMax = zMin + 2;
      let lit = heldKeys12k.has(z);
      if (!lit) {
        for (const c of heldKeys) {
          if (c * 3 + 3 > zMin && c * 3 < zMax) { lit = true; break; }
        }
      }
      if (!lit) {
        for (const pt of activeTouches12k.values()) {
          if (pt.lane >= zMin - 0.2 && pt.lane <= zMax + 0.2) { lit = true; break; }
        }
      }
      lanes12k[z]?.classList.toggle('is-lit', lit);
    }
  }

  function clearJudgeSprite() {
    if (judgeImg) judgeImg.hidden = true;
    if (timingImg) timingImg.hidden = true;
  }

  function closePauseModal() {
    if (!pauseDialog) return;
    if (typeof pauseDialog.close === 'function') {
      if (pauseDialog.open) pauseDialog.close();
    } else {
      pauseDialog.hidden = true;
    }
  }

  function pauseIsOpen() {
    if (!pauseDialog) return false;
    return typeof pauseDialog.close === 'function' ? pauseDialog.open : !pauseDialog.hidden;
  }

  function openPause() {
    if (running && !paused) {
      paused = true;
      pausedAt = performance.now();
      cancelAnimationFrame(frameId);
      frameId = 0;
      if (mmwAutoScaler) mmwAutoScaler.pause();
      stopSongAudio();
    }
    if (pauseDialog) {
      pauseDialog.hidden = false;
      if (typeof pauseDialog.showModal === 'function' && !pauseDialog.open) pauseDialog.showModal();
      blurDialogFocus(pauseDialog);
    }
  }

  function closeRetryModal() {
    if (!retryDialog) return;
    if (typeof retryDialog.close === 'function') {
      if (retryDialog.open) retryDialog.close();
    } else {
      retryDialog.hidden = true;
    }
  }

  function retryIsOpen() {
    if (!retryDialog) return false;
    return typeof retryDialog.close === 'function' ? retryDialog.open : !retryDialog.hidden;
  }

  function openRetryModal() {
    closePauseModal();
    if (!retryDialog) return;
    retryDialog.hidden = false;
    if (typeof retryDialog.showModal === 'function' && !retryDialog.open) retryDialog.showModal();
    blurDialogFocus(retryDialog);
  }

  function cancelResumeCountdown() {
    window.clearTimeout(resumeTimer);
    resumeTimer = 0;
    if (resumeCountdownEl) resumeCountdownEl.hidden = true;
  }

  function finishResumeNow() {
    cancelResumeCountdown();
    if (running && paused) {
      const nowPerf = performance.now();
      startedAt += nowPerf - pausedAt;
      if (liveClock) {
        liveClock.lastPerfMs = nowPerf;
        liveClock.rateScale = 1;
        liveClock.waitRemainingMs = 0;
        liveClock.drift.reset();
      }
      pendingTouchEvents.length = 0;
      if (mmwAutoScaler) mmwAutoScaler.pause();
      paused = false;
      startLiveSongAt(liveClock ? liveClock.musicMs : (nowPerf - startedAt));
      frameId = requestAnimationFrame(drawRhythm);
    }
  }

  function resumeFromPause() {
    closeRetryModal();
    closePauseModal();
    if (!running || !paused) return;
    if (!resumeCountdownEl) {
      finishResumeNow();
      return;
    }
    let count = 3;
    const tick = () => {
      if (!running || !paused || screen !== 'rhythm') {
        cancelResumeCountdown();
        return;
      }
      if (count <= 0) {
        finishResumeNow();
        return;
      }
      resumeCountdownEl.textContent = String(count);
      resumeCountdownEl.hidden = false;
      resumeCountdownEl.style.animation = 'none';
      void resumeCountdownEl.offsetWidth;
      resumeCountdownEl.style.animation = '';
      if (soundEnabled) playSe('countdown', 0.55);
      count -= 1;
      resumeTimer = window.setTimeout(tick, 550);
    };
    tick();
  }

  let introPausedInBg = false;

  function clearIntroTimers() {
    window.clearTimeout(introTimer);
    window.clearTimeout(introFadeTimer);
    window.clearTimeout(endBannerTimer);
    cancelResumeCountdown();
    introTimer = 0;
    introFadeTimer = 0;
    endBannerTimer = 0;
    introPausedInBg = false;
    pendingResultFn = null;
  }

  function stopSongAudio() {
    songStartSeq += 1;
    songClockActive = false;
    window.clearTimeout(songAudioTimer);
    songAudioTimer = 0;
    if (songSourceNode) {
      try { songSourceNode.stop(); } catch {}
      try { songSourceNode.disconnect(); } catch {}
      songSourceNode = null;
    }
    if (songGainNode) {
      try { songGainNode.disconnect(); } catch {}
      songGainNode = null;
    }
    if (songAudioEl) {
      songAudioEl.pause();
      songAudioEl.currentTime = 0;
      songAudioEl = null;
    }
  }

  function stopRhythm() {
    clearIntroTimers();
    stopSongAudio();
    running = false;
    paused = false;
    closeRetryModal();
    closePauseModal();
    cancelAnimationFrame(frameId);
    frameId = 0;
    notes.splice(0);
    guides.splice(0);
    syncBars.splice(0);
    fxBursts.length = 0;
    fxRings.length = 0;
    fxSparks.length = 0;
    fxLaneFlashes.length = 0;
    if (rhythmCtx) rhythmCtx.clearRect(0, 0, canvasW, canvasH);
    clearJudgeSprite();
    if (endBanner) endBanner.hidden = true;
    if (clearScreen) clearScreen.hidden = true;
    if ($('live-auto-badge')) $('live-auto-badge').hidden = true;
    if (startOverlay) {
      startOverlay.hidden = false;
      startOverlay.classList.remove('is-fading');
    }
    if (rhythmScreen) rhythmScreen.dataset.livePhase = 'intro';
    noteField.dataset.active = 'false';
    heldKeys.clear();
    heldKeys12k.clear();
    pointerLanes.clear();
    activeTouches12k.clear();
    pendingTouchEvents.length = 0;
    judgedTouchTimes.clear();
    if (liveClock) liveClock.reset(performance.now());
    if (mmwAutoScaler) mmwAutoScaler.pause();
    setPadState();
  }

  function populateIntroOverlay() {
    const diff = getActiveDiff();
    if ($('intro-watermark-img')) $('intro-watermark-img').src = songData.jacket;
    if ($('intro-jacket-img')) $('intro-jacket-img').src = songData.jacket;
    if ($('stage-bg-jacket')) $('stage-bg-jacket').src = songData.jacket;
    if ($('stage-bg-reflect')) $('stage-bg-reflect').src = songData.jacket;
    const box = $('intro-jacket-box');
    if (box) box.className = `intro-jacket diff-${diff.id}`;
    if ($('intro-diff-label')) $('intro-diff-label').textContent = diff.label;
    const tagEl = $('intro-song-tag');
    if (tagEl) {
      if (songData.tag) {
        tagEl.textContent = songData.tag;
        tagEl.hidden = false;
      } else {
        tagEl.hidden = true;
      }
    }
    if ($('intro-song-title')) $('intro-song-title').textContent = songData.title;
    if ($('intro-song-credits')) {
      $('intro-song-credits').textContent = songData.creditsLine1 || `作词：${songData.artist}　作曲：${songData.artist}　编曲：${songData.artist}`;
    }
    if ($('intro-song-vocal')) {
      const baseVocal = songData.creditsLine2 || `演唱：${songData.vocal}`;
      const charterSuffix = (songData.showCharterInIntro && diff.creator) ? `　谱师：${diff.creator}` : '';
      $('intro-song-vocal').textContent = `${baseVocal}${charterSuffix}`;
    }
    syncAutoLiveUi();
    syncGlitchTicker();
    applyGlitchTexts();
  }

  function scheduleIntroFinish(delayMs = 2350) {
    window.clearTimeout(introTimer);
    window.clearTimeout(introFadeTimer);
    introTimer = 0;
    introFadeTimer = 0;
    if (document.hidden) {
      introPausedInBg = true;
      return;
    }
    introPausedInBg = false;
    introTimer = window.setTimeout(() => {
      introTimer = 0;
      if (screen !== 'rhythm' || running) return;
      if (document.hidden) {
        introPausedInBg = true;
        return;
      }
      startOverlay?.classList.add('is-fading');
      introFadeTimer = window.setTimeout(() => {
        introFadeTimer = 0;
        if (screen !== 'rhythm' || running) return;
        if (document.hidden) {
          startOverlay?.classList.remove('is-fading');
          introPausedInBg = true;
          return;
        }
        beginRhythm();
      }, 420);
    }, delayMs);
  }

  function launchLiveWithIntro() {
    stopRhythm();
    // The FAILED soundtrack renders on the audio thread during the intro, so a boss fail plays it instantly.
    if (isBossChallengeActive() && audioState.enabled) void window.FinaleCutscene?.prepare?.('failed');
    populateIntroOverlay();
    score = 0;
    maxLife = getCurrentMaxLife();
    life = maxLife;
    combo = 0;
    rhythmValues();
    if (clearScreen) clearScreen.hidden = true;
    if (endBanner) endBanner.hidden = true;
    if (startOverlay) {
      startOverlay.hidden = false;
      startOverlay.classList.remove('is-fading', 'is-animating');
      void startOverlay.offsetWidth;
      startOverlay.classList.add('is-animating');
    }
    if (rhythmScreen) rhythmScreen.dataset.livePhase = 'intro';
    scheduleIntroFinish(2350);
  }

  // ====== MALODY SV (SCROLL VELOCITY) INTEGRAL ENGINE ======
  let svSegs = [{ t: 0, sv: 1.0, pos: 0 }];
  let hasNegativeSv = false;

  function buildSvSegments(svList) {
    const src = Array.isArray(svList) && svList.length ? svList : [[0, 1.0]];
    const out = [];
    let neg = false;
    let pos = 0;
    for (let i = 0; i < src.length; i += 1) {
      const t = Number(src[i][0]) || 0;
      const sv = Number(src[i][1]);
      const safeSv = Number.isFinite(sv) ? sv : 1.0;
      if (safeSv < 0) neg = true;
      if (i > 0) {
        const prev = out[out.length - 1];
        pos += (t - prev.t) * prev.sv;
      }
      out.push({ t, sv: safeSv, pos });
    }
    svSegs = out;
    hasNegativeSv = neg;
  }

  function scrollPosAt(t) {
    let lo = 0;
    let hi = svSegs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (svSegs[mid].t <= t) lo = mid;
      else hi = mid - 1;
    }
    const seg = svSegs[lo];
    return seg.pos + (t - seg.t) * seg.sv;
  }

  function mirrorFlickDir(dir) {
    if (dir === 'left') return 'right';
    if (dir === 'right') return 'left';
    return dir || '';
  }

  function easeCurve(t, ease) {
    const c = Math.max(0, Math.min(1, t));
    if (ease === 'in') return c * c;
    if (ease === 'out') return 1 - (1 - c) * (1 - c);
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
        return {
          lane: a.lane + (b.lane - a.lane) * u,
          w: a.w + (b.w - a.w) * u,
        };
      }
    }
    return { lane: last.lane, w: last.w };
  }

  function createFlickArrowEl(dir, critical) {
    const wrap = document.createElement('span');
    wrap.className = `pjsk-flick-arrow dir-${dir || 'up'}${critical ? ' is-crit' : ''}`;
    const fill = critical ? '#ffe46b' : '#ff52a8';
    const stroke = '#ffffff';
    wrap.innerHTML = `<svg viewBox="0 0 36 26"><path d="M4 21 L18 5 L32 21 L25 21 L18 13 L11 21 Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/></svg>`;
    return wrap;
  }

  function createTraceBarEl(critical) {
    const bar = document.createElement('span');
    bar.className = `pjsk-trace-bar${critical ? ' is-crit' : ''}`;
    const gem = document.createElement('i');
    gem.className = 'pjsk-trace-gem';
    bar.append(gem);
    return bar;
  }

  function resizeRhythmCanvas() {
    if (!rhythmCanvas || !noteField) return;
    const rect = noteField.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
    const scale = mmwAutoScaler ? mmwAutoScaler.getScale() : 1.0;
    canvasDpr = Math.max(0.75, baseDpr * scale);
    canvasW = Math.round(rect.width * canvasDpr);
    canvasH = Math.round(rect.height * canvasDpr);
    if (rhythmCanvas.width !== canvasW || rhythmCanvas.height !== canvasH) {
      rhythmCanvas.width = canvasW;
      rhythmCanvas.height = canvasH;
    }
  }
  window.addEventListener('resize', () => {
    if (screen === 'rhythm') resizeRhythmCanvas();
  });

  function beginRhythm() {
    stopRhythm();
    applyLiveSettings();
    resizeRhythmCanvas();
    lastRenderedScore = -1;
    lastRenderedCombo = -1;
    lastRenderedLife = -1;
    lastRenderedRank = '';
    const diff = getActiveDiff();
    autoLiveRun = Boolean(autoLiveEnabled && isAutoAllowedForChart(songData.id, diff.id));
    activeLaneCount = 12;
    is12kMode = true;
    timing.beat = diff.beatMs || 333.333;
    buildSvSegments(diff.sv);
    if ($('stage-bg-jacket')) $('stage-bg-jacket').src = songData.jacket;
    if ($('stage-bg-reflect')) $('stage-bg-reflect').src = songData.jacket;
    score = 0;
    maxLife = getCurrentMaxLife();
    life = maxLife;
    combo = 0;
    bestCombo = 0;
    hitCount = 0;
    judgeCounts = { PERFECT: 0, GREAT: 0, GOOD: 0, BAD: 0, MISS: 0 };
    timingCounts = { fast: 0, late: 0 };
    judgement = '';
    judgementExpiresAt = 0;
    nextBeat = timing.beat;
    totalJudgements = 0;

    // Clone chart notes (supports both 4K & 12K with Mirror, SV, Slides, Flicks, Traces)
    const groups = [];
    for (const src of diff.notes) {
      const w = src.w || 1;
      const lane = liveSettings.mirror ? (activeLaneCount - src.lane - w) : src.lane;
      const isHold = Boolean(src.isHold && src.endAt > src.at);
      const pts = isHold
        ? (Array.isArray(src.points) && src.points.length >= 2
          ? src.points.map((p) => ({
              at: p.at,
              pos: scrollPosAt(p.at),
              lane: liveSettings.mirror ? (activeLaneCount - p.lane - p.w) : p.lane,
              w: p.w,
              ease: p.ease || 'linear',
            }))
          : [
              { at: src.at, pos: scrollPosAt(src.at), lane, w, ease: 'linear' },
              { at: src.endAt, pos: scrollPosAt(src.endAt), lane, w, ease: 'linear' },
            ])
        : null;
      const ticks = isHold
        ? buildHoldTickTimes(src.at, src.endAt, timing.beat).map((t) => {
            const sp = samplePathAt(pts, t);
            return {
              at: t,
              pos: scrollPosAt(t),
              lane: sp.lane,
              w: sp.w,
              resolved: false,
              node: null,
            };
          })
        : [];
      const flickDir = liveSettings.mirror ? mirrorFlickDir(src.flick) : (src.flick || '');
      const tailFlickDir = liveSettings.mirror ? mirrorFlickDir(src.tailFlick) : (src.tailFlick || '');
      const tailEndPt = isHold && pts ? pts[pts.length - 1] : { lane, w };
      const flickDistPx = OSE ? OSE.JUDGE_TUNING.flickDistanceCssPx(96) : 3.15;
      const entry = {
        chartOrder: notes.length,
        type: src.type || (isHold ? 'slide' : 'tap'),
        lane,
        w,
        at: src.at,
        pos: scrollPosAt(src.at),
        endAt: isHold ? src.endAt : undefined,
        endPos: isHold ? scrollPosAt(src.endAt) : undefined,
        isHold,
        points: pts,
        segments: (isHold && MMW) ? MMW.compileRibbonSegments(pts, false) : null,
        critical: Boolean(src.critical),
        flick: flickDir,
        flickArmed: false,
        headTrace: Boolean(src.headTrace),
        tailTrace: Boolean(src.tailTrace),
        tailCritical: Boolean(src.tailCritical || src.critical),
        tailFlick: tailFlickDir,
        flickTailJudge: (isHold && tailFlickDir && OSE)
          ? OSE.createFlickTailJudge(tailEndPt.lane, tailEndPt.w || 1, tailFlickDir, src.endAt, flickDistPx)
          : null,
        headState: 'pending', // 'pending' | 'hit' | 'missed'
        holdState: 'scrolling', // OpenSekai LongNote.Body: 'scrolling' | 'input' | 'last' | 'release'
        graceStartedAt: 0,
        holding: false,
        lastHeldAt: 0,
        ticks,
        resolved: false,
        node: null,
        arrowNode: null,
        tailNode: null,
        tailArrowNode: null,
        ribbonNode: null,
        haloNode: null,
        lastSparkAt: 0,
      };
      notes.push(entry);
      totalJudgements += isHold ? (1 + (tailFlickDir ? 1 : 0) + ticks.length) : 1;
      const lastGroup = groups.at(-1);
      if (lastGroup && Math.abs(lastGroup.at - entry.at) <= 14) {
        lastGroup.notes.push(entry);
      } else {
        groups.push({ at: entry.at, pos: entry.pos, notes: [entry] });
      }
    }

    // Clone purely visual 12K Guide ribbons
    for (const g of (diff.guides || [])) {
      if (!Array.isArray(g.points) || g.points.length < 2) continue;
      const pts = g.points.map((p) => ({
        at: p.at,
        pos: scrollPosAt(p.at),
        lane: liveSettings.mirror ? (activeLaneCount - p.lane - p.w) : p.lane,
        w: p.w,
        ease: p.ease || 'linear',
      }));
      guides.push({
        at: g.at,
        endAt: g.endAt,
        pos: scrollPosAt(g.at),
        endPos: scrollPosAt(g.endAt),
        critical: Boolean(g.critical),
        points: pts,
        segments: MMW ? MMW.compileRibbonSegments(pts, true) : null,
        node: null,
      });
    }

    // Exact integer per-note scoring out of 1,000,000
    const N = Math.max(1, totalJudgements);
    baseNoteUnit = Math.floor(1000000 / N);
    unitRemainder = 1000000 - baseNoteUnit * N;
    resolvedUnits = 0;
    chartLastMoment = notes.reduce((mx, n) => Math.max(mx, n.endAt || n.at), 0);
    activeAudioLeadInMs = diff.audioLeadInMs || 0;
    activeNoteCursor = 0;
    activeBarCursor = 0;
    activeGuideCursor = 0;
    if (MMW) {
      MMW.ensureBaked();
      MMW.hydrateLongNoteColors(spriteImgs.longLine);
    }
    if (mmwAutoScaler) {
      mmwAutoScaler.reset();
      resizeRhythmCanvas();
    }

    if (liveSettings.syncLine) {
      for (const grp of groups) {
        if (grp.notes.length > 1) {
          const centers = grp.notes.map((n) => (n.lane + n.w * 0.5) / activeLaneCount);
          const minCenter = Math.min(...centers);
          const maxCenter = Math.max(...centers);
          if (maxCenter - minCenter > 0.02) {
            syncBars.push({ at: grp.at, pos: grp.pos, minCenter, maxCenter, notes: grp.notes, node: null });
          }
        }
      }
    }

    running = true;
    paused = false;
    startedAt = performance.now();
    pendingTouchEvents.length = 0;
    judgedTouchTimes.clear();
    lastInputFrameNow = startedAt;
    if (liveClock) liveClock.reset(startedAt);
    if (startOverlay) {
      startOverlay.hidden = true;
      startOverlay.classList.remove('is-fading');
    }
    if (endBanner) endBanner.hidden = true;
    if (clearScreen) clearScreen.hidden = true;
    if (rhythmScreen) rhythmScreen.dataset.livePhase = 'playing';
    noteField.dataset.active = 'true';
    rhythmValues();
    synthOn();

    // Start sample-accurate Web Audio API song playback (zero jitter!)
    startLiveSongAt(0);

    frameId = requestAnimationFrame(drawRhythm);
  }

  let lastJudgeSprite = '';
  let lastTimingSprite = '';

  function showJudgement(label, now, timingOffset = 0, desc = null) {
    const displayLabel = (autoLiveRun && label === 'PERFECT') ? 'AUTO' : label;
    judgement = displayLabel;
    judgementExpiresAt = now + 520;
    if (judgeImg && judgeSprites[displayLabel]) {
      const want = judgeSprites[displayLabel];
      if (lastJudgeSprite !== want) {
        lastJudgeSprite = want;
        judgeImg.src = want;
      }
      if (judgeImg.hidden) judgeImg.hidden = false;
    }
    if (timingImg) {
      const justHalf = OSE ? OSE.ON_TIME_HALF_MS : 8.333;
      const isFastLate = desc
        ? (desc === 'FAST' || desc === 'LATE')
        : (Math.abs(timingOffset) > justHalf);
      if (!autoLiveRun && liveSettings.showFastLate && (label === 'GREAT' || label === 'GOOD' || label === 'BAD') && isFastLate) {
        const wantT = (desc ? desc === 'FAST' : timingOffset > 0) ? 'pjsk/live/judge_fast.png' : 'pjsk/live/judge_late.png';
        if (lastTimingSprite !== wantT) {
          lastTimingSprite = wantT;
          timingImg.src = wantT;
        }
        if (timingImg.hidden) timingImg.hidden = false;
      } else if (!timingImg.hidden) {
        timingImg.hidden = true;
      }
    }
  }

  // Exact fumen.MP4 & judge_line.png collinear geometry matching SVG viewBox="0 0 1000 560":
  // Vanish: y=31.1 | Top: y=64 (11.4286%), w=68 (6.8%) | Judge: y=411.4 (73.4643%), w=786 (78.6%)
  const laneGeo = {
    yTop: 64 / 560 * 100,
    yJudge: 411.4 / 560 * 100,
    wTop: 6.8,
    wJudge: 78.6,
    r: 68 / 786,
  };
  laneGeo.yVanish = laneGeo.yTop - (laneGeo.yJudge - laneGeo.yTop) * laneGeo.r / (1 - laneGeo.r);
  laneGeo.yVanishSvg = 64 - (411.4 - 64) * laneGeo.r / (1 - laneGeo.r);

  // Exact OpenSekai / Project SEKAI exponential approach projection (LiveConfig.GetNoteViewProgress):
  // linearProgress = 1 - visDelta / timing.lead (0 at top spawn, 1 at judge line)
  // viewProgress = 1.06^((min(p, 2) - 1) * 45), hidden if <= 0.04
  // Zero-allocation projection helper for hot loops (MikuMikuWorld / OpenSekai exponential approach)
  function projectNoteInto(visDelta, out) {
    const linearProgress = 1 - visDelta / Math.max(1, timing.lead);
    const vp = OSE ? OSE.getNoteViewProgress(linearProgress) : Math.pow(laneGeo.r, visDelta / Math.max(1, timing.lead));
    const s = vp <= 0 ? 0 : (vp > 1.12 ? 1.12 : vp);
    out.s = s;
    out.yPct = laneGeo.yVanish + s * (laneGeo.yJudge - laneGeo.yVanish);
    out.trackW = s * laneGeo.wJudge;
    out.visible = vp > 0;
    return out;
  }

  function projectNote(visDelta) {
    const linearProgress = 1 - visDelta / Math.max(1, timing.lead);
    const vp = OSE ? OSE.getNoteViewProgress(linearProgress) : Math.pow(laneGeo.r, visDelta / Math.max(1, timing.lead));
    const s = vp <= 0 ? 0 : Math.min(1.12, vp);
    const yPct = laneGeo.yVanish + s * (laneGeo.yJudge - laneGeo.yVanish);
    const trackW = s * laneGeo.wJudge;
    return { s, yPct, trackW, visible: vp > 0 };
  }

  function buildHoldRibbonPoints(lane, sHead, sTail) {
    const yHead = laneGeo.yVanishSvg + sHead * (411.4 - laneGeo.yVanishSvg);
    const yTail = laneGeo.yVanishSvg + sTail * (411.4 - laneGeo.yVanishSvg);
    const wHead = sHead * 786;
    const wTail = sTail * 786;
    const padH = (wHead / 4) * 0.08;
    const padT = (wTail / 4) * 0.08;
    const xHL = 500 + (lane / 4 - 0.5) * wHead + padH;
    const xHR = 500 + ((lane + 1) / 4 - 0.5) * wHead - padH;
    const xTL = 500 + (lane / 4 - 0.5) * wTail + padT;
    const xTR = 500 + ((lane + 1) / 4 - 0.5) * wTail - padT;
    return `${xTL.toFixed(1)},${yTail.toFixed(1)} ${xTR.toFixed(1)},${yTail.toFixed(1)} ${xHR.toFixed(1)},${yHead.toFixed(1)} ${xHL.toFixed(1)},${yHead.toFixed(1)}`;
  }

  function buildCurvedPathPolygon(points, nowPos, tHead, tTail, steps = 10, padRatio = 0.04) {
    const t0 = Math.min(tHead, tTail);
    const t1 = Math.max(tHead, tTail);
    const leftPts = [];
    const rightPts = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = t0 + (t1 - t0) * (i / steps);
      const vis = Math.max(0, Math.min(timing.lead, scrollPosAt(t) - nowPos));
      const { s } = projectNote(vis);
      const ySvg = laneGeo.yVanishSvg + s * (411.4 - laneGeo.yVanishSvg);
      const trackSvgW = s * 786;
      const sp = samplePathAt(points, t);
      const pad = (trackSvgW / activeLaneCount) * padRatio;
      const xL = 500 + (sp.lane / activeLaneCount - 0.5) * trackSvgW + pad;
      const xR = 500 + ((sp.lane + sp.w) / activeLaneCount - 0.5) * trackSvgW - pad;
      leftPts.push(`${xL.toFixed(1)},${ySvg.toFixed(1)}`);
      rightPts.push(`${xR.toFixed(1)},${ySvg.toFixed(1)}`);
    }
    rightPts.reverse();
    return `${leftPts.join(' ')} ${rightPts.join(' ')}`;
  }

  function cleanupNoteNodes() {
    // No-op in high-FPS Canvas mode (zero per-note DOM elements!)
  }

  function drawCanvasNoteSprite(ctx, img, cxPct, yPct, wPct, hPct, cw, ch) {
    if (!img || !img.complete || !img.naturalWidth) return;
    const w = (wPct / 100) * cw;
    const h = (hPct / 100) * ch;
    const x = (cxPct / 100) * cw - w * 0.5;
    const y = (yPct / 100) * ch - h * 0.5;
    ctx.drawImage(img, x, y, w, h);
  }

  function drawCanvasTraceBar(ctx, critical, cxPct, yPct, wPct, hPct, cw, ch) {
    const w = (wPct / 100) * cw;
    const h = Math.max(3, (hPct / 100) * ch);
    const cx = (cxPct / 100) * cw;
    const cy = (yPct / 100) * ch;
    const r = h * 0.5;
    const x0 = cx - w * 0.5;
    const y0 = cy - h * 0.5;
    ctx.save();
    ctx.fillStyle = critical ? '#ffe066' : '#6ef4dc';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.2, canvasDpr * 1.1);
    ctx.beginPath();
    ctx.moveTo(x0 + r, y0);
    ctx.lineTo(x0 + w - r, y0);
    ctx.arc(x0 + w - r, cy, r, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.lineTo(x0 + r, y0 + h);
    ctx.arc(x0 + r, cy, r, Math.PI * 0.5, Math.PI * 1.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    const gs = h * 0.82;
    ctx.translate(cx, cy);
    ctx.rotate(Math.PI * 0.25);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = critical ? '#ffcc33' : '#4ef0d4';
    ctx.lineWidth = Math.max(1.2, canvasDpr * 1.2);
    ctx.fillRect(-gs * 0.5, -gs * 0.5, gs, gs);
    ctx.strokeRect(-gs * 0.5, -gs * 0.5, gs, gs);
    ctx.restore();
  }

  function drawCanvasFlickArrow(ctx, dir, critical, cxPct, yPct, s, cw, ch) {
    const aw = (Math.max(1.8, s * 5.2) / 100) * cw;
    const ah = aw * 0.72;
    const cx = (cxPct / 100) * cw;
    const cy = ((yPct - s * 1.4) / 100) * ch - ah * 0.5;
    ctx.save();
    ctx.translate(cx, cy);
    if (dir === 'left') ctx.rotate(-0.42);
    else if (dir === 'right') ctx.rotate(0.42);
    ctx.fillStyle = critical ? '#ffe46b' : '#ff52a8';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.4, canvasDpr * 1.3);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(-aw * 0.42, ah * 0.36);
    ctx.lineTo(0, -ah * 0.42);
    ctx.lineTo(aw * 0.42, ah * 0.36);
    ctx.lineTo(aw * 0.2, ah * 0.36);
    ctx.lineTo(0, -ah * 0.04);
    ctx.lineTo(-aw * 0.2, ah * 0.36);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawCanvasCurvedRibbon(ctx, points, nowPos, tHead, tTail, steps, padRatio, cw, ch, fill, stroke, lineW) {
    const t0 = Math.min(tHead, tTail);
    const t1 = Math.max(tHead, tTail);
    const leftX = [];
    const leftY = [];
    const rightX = [];
    const rightY = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = t0 + (t1 - t0) * (i / steps);
      const vis = Math.max(-timing.normalBad, Math.min(timing.lead, scrollPosAt(t) - nowPos));
      const { s, yPct, trackW } = projectNote(vis);
      const y = (yPct / 100) * ch;
      const sp = samplePathAt(points, t);
      const pad = (trackW / activeLaneCount) * padRatio;
      const xLPct = 50 + (sp.lane / activeLaneCount - 0.5) * trackW + pad;
      const xRPct = 50 + ((sp.lane + sp.w) / activeLaneCount - 0.5) * trackW - pad;
      leftX.push((xLPct / 100) * cw);
      leftY.push(y);
      rightX.push((xRPct / 100) * cw);
      rightY.push(y);
    }
    ctx.beginPath();
    ctx.moveTo(leftX[0], leftY[0]);
    for (let i = 1; i <= steps; i += 1) ctx.lineTo(leftX[i], leftY[i]);
    for (let i = steps; i >= 0; i -= 1) ctx.lineTo(rightX[i], rightY[i]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineW * canvasDpr;
      ctx.stroke();
    }
  }

  function drawCanvas4kRibbon(ctx, lane, sHead, sTail, cw, ch, fill, stroke) {
    const yHead = ((laneGeo.yVanish + sHead * (laneGeo.yJudge - laneGeo.yVanish)) / 100) * ch;
    const yTail = ((laneGeo.yVanish + sTail * (laneGeo.yJudge - laneGeo.yVanish)) / 100) * ch;
    const wHead = (sHead * laneGeo.wJudge / 100) * cw;
    const wTail = (sTail * laneGeo.wJudge / 100) * cw;
    const padH = (wHead / 4) * 0.08;
    const padT = (wTail / 4) * 0.08;
    const halfW = cw * 0.5;
    const xHL = halfW + (lane / 4 - 0.5) * wHead + padH;
    const xHR = halfW + ((lane + 1) / 4 - 0.5) * wHead - padH;
    const xTL = halfW + (lane / 4 - 0.5) * wTail + padT;
    const xTR = halfW + ((lane + 1) / 4 - 0.5) * wTail - padT;
    ctx.beginPath();
    ctx.moveTo(xTL, yTail);
    ctx.lineTo(xTR, yTail);
    ctx.lineTo(xHR, yHead);
    ctx.lineTo(xHL, yHead);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6 * canvasDpr;
    ctx.stroke();
  }

  // Exact PJSK Hold Flick Tail release window (asymmetric early/late + directional penalty)
  function judgeHoldEnd(tailOffset, swipeDirOk = true) {
    if (tailOffset >= 0) {
      if (tailOffset <= timing.holdEndEarlyPerfect) return swipeDirOk ? 'PERFECT' : 'GREAT';
      if (tailOffset <= timing.holdEndEarlyGreat) return 'GREAT';
      if (tailOffset <= timing.holdEndEarlyGood) return 'GOOD';
      if (tailOffset <= timing.holdEndEarlyBad) return 'BAD';
      return 'MISS';
    }
    const late = -tailOffset;
    if (late <= timing.holdEndLatePerfect) return swipeDirOk ? 'PERFECT' : 'GREAT';
    if (late <= timing.holdEndLateGreat) return 'GREAT';
    if (late <= timing.holdEndLateGood) return 'GOOD';
    if (late <= timing.holdEndLateBad) return 'BAD';
    return 'MISS';
  }

  function resolveHoldTail(note, now, label, timingOffset = 0, desc = null) {
    if (!running) return;
    // Also flush any unresolved ticks before tail resolves
    for (const tk of note.ticks) {
      if (tk.resolved) continue;
      tk.resolved = true;
      tk.node?.remove();
      tk.node = null;
      if (label !== 'MISS') {
        const pts = nextNotePoints('PERFECT');
        combo += 1;
        hitCount += 1;
        judgeCounts.PERFECT += 1;
        score += pts;
      } else {
        nextNotePoints('MISS');
        judgeCounts.MISS += 1;
      }
    }
    note.resolved = true;
    note.holding = false;
    note.holdState = 'done';
    if (note.flickTailJudge) note.flickTailJudge.clear();
    cleanupNoteNodes(note);
    const points = nextNotePoints(label);
    let seKey = 'livePerfect';
    let bumped = false;
    if (label === 'PERFECT') {
      seKey = 'livePerfect';
      combo += 1;
      hitCount += 1;
      bumped = true;
    } else if (label === 'GREAT') {
      seKey = 'liveGreat';
      combo += 1;
      hitCount += 1;
      bumped = true;
      life = Math.max(0, life - getLifePenalty('GREAT'));
    } else if (label === 'GOOD') {
      seKey = 'liveGood';
      combo = 0;
      hitCount += 1;
      life = Math.max(0, life - getLifePenalty('GOOD'));
    } else if (label === 'BAD') {
      seKey = 'liveGood';
      combo = 0;
      hitCount += 1;
      life = Math.max(0, life - getLifePenalty('BAD'));
    } else {
      combo = 0;
      life = Math.max(0, life - getLifePenalty('MISS'));
    }
    judgeCounts[label] += 1;
    if (label !== 'PERFECT' && label !== 'MISS') {
      const isFast = desc ? desc === 'FAST' : timingOffset > 0;
      const isLate = desc ? desc === 'LATE' : timingOffset < 0;
      if (isFast) timingCounts.fast += 1;
      else if (isLate) timingCounts.late += 1;
    }
    bestCombo = Math.max(bestCombo, combo);
    score += points;
    rhythmValues(points, bumped);
    if (label !== 'MISS') {
      const endPt = note.points ? note.points[note.points.length - 1] : { lane: note.lane, w: note.w || 1 };
      spawnTapBurst(endPt.lane, Boolean(note.tailCritical || note.critical), false, endPt.w);
      if (soundEnabled) playSe(note.tailCritical ? 'liveCritical' : seKey, 0.72);
    }
    showJudgement(label, now, timingOffset, desc);
    checkBossLifeFail();
  }

  // Exact OpenSekai per-frame input pipeline:
  // 1) Began presses -> 4-step LiveCandidatePipeline chord allocation (arms Flicks, judges Taps/Hold Heads)
  // 2) Moved/Ended swipes -> FlickTailJudge for slide tail flicks + 5cm/s FlickGesture for standalone/trace flicks
  // 3) Mid-hold catch-up for Began presses that didn't hit a tap/head
  function processOpenSekaiInputFrame(now, elapsed) {
    if (!OSE || !running || paused || autoLiveRun) {
      pendingTouchEvents.length = 0;
      lastInputFrameNow = now;
      return;
    }
    const frameDtMs = Math.max(1, Math.min(100, now - lastInputFrameNow));
    lastInputFrameNow = now;

    const batch = pendingTouchEvents.splice(0);
    const flickDistPx = OSE.JUDGE_TUNING.flickDistanceCssPx(96);

    // Collect active candidate notes within judgeable lead (350 ms ahead, OpenSekai JudgeListLead)
    const candidateNotes = [];
    for (let i = activeNoteCursor; i < notes.length; i += 1) {
      const n = notes[i];
      if (n.resolved) continue;
      if (n.at - elapsed > 350) break;
      candidateNotes.push(n);
    }

    // --- Pass 1: Began presses through OpenSekai 4-step LiveCandidatePipeline ---
    const beganInputs = [];
    for (let i = 0; i < batch.length; i += 1) {
      const ev = batch[i];
      if (ev.phase !== 'began') continue;
      const evMusicMs = liveClock
        ? (liveClock.resolveInputMusicMs(ev.timeStamp, now) - liveSettings.offset)
        : elapsed;
      ev.musicMs = evMusicMs;
      beganInputs.push({
        touchId: ev.touchId,
        centerLane: ev.centerLane,
        musicMs: evMusicMs,
        candidates: [],
      });
    }
    if (beganInputs.length > 0) {
      const assignments = OSE.allocatePressCandidates(beganInputs, candidateNotes, judgedTouchTimes, true);
      const consumedTouches = new Set();
      for (let i = 0; i < assignments.length; i += 1) {
        if (!running) return;
        const { input, note } = assignments[i];
        if (note.resolved || note.headState !== 'pending') continue;
        if (note.flick && !note.isHold) {
          // OpenSekai FlickNote: press arms the flick; swipe completes it
          note.flickArmed = true;
          consumedTouches.add(input.touchId);
        } else {
          judgeSingleNoteHit(note, now, input.musicMs, true);
          judgedTouchTimes.set(input.touchId, input.musicMs);
          consumedTouches.add(input.touchId);
        }
      }
      // Mid-hold catch-up for unconsumed presses landing on an unheld active bar
      for (let i = 0; i < beganInputs.length; i += 1) {
        const inp = beganInputs[i];
        if (consumedTouches.has(inp.touchId)) continue;
        for (let ni = 0; ni < candidateNotes.length; ni += 1) {
          const entry = candidateNotes[ni];
          if (!entry.isHold || entry.resolved || entry.headState === 'pending' || entry.holding) continue;
          if (inp.musicMs > entry.endAt + OSE.LongEndJudgement.LATE_GOOD_MS) continue;
          const sp = samplePathAt(entry.points, Math.max(entry.at, Math.min(entry.endAt, inp.musicMs)));
          if (OSE.inWidenedRange(sp.lane, sp.w || 1, JUDGE_LANE_OFFSET_LONG, inp.centerLane)) {
            entry.holding = true;
            entry.holdState = 'input';
            entry.graceStartedAt = 0;
            entry.lastHeldAt = inp.musicMs;
            entry.lastSparkAt = now;
            spawnTapBurst(sp.lane, entry.critical, true, sp.w);
            triggerLaneFlash(sp.lane, entry.critical, sp.w);
          }
        }
      }
    }

    // --- Pass 2: Moved / Ended samples -> FlickTailJudge & Standalone/Trace Flick swipes ---
    for (let i = 0; i < batch.length; i += 1) {
      if (!running) return;
      const ev = batch[i];
      if (ev.phase === 'began') continue;
      const evMusicMs = liveClock
        ? (liveClock.resolveInputMusicMs(ev.timeStamp, now) - liveSettings.offset)
        : elapsed;
      const dtMs = ev.dtMs > 0 ? ev.dtMs : frameDtMs;

      // 2a. Slide Flick Tails (OpenSekai FlickTailJudge: early-swipe arming + 50ms grace)
      for (let ni = 0; ni < candidateNotes.length; ni += 1) {
        if (!running) return;
        const entry = candidateNotes[ni];
        if (!entry.isHold || !entry.tailFlick || entry.resolved || entry.headState === 'pending' || !entry.flickTailJudge) continue;
        const tailVerdict = entry.flickTailJudge.offer(
          ev.touchId, ev.phase, ev.centerLane, ev.prevCenterLane, ev.domDx, ev.domDy, dtMs, evMusicMs,
        );
        if (tailVerdict) {
          resolveHoldTail(entry, now, tailVerdict.label, tailVerdict.offsetMs, tailVerdict.desc);
        }
      }

      // 2b. Standalone Flick / TraceFlick swipe velocity (5 cm/s over 1/60s reference window)
      if (ev.phase === 'move' && (ev.domDx * ev.domDx + ev.domDy * ev.domDy) > 1e-6) {
        const pt = activeTouches12k.get(ev.touchId);
        if (pt) {
          if (pt.flickWinStartMs == null) {
            pt.flickWinStartMs = evMusicMs - dtMs;
            pt.flickAccX = 0;
            pt.flickAccY = 0;
          }
          pt.flickAccX += ev.domDx;
          pt.flickAccY += ev.domDy;
          const accElapsed = evMusicMs - pt.flickWinStartMs;
          const accDist = Math.hypot(pt.flickAccX, pt.flickAccY);
          if (accElapsed + 0.1 >= OSE.REFERENCE_FRAME_MS || accDist >= flickDistPx) {
            const netX = pt.flickAccX;
            const netY = pt.flickAccY;
            pt.flickAccX = 0;
            pt.flickAccY = 0;
            pt.flickWinStartMs = evMusicMs;
            const speedOk = (Math.hypot(netX, netY) / Math.max(accElapsed, 0.1)) >= (flickDistPx / OSE.REFERENCE_FRAME_MS);
            if (speedOk && accDist > flickDistPx * 0.92) {
              const checkLane = Number.isFinite(ev.prevCenterLane) ? ev.prevCenterLane : ev.centerLane;
              // Find earliest unresolved standalone flick or trace-flick in lane + window
              for (let ni = 0; ni < candidateNotes.length; ni += 1) {
                const entry = candidateNotes[ni];
                if (entry.resolved || entry.isHold || !entry.flick) continue;
                const win = OSE.JudgeWindow.windowForNote(entry);
                const noteMinusTouch = entry.at - evMusicMs;
                if (!OSE.JudgeWindow.accepts(win, noteMinusTouch)) continue;
                if (!OSE.inWidenedRange(entry.lane, entry.w || 1, JUDGE_LANE_OFFSET_FLICK, checkLane)
                  && !OSE.inWidenedRange(entry.lane, entry.w || 1, JUDGE_LANE_OFFSET_FLICK, ev.centerLane)) continue;
                const g = OSE.FlickGesture.tryUpdate(netX, netY, OSE.REFERENCE_FRAME_SECONDS, entry.flick, flickDistPx);
                if (!g.passed) continue;
                judgeSingleNoteHit(entry, now, evMusicMs, g.trueDirection);
                judgedTouchTimes.set(ev.touchId, evMusicMs);
                break;
              }
            }
          }
        }
      }

      if (ev.phase === 'end' || ev.phase === 'cancel') {
        judgedTouchTimes.delete(ev.touchId);
      }
    }

    // --- Pass 3: Resident presence for active fingers on FlickTailJudge + endInputFrame settle ---
    for (let ni = 0; ni < candidateNotes.length; ni += 1) {
      if (!running) return;
      const entry = candidateNotes[ni];
      if (!entry.isHold || !entry.tailFlick || entry.resolved || entry.headState === 'pending' || !entry.flickTailJudge) continue;
      for (const [tid, pt] of activeTouches12k.entries()) {
        entry.flickTailJudge.offer(tid, 'stay', pt.centerLane, pt.centerLane, 0, 0, frameDtMs, elapsed);
      }
      const due = entry.flickTailJudge.endInputFrame(elapsed);
      if (due) {
        resolveHoldTail(entry, now, due.label, due.offsetMs, due.desc);
      }
    }
  }

  function drawRhythm(now) {
    if (!running) return;
    // Exact OpenSekai monotonic AudioClockDrift (9-sample lower-quartile dead-band + 1%/2s slew, NEVER steps backwards)
    let elapsed;
    if (liveClock) {
      let audioMs = null;
      if (songClockActive && seCtx && seCtx.state === 'running') {
        audioMs = (seCtx.currentTime - songClockZeroCtx) * 1000;
      } else if (songAudioEl && !songAudioEl.paused && songAudioEl.currentTime > 0) {
        audioMs = songAudioEl.currentTime * 1000 + activeAudioLeadInMs;
      }
      const musicMs = liveClock.step(now, audioMs);
      elapsed = musicMs - liveSettings.offset;
    } else {
      elapsed = (now - startedAt) - liveSettings.offset;
    }

    // Process queued pointer & keyboard events through OpenSekai's multi-touch pipeline before rendering!
    processOpenSekaiInputFrame(now, elapsed);
    if (!running) return;
    if (mmwAutoScaler) mmwAutoScaler.tick(now);

    const nowPos = scrollPosAt(elapsed);
    const lastMoment = chartLastMoment;
    if (!songClockActive && !songAudioEl && !songData.audioUrl && elapsed >= nextBeat && nextBeat <= lastMoment) {
      const beatIndex = Math.floor(elapsed / timing.beat);
      if (elapsed < timing.firstNote) {
        if (soundEnabled) playSe('countdown', 0.55);
      } else {
        tone(beatIndex % 4 === 0 ? 440 : 330, 0.06);
      }
      nextBeat = (beatIndex + 1) * timing.beat;
    }

    const ctx = rhythmCtx;
    const cw = canvasW;
    const ch = canvasH;
    if (ctx) {
      ctx.clearRect(0, 0, cw, ch);

      // Draw lane hit flashes along trapezoid highway (pre-baked texture, zero createLinearGradient per frame!)
      if (fxLaneFlashes.length) {
        const yTopPx = (laneGeo.yTop / 100) * ch;
        const yBotPx = ch;
        const sBot = (100 - laneGeo.yVanish) / (laneGeo.yJudge - laneGeo.yVanish);
        const wTopPx = (laneGeo.wTop / 100) * cw;
        const wBotPx = (sBot * laneGeo.wJudge / 100) * cw;
        const halfW = cw * 0.5;
        for (let f = fxLaneFlashes.length - 1; f >= 0; f -= 1) {
          const fl = fxLaneFlashes[f];
          const p = (now - fl.start) / fl.dur;
          if (p >= 1) {
            fxLaneFlashes.splice(f, 1);
            continue;
          }
          const alpha = (1 - p) * 0.44;
          const l0 = fl.lane / activeLaneCount - 0.5;
          const l1 = (fl.lane + (fl.w || 1)) / activeLaneCount - 0.5;
          const xTL = halfW + l0 * wTopPx;
          const xTR = halfW + l1 * wTopPx;
          const xBR = halfW + l1 * wBotPx;
          const xBL = halfW + l0 * wBotPx;
          if (MMW) {
            MMW.drawLaneFlash(ctx, fl.critical, alpha, xTL, xTR, xBR, xBL, yTopPx, yBotPx);
          } else {
            const grad = ctx.createLinearGradient(0, yTopPx, 0, yBotPx);
            if (fl.critical) {
              grad.addColorStop(0, `rgba(255, 224, 112, 0)`);
              grad.addColorStop(0.65, `rgba(255, 224, 112, ${(alpha * 0.85).toFixed(3)})`);
              grad.addColorStop(1, `rgba(255, 240, 176, ${alpha.toFixed(3)})`);
            } else {
              grad.addColorStop(0, `rgba(116, 248, 232, 0)`);
              grad.addColorStop(0.65, `rgba(116, 248, 232, ${(alpha * 0.85).toFixed(3)})`);
              grad.addColorStop(1, `rgba(190, 255, 248, ${alpha.toFixed(3)})`);
            }
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.moveTo(xTL, yTopPx);
            ctx.lineTo(xTR, yTopPx);
            ctx.lineTo(xBR, yBotPx);
            ctx.lineTo(xBL, yBotPx);
            ctx.closePath();
            ctx.fill();
          }
        }
      }

      // Clip notes/holds/guides/sync-lines cleanly by Upper Hidden setting
      ctx.save();
      const clipY = (canvasClipTopPct / 100) * ch;
      ctx.beginPath();
      ctx.rect(0, clipY, cw, ch - clipY);
      ctx.clip();

      // 0. Render purely visual PJSK Guide Ribbons (cursor-culled, pre-compiled adaptive segments, FadeType::Out!)
      if (guides.length) {
        if (!hasNegativeSv) {
          while (activeGuideCursor < guides.length && guides[activeGuideCursor].endAt < elapsed - 120) {
            activeGuideCursor += 1;
          }
        }
        ctx.save();
        ctx.globalAlpha = 0.50;
        const gStart = hasNegativeSv ? 0 : activeGuideCursor;
        for (let gi = gStart; gi < guides.length; gi += 1) {
          const g = guides[gi];
          const visStart = g.pos - nowPos;
          const visEnd = g.endPos - nowPos;
          if (!hasNegativeSv && visStart > timing.lead && g.at > elapsed) break;
          if (visStart <= timing.lead && visEnd >= -60) {
            if (MMW && g.segments) {
              MMW.drawCompiledRibbon(
                ctx, g.segments, nowPos, elapsed, timing.lead, timing.normalBad, activeLaneCount,
                0.01, cw, ch,
                g.critical ? 'rgba(255, 226, 118, 0.42)' : 'rgba(116, 248, 224, 0.36)',
                g.critical ? 'rgba(255, 240, 175, 0.65)' : 'rgba(180, 255, 242, 0.55)',
                1.2, canvasDpr, scrollPosAt, projectNoteInto, true, true,
              );
            } else {
              const tH = Math.max(g.at, elapsed);
              const tT = Math.min(g.endAt, elapsed + timing.lead);
              if (tT > tH) {
                drawCanvasCurvedRibbon(
                  ctx, g.points, nowPos, tH, tT, 8, 0.01, cw, ch,
                  g.critical ? 'rgba(255, 226, 118, 0.42)' : 'rgba(116, 248, 224, 0.36)',
                  g.critical ? 'rgba(255, 240, 175, 0.65)' : 'rgba(180, 255, 242, 0.55)',
                  1.2,
                );
              }
            }
          }
        }
        ctx.restore();
      }
    }

    // 1. Update game logic & collect visible holds + single notes (reusing frame buffers — zero GC churn!)
    const visibleHolds = _frameVisibleHolds;
    const visibleSingles = _frameVisibleSingles;
    const activeHalos = _frameActiveHalos;
    visibleHolds.length = 0;
    visibleSingles.length = 0;
    activeHalos.length = 0;

    while (activeNoteCursor < notes.length && notes[activeNoteCursor].resolved) {
      activeNoteCursor += 1;
    }
    for (let i = activeNoteCursor; i < notes.length; i += 1) {
      const note = notes[i];
      if (note.resolved) continue;
      const visHeadRaw = note.pos - nowPos;
      if (!hasNegativeSv && visHeadRaw > timing.lead) break;

      if (note.isHold) {
        const deltaHead = note.at - elapsed;
        const deltaTail = note.endAt - elapsed;
        const visTail = note.endPos - nowPos;
        const curSpan = note.points ? samplePathAt(note.points, Math.max(note.at, Math.min(note.endAt, elapsed))) : { lane: note.lane, w: note.w || 1 };
        const tailSpan = note.points ? note.points[note.points.length - 1] : { lane: note.lane, w: note.w || 1 };

        // AUTO LIVE: automatically hit hold head at exact 0ms PERFECT
        if (autoLiveRun && note.headState === 'pending' && deltaHead <= 0) {
          triggerLaneFlash(note.lane, note.critical, note.w || 1);
          judgeSingleNoteHit(note, now, note.at);
        }

        const pressedNow = autoLiveRun ? (note.headState === 'hit') : isSpanPressed(curSpan.lane, curSpan.w, JUDGE_LANE_OFFSET_LONG);

        // 0. Trace slide head auto-catch (OpenSekai FrictionNote: ±5 frames = ±83.3ms contact window)
        const traceWinMs = OSE ? OSE.CONTACT_WINDOW_MS : 83.333;
        if (note.headState === 'pending' && note.headTrace && Math.abs(deltaHead) <= traceWinMs && isSpanPressed(note.lane, note.w, JUDGE_LANE_OFFSET_NORMAL)) {
          note.headState = 'hit';
          note.holdState = 'input';
          note.graceStartedAt = 0;
          note.holding = true;
          note.lastHeldAt = elapsed;
          note.lastSparkAt = now;
          const pts = nextNotePoints('PERFECT');
          combo += 1;
          hitCount += 1;
          judgeCounts.PERFECT += 1;
          bestCombo = Math.max(bestCombo, combo);
          score += pts;
          rhythmValues(pts, true);
          spawnTapBurst(note.lane, note.critical, false, note.w);
          if (soundEnabled) playSe(note.critical ? 'liveCritical' : 'livePerfect', 0.72);
          showJudgement('PERFECT', now, deltaHead, 'JUST');
        }

        // 1. Hold Head miss -> do NOT kill the hold! Keep ribbon/ticks/tail active for mid-hold catch!
        if (note.headState === 'pending' && deltaHead < -timing.normalBad) {
          note.headState = 'missed';
          note.holdState = pressedNow ? 'input' : 'release';
          nextNotePoints('MISS');
          combo = 0;
          judgeCounts.MISS += 1;
          life = Math.max(0, life - getLifePenalty('MISS'));
          rhythmValues();
          showJudgement('MISS', now, 0, 'NONE');
          if (checkBossLifeFail()) {
            if (ctx) ctx.restore();
            return;
          }
        }

        // 2. Active Hold Body & OpenSekai 50ms Last Grace (LongNote.Body.cs)
        if (note.headState !== 'pending') {
          const graceMs = OSE ? OSE.HOLD_GRACE_MS : 50;
          if (pressedNow) {
            if (!note.holding) {
              note.holding = true;
              note.lastSparkAt = now;
              spawnTapBurst(curSpan.lane, note.critical, true, curSpan.w);
              triggerLaneFlash(curSpan.lane, note.critical, curSpan.w);
            }
            note.holdState = 'input';
            note.graceStartedAt = 0;
            note.lastHeldAt = elapsed;
          } else if (note.holdState === 'input') {
            // Lost finger: enter 50ms Last grace before releasing (prevents accidental drops on handoff/zigzag)
            note.holdState = 'last';
            note.graceStartedAt = elapsed;
          } else if (note.holdState === 'last' && elapsed - note.graceStartedAt > graceMs) {
            note.holdState = 'release';
            note.holding = false;
          }

          // 3. Intermediate Hold Ticks (OpenSekai LongHoldCombo: caught if covered or inside 50ms Last grace)
          for (const tk of note.ticks) {
            if (tk.resolved) continue;
            if (elapsed >= tk.at) {
              tk.resolved = true;
              const caughtTick = pressedNow
                || note.holdState === 'last'
                || isSpanPressed(tk.lane, tk.w, JUDGE_LANE_OFFSET_LONG)
                || (elapsed - note.lastHeldAt <= graceMs);
              if (caughtTick) {
                const pts = nextNotePoints('PERFECT');
                combo += 1;
                hitCount += 1;
                judgeCounts.PERFECT += 1;
                bestCombo = Math.max(bestCombo, combo);
                score += pts;
                rhythmValues(pts, true);
                spawnTapBurst(tk.lane, note.critical, true, tk.w);
                showJudgement('PERFECT', now, 0, 'JUST');
                if (soundEnabled) playSe(note.critical ? 'liveCritical' : 'livePerfect', 0.42);
              } else {
                nextNotePoints('MISS');
                combo = 0;
                judgeCounts.MISS += 1;
                life = Math.max(0, life - getLifePenalty('MISS', true));
                rhythmValues();
                showJudgement('MISS', now, 0, 'NONE');
                if (checkBossLifeFail()) {
                  if (ctx) ctx.restore();
                  return;
                }
              }
            }
          }

          // 4. Hold Tail Completion (NO tail release judgement on regular holds; FlickTailJudge handles flick tails!)
          if (!note.tailFlick) {
            if (deltaTail <= 0) {
              note.resolved = true;
              note.holding = false;
              note.holdState = 'done';
              if (pressedNow) {
                const endPt = note.points ? note.points[note.points.length - 1] : { lane: note.lane, w: note.w || 1 };
                spawnTapBurst(endPt.lane, Boolean(note.tailCritical || note.critical), true, endPt.w);
              }
              continue;
            }
          } else if (autoLiveRun && deltaTail <= 0) {
            triggerLaneFlash(tailSpan.lane, Boolean(note.tailCritical || note.critical), tailSpan.w || 1);
            resolveHoldTail(note, now, 'PERFECT', 0, 'JUST');
            continue;
          } else if (deltaTail < -timing.holdEndLateGood) {
            resolveHoldTail(note, now, 'MISS', deltaTail, 'NONE');
            continue;
          }

          if (note.holding && note.holdState === 'input' && now - note.lastSparkAt > 155) {
            note.lastSparkAt = now;
            spawnTapBurst(curSpan.lane, note.critical, true, curSpan.w);
          }
        }

        visibleHolds.push({ note, visHeadRaw, visTail, curSpan, tailSpan });
        if (note.holding && note.holdState === 'input') {
          activeHalos.push({
            cx: 50 + ((curSpan.lane + curSpan.w * 0.5) / activeLaneCount - 0.5) * laneGeo.wJudge,
            critical: Boolean(note.critical),
          });
        }
        continue;
      }

      // Single Note: Tap, Critical, Flick, or Trace/Friction
      const delta = note.at - elapsed;

      if (autoLiveRun && delta <= 0) {
        triggerLaneFlash(note.lane, note.critical, note.w || 1);
        judgeSingleNoteHit(note, now, note.at);
        continue;
      }

      // OpenSekai FrictionNote: ±5 frames (±83.3ms) contact window for non-flick Trace notes
      const traceContactMs = OSE ? OSE.CONTACT_WINDOW_MS : 83.333;
      if (note.type === 'trace' && !note.flick && Math.abs(delta) <= traceContactMs && isSpanPressed(note.lane, note.w, JUDGE_LANE_OFFSET_NORMAL)) {
        note.resolved = true;
        const pts = nextNotePoints('PERFECT');
        combo += 1;
        hitCount += 1;
        judgeCounts.PERFECT += 1;
        bestCombo = Math.max(bestCombo, combo);
        score += pts;
        rhythmValues(pts, true);
        spawnTapBurst(note.lane, note.critical, false, note.w);
        if (soundEnabled) playSe(note.critical ? 'liveCritical' : 'livePerfect', 0.68);
        showJudgement('PERFECT', now, delta, 'JUST');
        continue;
      }

      const lateMissWin = OSE ? OSE.JudgeWindow.windowForNote(note).badAfter : (note.flick ? timing.flickLateBad : timing.normalBad);
      if (delta < -lateMissWin) {
        note.resolved = true;
        nextNotePoints('MISS');
        combo = 0;
        judgeCounts.MISS += 1;
        life = Math.max(0, life - getLifePenalty('MISS'));
        rhythmValues();
        showJudgement('MISS', now, 0, 'NONE');
        if (checkBossLifeFail()) {
          if (ctx) ctx.restore();
          return;
        }
      } else if (visHeadRaw <= timing.lead) {
        visibleSingles.push({ note, visHeadRaw });
      }
    }

    // 2. Render all visible ribbons, sync bars, hold caps/ticks, and single notes cleanly on Canvas (MikuMikuWorld layered painter's order!)
    if (ctx) {
      // 2a. Hold / Slide ribbons (far-to-near, pre-compiled adaptive log-step segments + active breathing pulse!)
      if (visibleHolds.length) {
        ctx.save();
        ctx.globalAlpha = liveSettings.holdAlpha / 100;
        for (let hi = visibleHolds.length - 1; hi >= 0; hi -= 1) {
          const item = visibleHolds[hi];
          const { note, visHeadRaw, visTail } = item;
          const clampedHeadVis = note.headState !== 'pending' ? 0 : visHeadRaw;
          const headProj = note.headState !== 'pending'
            ? { s: 1.0, yPct: laneGeo.yJudge, trackW: laneGeo.wJudge }
            : projectNote(clampedHeadVis);
          const tailProj = visTail <= timing.lead
            ? projectNote(Math.max(0, visTail))
            : { s: laneGeo.r, yPct: laneGeo.yTop, trackW: laneGeo.wTop };
          item.headProj = headProj;
          item.tailProj = tailProj;

          const isLitHold = note.holding && note.holdState === 'input';
          if (MMW && note.segments) {
            const style = MMW.getHoldStyle(note.critical, note.headState, isLitHold, elapsed - note.at);
            MMW.drawCompiledRibbon(
              ctx, note.segments, nowPos, elapsed, timing.lead, timing.normalBad, activeLaneCount,
              0.04, cw, ch, style.fill, style.edge, 1.8, canvasDpr, scrollPosAt, projectNoteInto,
              note.headState !== 'pending', false,
            );
          } else {
            let fill;
            let stroke;
            if (note.critical) {
              if (isLitHold) { fill = 'rgba(255, 232, 118, 0.88)'; stroke = 'rgba(255, 250, 210, 0.98)'; }
              else if (note.headState !== 'pending') { fill = 'rgba(156, 144, 112, 0.36)'; stroke = 'rgba(204, 192, 152, 0.5)'; }
              else { fill = 'rgba(255, 214, 78, 0.74)'; stroke = 'rgba(255, 242, 180, 0.94)'; }
            } else if (isLitHold) {
              fill = 'rgba(118, 255, 222, 0.86)'; stroke = 'rgba(220, 255, 246, 0.96)';
            } else if (note.headState !== 'pending') {
              fill = 'rgba(120, 136, 156, 0.36)'; stroke = 'rgba(175, 190, 210, 0.5)';
            } else {
              fill = 'rgba(84, 245, 198, 0.72)'; stroke = 'rgba(186, 255, 236, 0.94)';
            }
            const tH = note.headState !== 'pending' ? Math.max(note.at, elapsed) : note.at;
            const tT = Math.min(note.endAt, elapsed + timing.lead);
            const steps = (note.points && note.points.length <= 2) ? 1 : 8;
            drawCanvasCurvedRibbon(ctx, note.points, nowPos, tH, Math.max(tH + 1, tT), steps, 0.04, cw, ch, fill, stroke, 1.8);
          }
        }
        ctx.restore();
      }

      // 2b. Simultaneous Lines (Layer: UNDER_NOTE_EFFECT)
      while (activeBarCursor < syncBars.length && syncBars[activeBarCursor].at - elapsed < -timing.normalBad) {
        activeBarCursor += 1;
      }
      const syncImg = spriteImgs.sync;
      if (syncImg && syncImg.complete && syncImg.naturalWidth) {
        for (let i = activeBarCursor; i < syncBars.length; i += 1) {
          const bar = syncBars[i];
          const delta = bar.at - elapsed;
          const visDelta = bar.pos - nowPos;
          if (!hasNegativeSv && visDelta > timing.lead) break;
          if (delta < -timing.normalBad || visDelta > timing.lead) continue;
          if (!bar.notes.some((n) => !n.resolved && n.headState === 'pending')) continue;
          const barProj = projectNoteInto(visDelta, _projScratch);
          if (!barProj.visible) continue;
          const { s, yPct, trackW } = barProj;
          const leftPx = ((50 + (bar.minCenter - 0.5) * trackW) / 100) * cw;
          const rightPx = ((50 + (bar.maxCenter - 0.5) * trackW) / 100) * cw;
          const hPx = Math.max(1.5, s * 5.5) * canvasDpr;
          ctx.drawImage(syncImg, leftPx, (yPct / 100) * ch - hPx * 0.5, rightPx - leftPx, hPx);
        }
      }

      // 2c. Hold Ticks, Head Caps & Tail Caps (far-to-near, 3-slice sprites + animated flick arrows)
      const widthScale = 1.06;
      for (let hi = visibleHolds.length - 1; hi >= 0; hi -= 1) {
        const { note, visTail, curSpan, tailSpan, headProj, tailProj } = visibleHolds[hi];

        // Intermediate tick diamonds (pre-baked sprite, zero save/rotate per tick!)
        for (let ti = note.ticks.length - 1; ti >= 0; ti -= 1) {
          const tk = note.ticks[ti];
          if (tk.resolved) continue;
          const visTk = tk.pos - nowPos;
          if (visTk <= timing.lead && visTk >= -40) {
            const tp = projectNoteInto(Math.max(0, visTk), _projScratch);
            const cx = ((50 + ((tk.lane + tk.w * 0.5) / activeLaneCount - 0.5) * tp.trackW) / 100) * cw;
            const cy = (tp.yPct / 100) * ch;
            const sz = (Math.max(0.45, tp.s * 1.25) / 100) * cw;
            if (MMW) {
              MMW.drawHoldTick(ctx, note.critical, cx, cy, sz);
            } else {
              ctx.save();
              ctx.translate(cx, cy);
              ctx.rotate(Math.PI * 0.25);
              ctx.fillStyle = '#9cfce8';
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = Math.max(1.2, canvasDpr * 1.2);
              ctx.fillRect(-sz * 0.5, -sz * 0.5, sz, sz);
              ctx.strokeRect(-sz * 0.5, -sz * 0.5, sz, sz);
              ctx.restore();
            }
          }
        }

        // Tail cap once visible (drawn before head cap: far-to-near)
        if (visTail <= timing.lead) {
          const wPct = (tailSpan.w / activeLaneCount) * tailProj.trackW * widthScale;
          const cx = 50 + ((tailSpan.lane + tailSpan.w * 0.5) / activeLaneCount - 0.5) * tailProj.trackW;
          const hPct = Math.max(1.6, tailProj.s * (note.tailTrace ? 4.0 : 11.8));
          if (note.tailTrace) {
            if (MMW) MMW.drawTraceBar(ctx, note.tailCritical, cx, tailProj.yPct, wPct, hPct, cw, ch, canvasDpr);
            else drawCanvasTraceBar(ctx, note.tailCritical, cx, tailProj.yPct, wPct, hPct, cw, ch);
          } else {
            const img = note.tailFlick
              ? (note.tailCritical ? spriteImgs.critical : spriteImgs.flick)
              : (note.tailCritical ? spriteImgs.critical : spriteImgs.hold);
            if (MMW) MMW.drawNote3Slice(ctx, img, cx, tailProj.yPct, wPct, hPct, cw, ch);
            else drawCanvasNoteSprite(ctx, img, cx, tailProj.yPct, wPct, hPct, cw, ch);
          }
          if (note.tailFlick) {
            if (MMW) MMW.drawFlickArrow(ctx, note.tailFlick, note.tailCritical, tailSpan.w || 1, cx, tailProj.yPct, tailProj.s, cw, ch, elapsed);
            else drawCanvasFlickArrow(ctx, note.tailFlick, note.tailCritical, cx, tailProj.yPct, tailProj.s, cw, ch);
          }
        }

        // Head cap
        if (note.headState === 'pending' || note.holding) {
          const sp = note.holding ? curSpan : { lane: note.lane, w: note.w || 1 };
          const wPct = (sp.w / activeLaneCount) * headProj.trackW * widthScale;
          const cx = 50 + ((sp.lane + sp.w * 0.5) / activeLaneCount - 0.5) * headProj.trackW;
          const hPct = Math.max(1.6, headProj.s * (note.headTrace ? 4.0 : 11.8));
          if (note.headTrace) {
            if (MMW) MMW.drawTraceBar(ctx, note.critical, cx, headProj.yPct, wPct, hPct, cw, ch, canvasDpr);
            else drawCanvasTraceBar(ctx, note.critical, cx, headProj.yPct, wPct, hPct, cw, ch);
          } else {
            const hImg = note.critical ? spriteImgs.critical : spriteImgs.hold;
            if (MMW) MMW.drawNote3Slice(ctx, hImg, cx, headProj.yPct, wPct, hPct, cw, ch);
            else drawCanvasNoteSprite(ctx, hImg, cx, headProj.yPct, wPct, hPct, cw, ch);
          }
        }
      }

      // 2d. Single Notes (Tap / Critical / Flick / Trace) — Strict MikuMikuWorld Far-to-Near Painter's Order + 3-Slice + Animated Flick!
      for (let si = visibleSingles.length - 1; si >= 0; si -= 1) {
        const { note, visHeadRaw } = visibleSingles[si];
        const proj = projectNoteInto(visHeadRaw, _projScratch);
        if (!proj.visible) continue;
        const { s, yPct, trackW } = proj;
        const wPct = ((note.w || 1) / activeLaneCount) * trackW * widthScale;
        const cx = 50 + ((note.lane + (note.w || 1) * 0.5) / activeLaneCount - 0.5) * trackW;
        const hPct = Math.max(1.6, s * (note.type === 'trace' ? 4.0 : 11.8));
        if (note.type === 'trace') {
          if (MMW) MMW.drawTraceBar(ctx, note.critical, cx, yPct, wPct, hPct, cw, ch, canvasDpr);
          else drawCanvasTraceBar(ctx, note.critical, cx, yPct, wPct, hPct, cw, ch);
        } else {
          const img = note.critical ? spriteImgs.critical : (note.flick ? spriteImgs.flick : spriteImgs.tap);
          if (MMW) MMW.drawNote3Slice(ctx, img, cx, yPct, wPct, hPct, cw, ch);
          else drawCanvasNoteSprite(ctx, img, cx, yPct, wPct, hPct, cw, ch);
        }
        if (note.flick) {
          if (MMW) MMW.drawFlickArrow(ctx, note.flick, note.critical, note.w || 1, cx, yPct, s, cw, ch, elapsed);
          else drawCanvasFlickArrow(ctx, note.flick, note.critical, cx, yPct, s, cw, ch);
        }
      }

      // End Upper Hidden clip before drawing Judge-Line FX!
      ctx.restore();

      // 3. Unclipped Judge-Line Hit Effects (Pre-baked Hold Halos, Tap Bursts, Pre-baked Diamond Rings, Sparks)
      if (activeHalos.length) {
        const pulse = 0.92 + 0.12 * Math.sin(now * 0.025);
        const cy = (laneGeo.yJudge / 100) * ch;
        const rx = cw * 0.075 * pulse;
        const ry = rx * 0.62;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let hi = 0; hi < activeHalos.length; hi += 1) {
          const h = activeHalos[hi];
          const cx = (h.cx / 100) * cw;
          if (MMW) {
            MMW.drawHoldHalo(ctx, h.critical, cx, cy, rx, ry);
          } else {
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(1, ry / rx);
            const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
            if (h.critical) {
              g.addColorStop(0, 'rgba(255, 240, 152, 0.85)');
              g.addColorStop(0.5, 'rgba(255, 206, 72, 0.35)');
              g.addColorStop(1, 'rgba(255, 206, 72, 0)');
            } else {
              g.addColorStop(0, 'rgba(164, 255, 232, 0.85)');
              g.addColorStop(0.5, 'rgba(103, 240, 214, 0.35)');
              g.addColorStop(1, 'rgba(103, 240, 214, 0)');
            }
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(0, 0, rx, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }
        ctx.restore();
      }

      const flareImg = spriteImgs.flare;
      if (fxBursts.length && flareImg && flareImg.complete && flareImg.naturalWidth) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let b = fxBursts.length - 1; b >= 0; b -= 1) {
          const burst = fxBursts[b];
          const p = (now - burst.start) / burst.dur;
          if (p >= 1) { fxBursts.splice(b, 1); continue; }
          const scale = 0.45 + p * 1.25;
          const sz = cw * (burst.subtle ? 0.085 : 0.125) * scale;
          ctx.globalAlpha = Math.max(0, 1 - p * p);
          ctx.drawImage(flareImg, (burst.cx / 100) * cw - sz * 0.5, (burst.cy / 100) * ch - sz * 0.5, sz, sz);
        }
        ctx.restore();
      }

      if (fxRings.length) {
        ctx.save();
        for (let r = fxRings.length - 1; r >= 0; r -= 1) {
          const ring = fxRings[r];
          const p = (now - ring.start) / ring.dur;
          if (p >= 1) { fxRings.splice(r, 1); continue; }
          const sz = (18 + p * 68) * canvasDpr;
          const alpha = (1 - p) * 0.92;
          if (MMW) {
            MMW.drawHitRing(ctx, ring.critical, (ring.cx / 100) * cw, (ring.cy / 100) * ch, sz, alpha);
          } else {
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.translate((ring.cx / 100) * cw, (ring.cy / 100) * ch);
            ctx.rotate(Math.PI * 0.25);
            ctx.strokeStyle = ring.critical ? '#ffe072' : '#8cfcf5';
            ctx.lineWidth = 2.2 * canvasDpr;
            ctx.strokeRect(-sz * 0.5, -sz * 0.5, sz, sz);
            ctx.restore();
          }
        }
        ctx.restore();
      }

      if (fxSparks.length) {
        ctx.save();
        for (let k = fxSparks.length - 1; k >= 0; k -= 1) {
          const sp = fxSparks[k];
          const p = (now - sp.start) / sp.dur;
          if (p >= 1) { fxSparks.splice(k, 1); continue; }
          const x = ((sp.cx + sp.dx * p) / 100) * cw;
          const y = ((sp.cy + sp.dy * p) / 100) * ch;
          const sz = (7 * (1 - p * 0.72)) * canvasDpr;
          ctx.save();
          ctx.globalAlpha = 1 - p;
          ctx.translate(x, y);
          ctx.rotate(Math.PI * (0.25 + p * 0.5));
          ctx.fillStyle = sp.critical ? '#fff39a' : '#8ffeff';
          ctx.fillRect(-sz * 0.5, -sz * 0.5, sz, sz);
          ctx.restore();
        }
        ctx.restore();
      }
    }

    if (elapsed > lastMoment + timing.holdEndLateGood + 650) {
      const snapTotal = totalJudgements;
      const snapScore = score;
      const snapBest = bestCombo;
      const snapLife = life;
      const snapCounts = { ...judgeCounts };
      const snapTiming = { ...timingCounts };
      const finishStatus = computeFinishStatus(snapLife, snapTotal, snapCounts);
      stopRhythm();
      const committed = commitLiveResult(snapScore, snapBest, snapTotal, snapLife, snapCounts, snapTiming);

      // Show iconic PJSK End-of-Live Banner (LIVE FINISH / LIVE CLEAR / FULL COMBO! / ALL PERFECT!!)
      if (startOverlay) startOverlay.hidden = true;
      if (rhythmScreen) rhythmScreen.dataset.livePhase = 'ending';
      if (endRibbon) endRibbon.className = `live-end-ribbon is-${finishStatus}`;
      if (endTextEl) endTextEl.textContent = statusLabels[finishStatus] || 'LIVE CLEAR';
      if (endBanner) endBanner.hidden = false;
      playSe(finishStatus === 'finish' ? 'decide' : 'rankup');

      const goResult = () => {
        window.clearTimeout(endBannerTimer);
        endBannerTimer = 0;
        pendingResultFn = null;
        if (screen !== 'rhythm') return;
        renderLiveResult(committed);
      };
      pendingResultFn = goResult;
      endBannerTimer = window.setTimeout(goResult, 1350);
      return;
    }
    if (judgement && now >= judgementExpiresAt) {
      judgement = '';
      clearJudgeSprite();
    }
    frameId = requestAnimationFrame(drawRhythm);
  }

  function judgeSingleNoteHit(note, now, elapsed, swipeDirOk = true) {
    // A boss-fail triggered by an earlier note of the same chord already tore the live down.
    if (!running) return;
    const offset = note.at - elapsed; // positive = early (FAST), negative = late (LATE)
    let label;
    let desc = null;
    if (OSE) {
      const win = OSE.JudgeWindow.windowForNote(note);
      const res = OSE.JudgeWindow.resultFor(win, offset, !note.flick || swipeDirOk);
      label = res.label;
      desc = res.desc;
    } else {
      const distance = Math.abs(offset);
      const pWin = note.critical ? timing.critPerfect : timing.normalPerfect;
      const grWin = note.critical ? timing.critGreat : timing.normalGreat;
      const gdWin = note.critical ? timing.critGood : timing.normalGood;
      const badEarly = note.critical ? timing.critBad : timing.normalBad;
      const badLate = note.flick ? timing.flickLateBad : badEarly;
      if (distance <= pWin) label = (note.flick && !swipeDirOk) ? 'GREAT' : 'PERFECT';
      else if (distance <= grWin) label = 'GREAT';
      else if (distance <= gdWin) label = 'GOOD';
      else if ((offset >= 0 && offset <= badEarly) || (offset < 0 && -offset <= badLate)) label = 'BAD';
      else label = 'MISS';
    }

    let seKey = null;
    let bumped = false;
    if (label === 'PERFECT') {
      seKey = note.critical ? 'liveCritical' : 'livePerfect';
      combo += 1;
      hitCount += 1;
      bumped = true;
    } else if (label === 'GREAT') {
      seKey = 'liveGreat';
      combo += 1;
      hitCount += 1;
      bumped = true;
      life = Math.max(0, life - getLifePenalty('GREAT'));
    } else if (label === 'GOOD') {
      seKey = 'liveGood';
      combo = 0;
      hitCount += 1;
      life = Math.max(0, life - getLifePenalty('GOOD'));
    } else if (label === 'BAD') {
      seKey = 'liveGood';
      combo = 0;
      hitCount += 1;
      life = Math.max(0, life - getLifePenalty('BAD'));
    } else {
      combo = 0;
      life = Math.max(0, life - getLifePenalty('MISS'));
    }

    const points = nextNotePoints(label);
    if (note.isHold) {
      if (label === 'MISS') {
        note.headState = 'missed';
        note.holdState = 'release';
        note.node?.remove();
        note.node = null;
        judgeCounts.MISS += 1;
      } else {
        note.headState = 'hit';
        note.holdState = 'input';
        note.graceStartedAt = 0;
        note.holding = true;
        note.lastHeldAt = elapsed;
        note.lastSparkAt = now;
        judgeCounts[label] += 1;
      }
    } else {
      note.resolved = true;
      cleanupNoteNodes(note);
      judgeCounts[label] += 1;
    }

    if (label !== 'PERFECT' && label !== 'MISS') {
      const isFast = desc ? desc === 'FAST' : offset > 0;
      const isLate = desc ? desc === 'LATE' : offset < 0;
      if (isFast) timingCounts.fast += 1;
      else if (isLate) timingCounts.late += 1;
    }
    bestCombo = Math.max(bestCombo, combo);
    score += points;
    rhythmValues(points, bumped);
    if (label !== 'MISS') {
      spawnTapBurst(note.lane, note.critical, false, note.w || 1);
      if (soundEnabled && seKey) playSe(seKey, 0.78);
    }
    showJudgement(label, now, offset, desc);
    checkBossLifeFail();
  }

  function strike12k(touchLane, extraRadius = 0, isFlickSwipe = false, swipeDx = 0, swipeDy = -20) {
    if (!running || paused || autoLiveRun) return false;
    const now = performance.now();
    const elapsed = (now - startedAt) - liveSettings.offset;

    // 1. If swiping/flicking, resolve ALL active flick-tail slides in window whose widened hitbox covers touchLane
    if (isFlickSwipe) {
      let flickedAny = false;
      for (let i = activeNoteCursor; i < notes.length; i += 1) {
        const entry = notes[i];
        if (entry.at > elapsed) break;
        if (entry.isHold && entry.tailFlick && !entry.resolved && entry.headState !== 'pending') {
          const deltaTail = entry.endAt - elapsed;
          const tailPt = entry.points ? entry.points[entry.points.length - 1] : { lane: entry.lane, w: entry.w || 1 };
          const off = JUDGE_LANE_OFFSET_FLICK + extraRadius;
          if (
            deltaTail <= timing.holdEndEarlyBad
            && deltaTail >= -timing.holdEndLateBad
            && touchLane >= tailPt.lane - off
            && touchLane <= tailPt.lane + tailPt.w + off
          ) {
            const dirOk = isFlickDirectionValid(entry.tailFlick, swipeDx, swipeDy);
            resolveHoldTail(entry, now, judgeHoldEnd(deltaTail, dirOk), deltaTail);
            flickedAny = true;
          }
        }
      }
      if (flickedAny) return true;
    }

    // 2. Collect ALL unresolved pending notes in timing window whose OpenSekai widened hitbox covers touchLane
    // Official PJSK Flick rule: standalone Flick notes MUST be swiped (tapping without swiping never judges them).
    const candidates = [];
    for (let i = activeNoteCursor; i < notes.length; i += 1) {
      const entry = notes[i];
      if (entry.at - elapsed > timing.hitWindow) break;
      if (entry.resolved || entry.headState !== 'pending') continue;
      if (isFlickSwipe ? !entry.flick : Boolean(entry.flick)) continue;
      const offset = entry.at - elapsed;
      const lateLim = entry.flick ? timing.flickLateBad : timing.hitWindow;
      if (offset <= timing.hitWindow && offset >= -lateLim) {
        const off = getNoteLaneOffset(entry) + extraRadius;
        const nMin = entry.lane - off;
        const nMax = entry.lane + (entry.w || 1) + off;
        if (touchLane >= nMin && touchLane <= nMax) {
          candidates.push(entry);
        }
      }
    }

    // OpenSekai PickForOneFinger + Shared-Boundary Multi-Note Judgement:
    // Prefer a GREAT/PERFECT note over an expired GOOD/BAD note, then judge ALL simultaneous notes
    // within 14ms of targetAt so placing a finger between two adjacent tracks hits BOTH tracks at once!
    if (candidates.length > 0) {
      let target = candidates[0];
      const targetGr = target.critical ? timing.critGreat : timing.normalGreat;
      if (Math.abs(target.at - elapsed) > targetGr) {
        for (let k = 1; k < candidates.length; k += 1) {
          const c = candidates[k];
          const cGr = c.critical ? timing.critGreat : timing.normalGreat;
          if (Math.abs(c.at - elapsed) <= cGr) {
            target = c;
            break;
          }
        }
      }
      const targetAt = target.at;
      for (const entry of candidates) {
        if (Math.abs(entry.at - targetAt) <= 14) {
          const dirOk = entry.flick ? isFlickDirectionValid(entry.flick, swipeDx, swipeDy) : true;
          judgeSingleNoteHit(entry, now, elapsed, dirOk);
        }
      }
      return true;
    }

    // 3. Mid-hold catch-up: catch ALL unheld active holds overlapping touchLane
    if (!isFlickSwipe) {
      let caughtAny = false;
      for (let i = activeNoteCursor; i < notes.length; i += 1) {
        const entry = notes[i];
        if (entry.at > elapsed) break;
        if (entry.isHold && !entry.resolved && entry.headState !== 'pending' && !entry.holding && elapsed <= entry.endAt + timing.holdEndLateBad) {
          const sp = samplePathAt(entry.points, elapsed);
          const off = JUDGE_LANE_OFFSET_LONG + extraRadius;
          if (touchLane >= sp.lane - off && touchLane <= sp.lane + sp.w + off) {
            entry.holding = true;
            entry.lastHeldAt = now;
            entry.lastSparkAt = now;
            spawnTapBurst(sp.lane, entry.critical, true, sp.w);
            triggerLaneFlash(sp.lane, entry.critical, sp.w);
            caughtAny = true;
          }
        }
      }
      return caughtAny;
    }
    return false;
  }

  // ====== SONG SELECT, READY SCREEN & PRE-LIVE INTRO INTERACTIONS ======
  for (const card of document.querySelectorAll('#ss-jacket-grid .song-item')) {
    card.addEventListener('click', () => {
      const sid = card.dataset.song;
      if (sid) selectSong(sid);
    });
    card.addEventListener('dblclick', () => {
      const sid = card.dataset.song;
      if (sid) selectSong(sid);
      if (!isDiffUnlocked(songData.id, selectedDiff)) {
        playSe('cancel');
        return;
      }
      setSongSelectMode('ready');
    });
  }

  for (const btn of document.querySelectorAll('#ss-diff-row .diff-circle')) {
    btn.addEventListener('click', () => {
      const id = btn.dataset.diff;
      if (!songData.diffs[id]) return;
      selectedDiff = id;
      selectedDiffBySong[activeSongId] = id;
      renderSongSelect();
    });
  }

  $('ss-back-btn')?.addEventListener('click', () => {
    cancelReadyCountdown();
    if (ssMode === 'ready') {
      setSongSelectMode('select');
    } else {
      show('arcade');
    }
  });

  // Image 6 -> Image 7: clicking "确定" switches to Ready mode with Play & Settings!
  $('ss-confirm-btn')?.addEventListener('click', () => {
    if (!isDiffUnlocked(songData.id, selectedDiff)) {
      playSe('cancel');
      return;
    }
    setSongSelectMode('ready');
  });
  $('ss-start-live-btn')?.addEventListener('click', () => {
    cancelReadyCountdown();
    primeLiveSongAudio();
    triggerWhiteFlash();
    show('rhythm');
  });
  $('ss-ready-auto-btn')?.addEventListener('click', () => {
    if (!isAutoAllowedForChart(songData.id, selectedDiff)) {
      playSe('cancel');
      return;
    }
    autoLiveEnabled = !autoLiveEnabled;
    syncAutoLiveUi();
  });
  $('ss-ready-anomaly-btn')?.addEventListener('click', () => {
    if (!bossState.younithmUnlocked || songData.id !== 'you_and_aizu' || selectedDiff !== 'master' || cutsceneActive) return;
    cancelReadyCountdown();
    playCutscene('unlock', () => {
      if (screen === 'songselect') {
        syncBgmForScreen('songselect');
        if (songData?.audioUrl && audioState.enabled) void preloadSongBuffer(songData.audioUrl);
      }
    }, { skippable: true });
  });
  $('ss-ready-settings-btn')?.addEventListener('click', openSettingsModal);

  // Top-right ≡ opens subtle Malody .mc & Audio utility modal
  $('ss-menu-btn')?.addEventListener('click', openImportModal);
  $('import-close')?.addEventListener('click', closeImportModal);
  $('import-ok')?.addEventListener('click', closeImportModal);

  $('ss-import-mc-btn')?.addEventListener('click', () => {
    $('ss-mc-file')?.click();
  });
  $('ss-mc-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseMalodyChart(text);
      const diff = getActiveDiff();
      if (parsed.title) songData.title = parsed.title;
      if (parsed.artist) songData.artist = parsed.artist;
      if (parsed.creator) songData.charter = parsed.creator;
      if (parsed.level) diff.level = parsed.level;
      diff.notes = parsed.notes;
      diff.beatMs = parsed.beatMs;
      diff.audioLeadInMs = parsed.audioLeadInMs;
      diff.sv = parsed.sv || [[0, 1.0]];
      diff.custom = true;
      // A user-imported chart replaces the official one in memory; after launch it must not write records
      // or unlock HOPE/ADIEU/YOUNITHM (same rule as AUTO spectator mode).
      diff.imported = true;
      playSe('happy');
      renderSongSelect();
    } catch (err) {
      playSe('sad');
      if ($('ss-import-status')) {
        $('ss-import-status').textContent = `导入失败：${err?.message || '请确认是 Malody 4K (.mc) JSON 文件'}`;
      }
    }
  });

  $('ss-audio-btn')?.addEventListener('click', () => $('ss-audio-file')?.click());
  $('ss-audio-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (songData.audioUrl) URL.revokeObjectURL(songData.audioUrl);
    songData.audioUrl = URL.createObjectURL(file);
    songData.audioName = file.name;
    playSe('happy');
    renderSongSelect();
  });

  // Tap Pre-Live Intro to skip wait and enter gameplay immediately
  startOverlay?.addEventListener('click', () => {
    if (screen === 'rhythm' && !running && rhythmScreen?.dataset.livePhase === 'intro') {
      clearIntroTimers();
      beginRhythm();
    }
  });
  // Tap End-of-Live banner to jump straight to Result screen
  endBanner?.addEventListener('click', () => {
    if (pendingResultFn) pendingResultFn();
  });

  $('pause-settings')?.addEventListener('click', () => {
    closePauseModal();
    openSettingsModal();
  });
  $('clear-settings')?.addEventListener('click', openSettingsModal);
  $('settings-close')?.addEventListener('click', closeSettingsModal);
  $('settings-ok')?.addEventListener('click', closeSettingsModal);
  $('settings-reset')?.addEventListener('click', () => {
    Object.assign(liveSettings, defaultLiveSettings);
    saveLiveSettings();
    applyLiveSettings();
  });
  for (const btn of document.querySelectorAll('[data-step]')) {
    btn.addEventListener('click', () => {
      const key = btn.dataset.step;
      const delta = Number(btn.dataset.delta);
      if (key === 'speed') liveSettings.speed = Math.min(12, Math.max(1, Math.round((liveSettings.speed + delta) * 10) / 10));
      if (key === 'offset') liveSettings.offset = Math.min(150, Math.max(-150, liveSettings.offset + delta));
      if (key === 'cover') liveSettings.cover = Math.min(60, Math.max(0, liveSettings.cover + delta));
      if (key === 'holdAlpha') liveSettings.holdAlpha = Math.min(100, Math.max(20, liveSettings.holdAlpha + delta));
      if (key === 'bgBright') liveSettings.bgBright = Math.min(100, Math.max(10, liveSettings.bgBright + delta));
      if (key === 'laneAlpha') liveSettings.laneAlpha = Math.min(100, Math.max(20, liveSettings.laneAlpha + delta));
      saveLiveSettings();
      applyLiveSettings();
    });
  }
  for (const pair of document.querySelectorAll('[data-toggle-key]')) {
    const key = pair.dataset.toggleKey;
    for (const btn of pair.querySelectorAll('.ps-radio')) {
      btn.addEventListener('click', () => {
        liveSettings[key] = btn.dataset.val === 'true';
        saveLiveSettings();
        applyLiveSettings();
      });
    }
  }
  $('clear-retry')?.addEventListener('click', () => {
    if (pendingBossUnlock) {
      // The earned unlock is a one-time story beat: the anomaly takes over instead of a plain retry.
      runBossUnlockSequence();
      return;
    }
    primeLiveSongAudio();
    triggerWhiteFlash();
    launchLiveWithIntro();
  });
  function leaveResultScreen() {
    if (pendingBossUnlock) {
      runBossUnlockSequence();
      return;
    }
    stopRhythm();
    setSongSelectMode('select');
    show('songselect');
  }
  $('clear-quit')?.addEventListener('click', leaveResultScreen);
  $('rhythm-pause-btn')?.addEventListener('click', openPause);
  $('pause-resume')?.addEventListener('click', resumeFromPause);
  $('pause-retry')?.addEventListener('click', openRetryModal);
  $('retry-cancel')?.addEventListener('click', () => {
    closeRetryModal();
    openPause();
  });
  $('retry-cancel-x')?.addEventListener('click', () => {
    closeRetryModal();
    openPause();
  });
  $('retry-confirm')?.addEventListener('click', () => {
    closeRetryModal();
    primeLiveSongAudio();
    triggerWhiteFlash();
    launchLiveWithIntro();
  });
  $('pause-quit')?.addEventListener('click', () => {
    closeRetryModal();
    closePauseModal();
    stopRhythm();
    setSongSelectMode('select');
    show('songselect');
  });
  const keyLanes = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
  const keyLanes12k = ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'];
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && window.finaleBack()) {
      event.preventDefault();
      return;
    }
    if (screen !== 'rhythm' || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (event.code === 'Space') {
      event.preventDefault();
      strike12k(6, 6, true);
      return;
    }
    if (songData.keyScheme === '4k') {
      const col = keyLanes.indexOf(event.code);
      if (col >= 0) {
        event.preventDefault();
        heldKeys.add(col);
        setPadState();
        const centerLane = col * 3 + 1.0;
        pendingTouchEvents.push({
          touchId: 1000 + col,
          phase: 'began',
          centerLane,
          prevCenterLane: centerLane,
          domDx: 0,
          domDy: 0,
          dtMs: 0,
          timeStamp: event.timeStamp || performance.now(),
        });
        return;
      }
    }
    const zone = keyLanes12k.indexOf(event.code);
    if (zone < 0) return;
    event.preventDefault();
    heldKeys12k.add(zone);
    setPadState();
    const zCenter = zone * 2 + 0.5;
    pendingTouchEvents.push({
      touchId: 2000 + zone,
      phase: 'began',
      centerLane: zCenter,
      prevCenterLane: zCenter,
      domDx: 0,
      domDy: 0,
      dtMs: 0,
      timeStamp: event.timeStamp || performance.now(),
    });
  });
  document.addEventListener('keyup', (event) => {
    const col = keyLanes.indexOf(event.code);
    if (col >= 0 && heldKeys.has(col)) {
      heldKeys.delete(col);
      setPadState();
      const centerLane = col * 3 + 1.0;
      pendingTouchEvents.push({
        touchId: 1000 + col,
        phase: 'end',
        centerLane,
        prevCenterLane: centerLane,
        domDx: 0,
        domDy: 0,
        dtMs: 0,
        timeStamp: event.timeStamp || performance.now(),
      });
    }
    const zone = keyLanes12k.indexOf(event.code);
    if (zone >= 0 && heldKeys12k.has(zone)) {
      heldKeys12k.delete(zone);
      setPadState();
      const zCenter = zone * 2 + 0.5;
      pendingTouchEvents.push({
        touchId: 2000 + zone,
        phase: 'end',
        centerLane: zCenter,
        prevCenterLane: zCenter,
        domDx: 0,
        domDy: 0,
        dtMs: 0,
        timeStamp: event.timeStamp || performance.now(),
      });
    }
  });
  // Exact Collinear Perspective Multi-Touch Handler (OpenSekai TouchLane + LiveInputRouter!)
  function clientPointToNormX(clientX, clientY) {
    const rect = noteField.getBoundingClientRect();
    const xPct = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const yPct = ((clientY - rect.top) / Math.max(1, rect.height)) * 100;
    const sTouch = Math.max(0.28, (yPct - laneGeo.yVanish) / (laneGeo.yJudge - laneGeo.yVanish));
    const wAtY = sTouch * laneGeo.wJudge;
    return (xPct - 50) / wAtY + 0.5;
  }

  if (touchSurfaceEl) {
    touchSurfaceEl.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      try { touchSurfaceEl.setPointerCapture?.(event.pointerId); } catch {}
      const normX = clientPointToNormX(event.clientX, event.clientY);
      const edgeLane = Math.max(-1.5, Math.min(13.5, normX * 12));
      const centerLane = edgeLane - 0.5; // OpenSekai lane-center coordinate (0..11)
      const ts = event.timeStamp || performance.now();
      activeTouches12k.set(event.pointerId, {
        lane: Math.max(0, Math.min(12, edgeLane)),
        centerLane,
        lastX: event.clientX,
        lastY: event.clientY,
        lastTimeStamp: ts,
        flickAccX: 0,
        flickAccY: 0,
        flickWinStartMs: null,
      });
      setPadState();
      pendingTouchEvents.push({
        touchId: event.pointerId,
        phase: 'began',
        centerLane,
        prevCenterLane: centerLane,
        domDx: 0,
        domDy: 0,
        dtMs: 0,
        timeStamp: ts,
      });
    });
    touchSurfaceEl.addEventListener('pointermove', (event) => {
      const pt = activeTouches12k.get(event.pointerId);
      if (!pt) return;
      const samples = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : null;
      const list = (samples && samples.length > 0) ? samples : [event];
      for (let i = 0; i < list.length; i += 1) {
        const s = list[i];
        const normX = clientPointToNormX(s.clientX, s.clientY);
        const edgeLane = Math.max(-1.5, Math.min(13.5, normX * 12));
        const centerLane = edgeLane - 0.5;
        const prevCenterLane = pt.centerLane;
        const domDx = s.clientX - pt.lastX;
        const domDy = s.clientY - pt.lastY;
        const ts = s.timeStamp || performance.now();
        const dtMs = Math.max(0, ts - pt.lastTimeStamp);
        pt.lane = Math.max(0, Math.min(12, edgeLane));
        pt.centerLane = centerLane;
        pt.lastX = s.clientX;
        pt.lastY = s.clientY;
        pt.lastTimeStamp = ts;
        pendingTouchEvents.push({
          touchId: event.pointerId,
          phase: 'move',
          centerLane,
          prevCenterLane,
          domDx,
          domDy,
          dtMs,
          timeStamp: ts,
        });
      }
      setPadState();
    });
    const releaseTouch = (event) => {
      const pt = activeTouches12k.get(event.pointerId);
      if (pt) {
        const ts = event.timeStamp || performance.now();
        pendingTouchEvents.push({
          touchId: event.pointerId,
          phase: event.type === 'pointercancel' ? 'cancel' : 'end',
          centerLane: pt.centerLane,
          prevCenterLane: pt.centerLane,
          domDx: (event.clientX ?? pt.lastX) - pt.lastX,
          domDy: (event.clientY ?? pt.lastY) - pt.lastY,
          dtMs: Math.max(0, ts - pt.lastTimeStamp),
          timeStamp: ts,
        });
      }
      pointerLanes.delete(event.pointerId);
      activeTouches12k.delete(event.pointerId);
      setPadState();
    };
    touchSurfaceEl.addEventListener('pointerup', releaseTouch);
    touchSurfaceEl.addEventListener('pointercancel', releaseTouch);
    touchSurfaceEl.addEventListener('lostpointercapture', releaseTouch);
  }

  function show(target, focus = true) {
    const active = screens.find((section) => section.dataset.screen === target);
    if (!active) return;
    if (screen !== target) {
      if (screen === 'story') {
        closeHistory();
        closeSkipDialog();
        closeModalEl(completeDialog);
        setDrawerOpen(false);
        setAutoplay(false);
        setFastForward(false);
        finishTypewriter();
        setStoryUiHidden(false);
      }
      if (screen === 'rhythm') stopRhythm();
      if (screen === 'songselect') cancelReadyCountdown();
      if (target === 'songselect' && !pendingReadyCountdown) ssMode = 'select';
    }
    screen = target;
    for (const section of screens) section.hidden = section !== active;
    syncBgmForScreen(target);
    if (target === 'title') syncPlayerNameUi();
    if (target === 'register') {
      const inp = $('register-name-input');
      if (inp) inp.value = getPlayerName();
    }
    if (target === 'home') syncHomeDock();
    if (target === 'storyselect') syncStorySelectUi();
    if (target === 'story') {
      renderStory();
      storyState.started = true;
      saveStory();
    }
    if (target === 'quiz') renderQuiz();
    if (target === 'songselect') {
      applyLiveSettings();
      const shouldStartCountdown = pendingReadyCountdown;
      pendingReadyCountdown = false;
      setSongSelectMode(shouldStartCountdown ? 'ready' : ssMode);
      if (shouldStartCountdown) startReadyCountdown(10);
      if (songData.audioUrl && audioState.enabled) void preloadSongBuffer(songData.audioUrl);
      // An ADIEU FC/AP whose unlock cutscene never played (app killed on the result screen)
      if (bossState.unlockPending && !bossState.younithmUnlocked && !cutsceneActive) {
        cancelReadyCountdown();
        window.setTimeout(() => {
          if (screen === 'songselect' && bossState.unlockPending && !cutsceneActive) runBossUnlockSequence();
        }, 450);
      }
    }
    if (target === 'rhythm' && !running) {
      launchLiveWithIntro();
    }
    syncGlitchTicker();
    if (!focus) return;
    const heading = active.querySelector('h1, h2, [data-heading]');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }

  for (const button of document.querySelectorAll('[data-go]')) {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      show(button.dataset.go);
    });
  }

  window.finaleBack = () => {
    if (cutsceneActive) return true;
    if (isModalOpen(titleResetDialog)) {
      closeModalEl(titleResetDialog);
      return true;
    }
    if (isModalOpen(titleMenuDialog)) {
      closeModalEl(titleMenuDialog);
      return true;
    }
    if (isModalOpen(epInfoDialog)) {
      closeModalEl(epInfoDialog);
      return true;
    }
    if (isModalOpen(completeDialog)) {
      closeModalEl(completeDialog);
      show('storyselect');
      return true;
    }
    if (historyIsOpen()) {
      closeHistory();
      return true;
    }
    if (skipDialogIsOpen()) {
      closeSkipDialog();
      return true;
    }
    if (storyDrawer && !storyDrawer.hidden) {
      setDrawerOpen(false);
      return true;
    }
    if (importIsOpen()) {
      closeImportModal();
      return true;
    }
    if (settingsIsOpen()) {
      closeSettingsModal();
      return true;
    }
    if (retryIsOpen()) {
      closeRetryModal();
      openPause();
      return true;
    }
    if (pauseIsOpen()) {
      resumeFromPause();
      return true;
    }
    if (screen === 'rhythm' && running && !paused) {
      openPause();
      return true;
    }
    if (screen === 'title' || screen === 'home') return false;
    if (screen === 'register') {
      show('title');
      return true;
    }
    if (screen === 'story') {
      show('storyselect');
      return true;
    }
    if (screen === 'storyselect') {
      show('home');
      return true;
    }
    if (screen === 'songselect' && ssMode === 'ready') {
      setSongSelectMode('select');
      return true;
    }
    if (screen === 'rhythm') {
      // End banner -> jump to the result instead of discarding it; result -> same as 「继续」
      // (keeps an earned YOUNITHM unlock from being skipped by the Android back key).
      if (pendingResultFn) {
        pendingResultFn();
        return true;
      }
      if (rhythmScreen?.dataset.livePhase === 'result') {
        leaveResultScreen();
        return true;
      }
      setSongSelectMode('select');
      show('songselect');
      return true;
    }
    show(screen === 'quiz' || screen === 'songselect' ? 'arcade' : 'home');
    return true;
  };

  window.addEventListener('blur', () => {
    heldKeys.clear();
    heldKeys12k.clear();
    pointerLanes.clear();
    activeTouches12k.clear();
    pendingTouchEvents.length = 0;
    judgedTouchTimes.clear();
    setPadState();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (audioState.bgmEl) audioState.bgmEl.pause();
      setAutoplay(false);
      setFastForward(false);
      if (screen === 'rhythm') {
        if (running && !paused) {
          openPause();
        } else if (!running && rhythmScreen?.dataset.livePhase === 'intro') {
          window.clearTimeout(introTimer);
          window.clearTimeout(introFadeTimer);
          introTimer = 0;
          introFadeTimer = 0;
          startOverlay?.classList.remove('is-fading');
          introPausedInBg = true;
        }
      }
    } else {
      resumeAllAudio();
      if (introPausedInBg && screen === 'rhythm' && !running && rhythmScreen?.dataset.livePhase === 'intro') {
        scheduleIntroFinish(800);
      }
    }
  });
  window.addEventListener('focus', () => {
    if (!document.hidden && audioState.unlocked) resumeAllAudio();
  });
  window.addEventListener('pageshow', () => {
    if (!document.hidden && audioState.unlocked) resumeAllAudio();
  });

  setSongSelectMode('select');
  saveStory();
  show('title', false);
})();
