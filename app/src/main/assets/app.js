(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const screens = [...document.querySelectorAll('[data-screen]')];
  const storageKey = 'rank-finale:story:v1';
  let screen = 'home';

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

  const choiceLines = {
    archive: '那就留一页给曾经的我们。以后有人翻到这里，就知道有一群人曾在同一个晚上等着开下一局。',
    next: '那就留一页空白吧。下一句写什么，等聊天框里有人先开口。',
  };

  const story = [
    { scene: 'arrival', chapter: '开场', location: '匹配结束之后', voice: 'system', line: '活动开场前，群里还在聊刚打完的一局。记录员翻到相册第一页，那时小窝里只有十几个人。' },
    { scene: 'arrival', chapter: '开场', location: '匹配结束之后', voice: 'archivist', line: '以前刷一下群成员列表就到底了。现在有四百多人，我下滑半天还在找熟悉的头像。' },
    { scene: 'arrival', chapter: '开场', location: '匹配结束之后', voice: 'host', line: '有些人是打完排位才认识的。那时候我们哪想过，会一起办这么多次活动？' },
    { scene: 'archive', chapter: '回顾', location: '小窝档案室', voice: 'system', line: '一年多里，大家办过四次活动。记录员把四次活动的资料放在一起，空出第五格。' },
    { scene: 'archive', chapter: '回顾', location: '小窝档案室', voice: 'archivist', line: '第五格写什么？以前填的都是「下次再来」。' },
    { scene: 'archive', chapter: '回顾', location: '小窝档案室', voice: 'host', line: '这次就写「终章」吧。排位变了，我们也想歇一歇，把最后一次活动办完。' },
    { scene: 'finale', chapter: '终章', location: '终章活动现场', voice: 'host', line: '之后，群留着，进群审核也照旧。活动结束后，没有排班和下一期的安排，大家想聊的时候还可以来。' },
    { scene: 'finale', chapter: '终章', location: '终章活动现场', voice: 'archivist', line: '第五格还差最后一行。要留给谁？', choice: true },
    { scene: 'finale', chapter: '终章', location: '终章活动现场', voice: 'archivist', line: choiceLines },
    { scene: 'finale', chapter: '终章', location: '终章活动现场', voice: 'system', line: '相册合上之前，群里又跳出一条新消息。\n「有人下一把吗？」' },
  ];
  const speakers = { system: '旁白', archivist: '记录员', host: '主持人' };
  const choiceOptions = [
    { id: 'archive', label: '留给曾经在这里的人' },
    { id: 'next', label: '留给下一条群消息' },
  ];

  function restoreStory() {
    const initial = { index: 0, furthest: 0, choice: null, started: false };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (!saved || !Number.isInteger(saved.index) || !Number.isInteger(saved.furthest)) return initial;
      const choice = Object.hasOwn(choiceLines, saved.choice) ? saved.choice : null;
      const maxIndex = choice ? story.length - 1 : story.findIndex((entry) => entry.choice);
      const index = Math.max(0, Math.min(saved.index, maxIndex));
      return { index, furthest: Math.max(index, Math.min(saved.furthest, maxIndex)), choice, started: Boolean(saved.started) };
    } catch {
      return initial;
    }
  }

  const storyState = restoreStory();
  let autoTimer = 0;
  let autoplay = false;
  const historyDialog = $('history-dialog');
  const autoButton = $('story-auto');

  function saveStory() {
    try { localStorage.setItem(storageKey, JSON.stringify(storyState)); } catch { /* Continue without storage. */ }
    if ($('home-resume')) {
      const label = $('home-resume').querySelector('[data-resume-label]') || $('home-resume');
      label.textContent = storyState.started ? '继续阅读' : '开始阅读';
    }
  }

  function storyLine(entry) {
    return typeof entry.line === 'string' ? entry.line : entry.line[storyState.choice] || '';
  }

  function renderStory() {
    const entry = story[storyState.index];
    $('story-location').textContent = entry.location;
    $('story-chapter').textContent = entry.chapter;
    $('story-speaker').textContent = speakers[entry.voice];
    $('story-text').textContent = storyLine(entry);
    $('story-progress').textContent = `${String(storyState.index + 1).padStart(2, '0')} / ${String(story.length).padStart(2, '0')}`;
    if ($('story-stage')) {
      $('story-stage').dataset.scene = entry.scene;
      $('story-stage').dataset.speaker = entry.voice;
    }
    $('story-prev').disabled = storyState.index === 0;
    const nextButton = $('story-next');
    buttonText(nextButton, storyState.index === story.length - 1 ? '去玩小游戏' : '下一句');
    nextButton.disabled = Boolean(entry.choice);
    const choices = $('story-choices');
    choices.hidden = !entry.choice;
    choices.replaceChildren();
    if (entry.choice) {
      for (const option of choiceOptions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'choice-option';
        button.textContent = option.label;
        button.addEventListener('click', () => {
          storyState.choice = option.id;
          setStoryIndex(storyState.index + 1);
        });
        choices.append(button);
      }
    }
  }

  function setAutoplay(enabled) {
    window.clearTimeout(autoTimer);
    autoplay = enabled;
    autoButton.setAttribute('aria-pressed', String(enabled));
    buttonText(autoButton, enabled ? '停止自动' : '自动播放');
    if (!enabled || screen !== 'story') return;
    const entry = story[storyState.index];
    if (entry.choice || storyState.index === story.length - 1) {
      setAutoplay(false);
      return;
    }
    const duration = Math.min(7000, Math.max(2100, 850 + storyLine(entry).length * 82));
    autoTimer = window.setTimeout(() => setStoryIndex(storyState.index + 1), duration);
  }

  function setStoryIndex(index) {
    storyState.index = index;
    storyState.furthest = Math.max(index, storyState.furthest);
    storyState.started = true;
    renderStory();
    saveStory();
    setAutoplay(autoplay);
  }

  function closeHistory() {
    if (typeof historyDialog.close === 'function') {
      if (historyDialog.open) historyDialog.close();
    } else {
      historyDialog.hidden = true;
    }
  }

  function historyIsOpen() {
    return typeof historyDialog.close === 'function' ? historyDialog.open : !historyDialog.hidden;
  }

  function openHistory() {
    setAutoplay(false);
    const list = $('history-list');
    const entries = story.slice(0, storyState.furthest + 1).map((entry) => {
      const item = document.createElement('li');
      item.className = 'history-entry';
      const name = document.createElement('strong');
      name.textContent = speakers[entry.voice];
      const content = document.createElement('p');
      content.textContent = storyLine(entry);
      item.append(name, content);
      return item;
    });
    list.replaceChildren(...entries);
    historyDialog.hidden = false;
    if (typeof historyDialog.showModal === 'function' && !historyDialog.open) historyDialog.showModal();
  }

  $('story-prev').addEventListener('click', () => {
    if (storyState.index > 0) setStoryIndex(storyState.index - 1);
  });
  $('story-next').addEventListener('click', () => {
    if (storyState.index === story.length - 1) show('arcade');
    else if (!story[storyState.index].choice) setStoryIndex(storyState.index + 1);
  });
  $('story-restart')?.addEventListener('click', () => {
    closeHistory();
    storyState.choice = null;
    storyState.furthest = 0;
    setAutoplay(false);
    setStoryIndex(0);
  });
  autoButton.addEventListener('click', () => setAutoplay(!autoplay));
  $('story-history').addEventListener('click', openHistory);
  $('history-close').addEventListener('click', closeHistory);
  historyDialog.addEventListener('click', (event) => {
    if (event.target !== historyDialog || !historyDialog.open) return;
    const rect = historyDialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeHistory();
  });

  const quiz = [
    { line: '我给每张截图都补上了日期。猜猜哪一张拍在活动开始前？', speaker: '小册', options: ['小阶', '小册', '阿拍'], clue: '小册负责整理活动记录。' },
    { line: '最后一拍别抢，先跟着我数。四、三、二、一！', speaker: '阿拍', options: ['阿拍', '小阶', '小册'], clue: '阿拍负责练习时的节拍提示。' },
    { line: '再等最后一个人进来，我把今晚的房间号发一遍。', speaker: '小阶', options: ['小册', '阿拍', '小阶'], clue: '小阶负责组织大家集合。' },
  ];
  const quizState = { index: 0, score: 0, selected: null };

  function renderQuiz() {
    const question = quiz[quizState.index];
    $('quiz-progress').textContent = question ? `${quizState.index + 1} / ${quiz.length}` : '练习结束';
    $('quiz-quote').textContent = question ? question.line : `猜中了 ${quizState.score} / ${quiz.length} 句`;
    const feedback = $('quiz-feedback');
    const hasAnswer = quizState.selected !== null;
    feedback.textContent = !question ? '再玩一次，试着全猜对。'
      : !hasAnswer ? '小册整理记录，阿拍提示节拍，小阶组织集合。'
      : quizState.selected === question.speaker ? `答对了。${question.clue}`
      : `这句是${question.speaker}说的。${question.clue}`;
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
      letter.textContent = 'ABC'[index];
      const label = document.createElement('span');
      label.className = 'quiz-name';
      label.textContent = name;
      button.append(letter, label);
      button.addEventListener('click', () => {
        if (quizState.selected !== null) return;
        quizState.selected = name;
        if (name === question.speaker) quizState.score += 1;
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
    renderQuiz();
    const focus = $('quiz-options').querySelector('button') || $('quiz-restart');
    focus.focus();
  });
  $('quiz-restart').addEventListener('click', () => {
    Object.assign(quizState, { index: 0, score: 0, selected: null });
    renderQuiz();
  });

  const noteField = $('rhythm-notes');
  const rhythmButton = $('rhythm-start');
  const soundButton = $('rhythm-sound');
  const pads = [...document.querySelectorAll('button[data-lane]')];
  const lanes = Array.from({ length: 4 }, (_, index) => $(`rhythm-lane-${index}`));
  const timing = { beat: 500, lead: 1300, firstNote: 2000, window: 145, hitLine: 82 };
  const pattern = [
    [0], [1], [2], [3], [1], [2], [0], [3],
    [0, 3], [1], [2], [0], [2], [1], [3], [1, 2],
    [2], [1], [0], [3], [0, 3], [2], [1], [0],
    [3], [1], [2], [0, 3], [1], [2], [0], [1, 2],
  ];
  const notes = [];
  const heldKeys = new Set();
  const pointerLanes = new Map();
  let frameId = 0;
  let running = false;
  let startedAt = 0;
  let audioContext;
  let soundEnabled = true;
  let nextBeat = 0;
  let judgement = '';
  let judgementExpiresAt = 0;
  let score = 0;
  let combo = 0;
  let bestCombo = 0;
  let hitCount = 0;

  function rhythmStatus(status) {
    const target = $('rhythm-status');
    if (target.textContent !== status) target.textContent = status;
  }

  function rhythmLabel(label) {
    buttonText(rhythmButton, label);
  }

  function rhythmValues() {
    $('rhythm-score').textContent = String(score).padStart(5, '0');
    $('rhythm-combo').textContent = String(combo);
  }

  function synthOn() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!soundEnabled || !Context) return;
    try {
      audioContext ||= new Context();
      void audioContext.resume().catch(() => {});
    } catch {
      // The practice remains playable from visual timing alone.
    }
  }

  function tone(pitch = 464, volume = 0.12) {
    if (!soundEnabled || audioContext?.state !== 'running') return;
    const start = audioContext.currentTime;
    const osc = audioContext.createOscillator();
    const gain = audioContext.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch, start);
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.1);
    osc.connect(gain);
    gain.connect(audioContext.destination);
    osc.addEventListener('ended', () => {
      osc.disconnect();
      gain.disconnect();
    });
    osc.start(start);
    osc.stop(start + 0.11);
  }

  function setPadState() {
    for (const pad of pads) {
      const lane = Number(pad.dataset.lane);
      pad.classList.toggle('is-pressed', heldKeys.has(lane) || [...pointerLanes.values()].includes(lane));
    }
  }

  function stopRhythm() {
    running = false;
    cancelAnimationFrame(frameId);
    frameId = 0;
    notes.splice(0);
    for (const lane of lanes) {
      for (const node of lane.querySelectorAll('.rhythm-note')) node.remove();
    }
    noteField.dataset.active = 'false';
    heldKeys.clear();
    pointerLanes.clear();
    setPadState();
    rhythmLabel('开始练习');
    if (audioContext?.state === 'running') void audioContext.suspend().catch(() => {});
  }

  function beginRhythm() {
    stopRhythm();
    score = 0;
    combo = 0;
    bestCombo = 0;
    hitCount = 0;
    judgement = '';
    judgementExpiresAt = 0;
    nextBeat = timing.beat;
    let beatIndex = 0;
    for (const chord of pattern) {
      for (const lane of chord) notes.push({ lane, at: timing.firstNote + timing.beat * beatIndex, resolved: false, node: null });
      beatIndex += 1;
    }
    running = true;
    startedAt = performance.now();
    noteField.dataset.active = 'true';
    rhythmValues();
    rhythmLabel('重新开始');
    rhythmStatus('预备');
    synthOn();
    frameId = requestAnimationFrame(drawRhythm);
  }

  function showJudgement(label, now) {
    judgement = label;
    judgementExpiresAt = now + 500;
    rhythmStatus(label);
  }

  function drawRhythm(now) {
    if (!running) return;
    const elapsed = now - startedAt;
    const lastMoment = notes.at(-1).at;
    if (elapsed >= nextBeat && nextBeat <= lastMoment) {
      const beatIndex = Math.floor(elapsed / timing.beat);
      tone(elapsed < timing.firstNote ? 270 : beatIndex % 4 === 0 ? 440 : 330, 0.09);
      nextBeat = (beatIndex + 1) * timing.beat;
    }

    for (const note of notes) {
      if (note.resolved) continue;
      const delta = note.at - elapsed;
      if (delta < -timing.window) {
        note.resolved = true;
        note.node?.remove();
        combo = 0;
        rhythmValues();
        showJudgement('错过', now);
      } else if (delta <= timing.lead) {
        if (!note.node) {
          note.node = document.createElement('div');
          note.node.className = 'rhythm-note';
          lanes[note.lane].append(note.node);
        }
        note.node.style.top = `${timing.hitLine * (1 - delta / timing.lead)}%`;
      }
    }

    if (elapsed > lastMoment + timing.window + 630) {
      const total = notes.length;
      stopRhythm();
      rhythmLabel('再练一次');
      rhythmStatus(`命中 ${hitCount} / ${total} · 最高连击 ${bestCombo}`);
      return;
    }
    if (elapsed < timing.firstNote - 100) {
      rhythmStatus(`预备 ${Math.min(3, Math.max(1, Math.ceil((timing.firstNote - elapsed) / timing.beat)))}`);
    } else if (judgement && now >= judgementExpiresAt) {
      judgement = '';
      rhythmStatus('音符抵达判定线时按键');
    } else if (!judgement) {
      rhythmStatus('音符抵达判定线时按键');
    }
    frameId = requestAnimationFrame(drawRhythm);
  }

  function strike(lane) {
    if (!running) return;
    const now = performance.now();
    const elapsed = now - startedAt;
    const note = notes.find((entry) => entry.lane === lane && !entry.resolved && Math.abs(entry.at - elapsed) <= timing.window);
    if (!note) return;
    note.resolved = true;
    note.node?.remove();
    const distance = Math.abs(note.at - elapsed);
    const [label, points] = distance <= 48 ? ['精准', 1000] : distance <= 90 ? ['很好', 650] : ['命中', 350];
    hitCount += 1;
    combo += 1;
    bestCombo = Math.max(bestCombo, combo);
    score += points;
    rhythmValues();
    showJudgement(label, now);
    tone([523, 659, 784, 988][lane], 0.15);
  }

  rhythmButton.addEventListener('click', beginRhythm);
  soundButton?.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    soundButton.setAttribute('aria-pressed', String(soundEnabled));
    buttonText(soundButton, soundEnabled ? '节拍声开' : '节拍声关');
    if (soundEnabled && running) synthOn();
    else if (audioContext?.state === 'running') void audioContext.suspend().catch(() => {});
  });
  const keyLanes = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && window.finaleBack()) {
      event.preventDefault();
      return;
    }
    if (screen !== 'rhythm' || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    const lane = keyLanes.indexOf(event.code);
    if (lane < 0) return;
    event.preventDefault();
    heldKeys.add(lane);
    setPadState();
    strike(lane);
  });
  document.addEventListener('keyup', (event) => {
    const lane = keyLanes.indexOf(event.code);
    if (lane >= 0) {
      heldKeys.delete(lane);
      setPadState();
    }
  });
  for (const pad of pads) {
    const lane = Number(pad.dataset.lane);
    pad.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      pad.setPointerCapture?.(event.pointerId);
      pointerLanes.set(event.pointerId, lane);
      setPadState();
      strike(lane);
    });
    const release = (event) => {
      pointerLanes.delete(event.pointerId);
      setPadState();
    };
    pad.addEventListener('pointerup', release);
    pad.addEventListener('pointercancel', release);
    pad.addEventListener('lostpointercapture', release);
    pad.addEventListener('click', (event) => { if (event.detail === 0) strike(lane); });
  }

  function show(target, focus = true) {
    const active = screens.find((section) => section.dataset.screen === target);
    if (!active) return;
    if (screen !== target) {
      if (screen === 'story') {
        closeHistory();
        setAutoplay(false);
      }
      if (screen === 'rhythm') stopRhythm();
    }
    screen = target;
    for (const section of screens) section.hidden = section !== active;
    if (target === 'story') {
      renderStory();
      storyState.started = true;
      saveStory();
    }
    if (target === 'quiz') renderQuiz();
    if (target === 'rhythm' && !running) {
      score = 0;
      combo = 0;
      rhythmValues();
      rhythmStatus('按 D / F / J / K，或点按轨道下方的按键。');
    }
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
    if (historyIsOpen()) {
      closeHistory();
      return true;
    }
    if (screen === 'home') return false;
    show(screen === 'quiz' || screen === 'rhythm' ? 'arcade' : 'home');
    return true;
  };

  window.addEventListener('blur', () => {
    heldKeys.clear();
    pointerLanes.clear();
    setPadState();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    setAutoplay(false);
    if (screen === 'rhythm' && running) {
      stopRhythm();
      rhythmStatus('练习已暂停。按「开始练习」重新开始。');
    }
  });

  saveStory();
  show('home', false);
})();
