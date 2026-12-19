/* sonolus_engine.js — 1:1 Port of the Sonolus Project SEKAI Play Engine (MIT)
 *
 * Based on:
 *   - https://github.com/Sonolus / https://github.com/NonSpicyBurrito/sonolus-pjsekai-engine
 *   - https://github.com/Next-SEKAI/sonolus-next-sekai-engine
 *
 * Implements Sonolus's exact Project SEKAI play loop:
 *   1. Exact 60Hz frame-based SekaiWindow judgement tables (sekai/lib/buckets.py)
 *      with 5-tier PJSK grades (PERFECT / GREAT / GOOD / BAD / MISS)
 *   2. Exact InputManager pre-assignment (sekai/play/input_manager.py):
 *      - preassignTaps() & preassignReleases() using segmentClosenessScore +
 *        (now - targetTime) / INPUT_SCORE_TIME_SCALE (50ms) mutual best-match loop
 *      - SLIDE_END_LOCKOUT_MS (250ms) with ignoreLockout when slide is not held
 *      - disallowedEmpties / disallowedReleases lifecycle
 *   3. Exact Note play handlers (sekai/play/note.py):
 *      - Tap & Hold-Head Tap (handleTapInput)
 *      - Flick & Hold-Head Flick (handleFlickInput: speed >= 2 * laneW, ±π/2 cone)
 *      - Trace & Hold-Head Trace & Slide-End Trace (handleTraceInput + shouldDoDelayedTrigger)
 *      - Trace-Flick & Slide-End Flick & Slide-End Trace-Flick (handleTraceFlickInput +
 *        shouldDoDelayedTrigger + bestTouchTime / direction upgrade latching)
 *      - Slide-End Release (handleReleaseInput)
 *      - Slide Ticks (handleTickInput: ±5f window, early PERFECT latch)
 *      - Active Slide Connectors (any finger covering interpolated [l-1, r+1] holds it)
 *   4. Exact Sonolus speed curve preemptTimeMs() & approachProgress()
 *   5. Monotonic audio-synced LiveClock for jitter-free WebView playback
 */
(() => {
  'use strict';

  const FRAME_MS = 1000 / 60; // 16.6667ms (60Hz reference frame)
  const ON_TIME_HALF_MS = 1000 / 120; // ±8.333ms JUST band
  const OUTSIDE = -Infinity;
  const DEFAULT_BEST_TOUCH_TIME = -1e8;

  // Exact constants from sonolus-next-sekai-engine
  const LENIENCY = 1.0; // sekai/lib/note.py: get_leniency() = 1.0 lane beyond note edges
  const INPUT_SCORE_TIME_SCALE_MS = 50; // sekai/play/input_manager.py: INPUT_SCORE_TIME_SCALE = 0.05s
  const SLIDE_END_LOCKOUT_MS = 250; // sekai/lib/buckets.py: SLIDE_END_LOCKOUT_DURATION = 0.25s
  const FLICK_SPEED_THRESHOLD_LANES_PER_SEC = 2.0; // sekai/lib/layout.py: 2 * w_scale

  // ---------------- Exact 60Hz SekaiWindow definitions (sekai/lib/buckets.py) ----------------
  function makeWindow(perfectF, greatF, goodF, badF) {
    const gF = greatF == null ? perfectF : greatF;
    const oF = goodF == null ? gF : goodF;
    const bF = badF == null ? oF : badF;
    const toRange = (f) => (Array.isArray(f)
      ? [-f[0] * FRAME_MS, f[1] * FRAME_MS]
      : [-f * FRAME_MS, f * FRAME_MS]);
    const perfect = toRange(perfectF);
    const great = toRange(gF);
    const good = toRange(oF);
    const bad = toRange(bF);
    return { perfect, great, good, bad };
  }

  const WINDOWS = {
    tapNormal: makeWindow(2.5, 5, 6.5, 7.5),
    tapCritical: makeWindow(3.3, 4.5, 6.5, 7.5),
    flickNormal: makeWindow(2.5, [6.5, 7.5], [7, 8], [7.5, 8.5]),
    flickCritical: makeWindow(3.5, [6.5, 7.5], [7, 8], [7.5, 8.5]),
    traceNormal: makeWindow(5, null, null, null),
    traceCritical: makeWindow(5, null, null, null),
    traceFlickNormal: makeWindow([6.5, 7.5], null, null, null),
    traceFlickCritical: makeWindow([6.5, 7.5], null, null, null),
    slideEndNormal: makeWindow([3.5, 4], [6.5, 8], [7.5, 8.5], null),
    slideEndCritical: makeWindow([3.5, 4], [6.5, 8], [7.5, 8.5], null),
    slideEndTraceNormal: makeWindow([6.5, 8], null, null, null),
    slideEndTraceCritical: makeWindow([6.5, 8], null, null, null),
    slideEndFlickNormal: makeWindow([3.5, 4], [6.5, 8], [7.5, 8.5], null),
    slideEndFlickCritical: makeWindow([3.5, 4], [6.5, 8], [7.5, 8.5], null),
    slideTick: makeWindow(5, null, null, null),
  };

  function inRange(x, r) {
    return x >= r[0] && x <= r[1];
  }

  // actualMs - targetMs: negative = FAST (early), positive = LATE
  function judgeWindow(win, actualMs, targetMs, wrongWay = false) {
    const diff = actualMs - targetMs;
    let label = 'MISS';
    if (inRange(diff, win.perfect)) label = 'PERFECT';
    else if (inRange(diff, win.great)) label = 'GREAT';
    else if (inRange(diff, win.good)) label = 'GOOD';
    else if (inRange(diff, win.bad)) label = 'BAD';

    if (wrongWay && label === 'PERFECT') {
      return { label: 'GREAT', desc: 'FLICK_MISS', offsetMs: diff };
    }
    const desc = Math.abs(diff) <= ON_TIME_HALF_MS ? 'JUST' : (diff < 0 ? 'FAST' : 'LATE');
    return { label, desc, offsetMs: diff };
  }

  // ---------------- Exact Sonolus Speed Curve & Approach ----------------
  // sekai/lib/layout.py: preempt_time = lerp(0.35, 4, unlerpClamped(12, 1, noteSpeed) ** 1.31)
  function preemptTimeMs(noteSpeed) {
    const t = Math.max(0, Math.min(1, (12 - noteSpeed) / 11));
    return (0.35 + (4.0 - 0.35) * Math.pow(t, 1.31)) * 1000;
  }

  // shared/src/engine/data/note.ts: approach = 1.06 ** (45 * (progress - 1))
  function approachProgress(linearProgress) {
    const p = Math.min(linearProgress, 2.0);
    const value = Math.pow(1.06, 45.0 * (p - 1.0));
    if (value <= 0.04 || Number.isNaN(value)) return 0;
    return Number.isFinite(value) ? value : 2;
  }

  // ---------------- Exact Sonolus Flick Direction Cone (±π/2) ----------------
  // sekai/play/note.py: check_direction_matches(angle)
  // Screen-DOM dy has +Y downward, so math +Y upward angle is atan2(-domDy, domDx).
  function checkDirectionMatches(dir, domDx, domDy) {
    if (!dir || dir === true || dir === 'up' || dir === 'down') return true;
    const angle = Math.atan2(-domDy, domDx);
    let targetAngle = Math.PI / 2;
    if (dir === 'left') targetAngle = Math.PI / 2 + 1;
    else if (dir === 'right') targetAngle = Math.PI / 2 - 1;
    else return true;
    const twoPi = Math.PI * 2;
    const raw = (((angle - targetAngle + Math.PI) % twoPi) + twoPi) % twoPi - Math.PI;
    return Math.abs(raw) <= Math.PI / 2;
  }

  // ---------------- Exact Sonolus Segment Closeness Score ----------------
  // In center-lane coordinates (lane i spans [i - 0.5, i + 0.5]), a note at (lane, w)
  // covers segment [lane - 0.5, lane + w - 0.5], and its hitbox with leniency=1.0 is
  // [lane - 0.5 - leniency, lane + w - 0.5 + leniency] = [lane - 1.5, lane + w + 0.5].
  function makeBounds(lane, w, leniency = LENIENCY) {
    const segL = lane - 0.5;
    const segR = lane + Math.max(1, w) - 0.5;
    return {
      segL,
      segR,
      minL: segL - leniency,
      maxR: segR + leniency,
    };
  }

  function containsLane(b, centerLane) {
    return Number.isFinite(centerLane) && centerLane >= b.minL && centerLane <= b.maxR;
  }

  function closenessScore(centerLane, b) {
    if (centerLane < b.segL) return -(b.segL - centerLane);
    if (centerLane > b.segR) return -(centerLane - b.segR);
    return 0;
  }

  // ---------------- Monotonic Audio-Synced LiveClock ----------------
  class AudioClockDrift {
    constructor() {
      this.WINDOW_SIZE = 9;
      this.MIN_DEAD_BAND_MS = 15;
      this.HARD_RESYNC_MS = 60;
      this.MAX_SLEW_RATE = 0.01;
      this.SLEW_TIME_CONSTANT_MS = 2000;
      this._window = new Float64Array(this.WINDOW_SIZE);
      this._sorted = new Float64Array(this.WINDOW_SIZE);
      this._count = 0;
    }
    reset() {
      this._count = 0;
    }
    deadBand(spreadMs) {
      return Math.min(Math.max(this.MIN_DEAD_BAND_MS, spreadMs), this.HARD_RESYNC_MS * 0.5);
    }
    decide(errorMs, spreadMs) {
      const spread = Math.max(0, spreadMs);
      const mag = Math.abs(errorMs);
      if (mag >= this.HARD_RESYNC_MS) {
        return {
          kind: errorMs < 0 ? 'jumpForward' : 'wait',
          rateScale: 1,
          jumpMs: errorMs < 0 ? -errorMs : 0,
          waitMs: errorMs > 0 ? errorMs : 0,
        };
      }
      if (mag < this.deadBand(spread)) {
        return { kind: 'none', rateScale: 1, jumpMs: 0, waitMs: 0 };
      }
      const rate = Math.max(-this.MAX_SLEW_RATE, Math.min(this.MAX_SLEW_RATE, -errorMs / this.SLEW_TIME_CONSTANT_MS));
      return { kind: 'slew', rateScale: 1 + rate, jumpMs: 0, waitMs: 0 };
    }
    add(clockMinusAudioMs) {
      if (!Number.isFinite(clockMinusAudioMs)) return null;
      this._window[this._count++] = clockMinusAudioMs;
      if (this._count < this.WINDOW_SIZE) return null;
      this._count = 0;
      for (let i = 0; i < this.WINDOW_SIZE; i += 1) this._sorted[i] = this._window[i];
      this._sorted.sort();
      const q = this.WINDOW_SIZE >> 2;
      const lower = this._sorted[q];
      const upper = this._sorted[this.WINDOW_SIZE - 1 - q];
      return this.decide(lower, upper - lower);
    }
  }

  class LiveClock {
    constructor() {
      this.drift = new AudioClockDrift();
      this.reset(0);
    }
    reset(nowPerfMs = 0) {
      this.musicMs = 0;
      this.prevMusicMs = 0;
      this.lastPerfMs = nowPerfMs;
      this.lastAudioMs = -1;
      this.rateScale = 1;
      this.waitRemainingMs = 0;
      this.drift.reset();
    }
    step(nowPerfMs, audioMs = null) {
      this.prevMusicMs = this.musicMs;
      if (!Number.isFinite(nowPerfMs)) return this.musicMs;
      // A long rAF gap (a 100-250ms paint/GC stall on a WebView) is REAL time:
      // audio keeps playing during it. Capping dt at 100ms made the music clock
      // fall behind, then jump forward 9 samples later (visible chart twitch and
      // inputs that arrive after the note's judge window). Let the monotonic
      // clock travel the full elapsed time; the audio drift sampler corrects
      // only the small remainder.
      const rawDt = nowPerfMs - this.lastPerfMs;
      if (rawDt <= 0) return this.musicMs;
      let dt = Math.min(5000, rawDt);
      this.lastPerfMs = nowPerfMs;

      if (this.waitRemainingMs > 0) {
        if (audioMs != null && Number.isFinite(audioMs) && audioMs >= this.musicMs - 4) {
          this.waitRemainingMs = 0;
        } else {
          const hold = Math.min(dt, this.waitRemainingMs);
          this.waitRemainingMs -= hold;
          dt -= hold;
        }
      }

      this.musicMs += dt * this.rateScale;

      if (audioMs != null && Number.isFinite(audioMs) && audioMs > 0 && Math.abs(audioMs - this.lastAudioMs) > 0.25) {
        this.lastAudioMs = audioMs;
        const corr = this.drift.add(this.musicMs - audioMs);
        if (corr) {
          if (corr.kind === 'jumpForward') {
            this.musicMs += corr.jumpMs;
            this.rateScale = 1;
            this.waitRemainingMs = 0;
            this.drift.reset();
          } else if (corr.kind === 'wait') {
            this.waitRemainingMs = Math.min(250, corr.waitMs);
            this.rateScale = 1;
            this.drift.reset();
          } else if (corr.kind === 'slew') {
            this.rateScale = corr.rateScale;
          } else {
            this.rateScale = 1;
          }
        }
      }
      return this.musicMs;
    }
    syncAfterPause(musicMs, nowPerfMs) {
      this.musicMs = Math.max(0, musicMs);
      this.prevMusicMs = this.musicMs;
      this.lastPerfMs = nowPerfMs;
      this.lastAudioMs = -1;
      this.rateScale = 1;
      this.waitRemainingMs = 0;
      this.drift.reset();
    }
    resolveInputMusicMs(eventPerfMs, framePerfMs) {
      if (!Number.isFinite(eventPerfMs) || !Number.isFinite(framePerfMs)) return this.musicMs;
      // Keep the event's real age even if a paint stall delayed this frame;
      // 250ms was too tight when the WebView takes a 250-400ms hitch.
      const age = Math.max(0, Math.min(1000, framePerfMs - eventPerfMs));
      return Math.max(0, this.musicMs - age * (this.rateScale || 1));
    }
  }

  // ---------------- Judgement Counter (keeps total consistent with chart & leaderboard) ----------------
  function countFor(n, releaseTails) {
    if (!n.isHold) return 1;
    let c = n.hiddenHead ? 0 : 1;
    c += (n.ticks || []).length;
    if (!n.hiddenTail && (n.tailFlick || n.tailTrace || releaseTails)) c += 1;
    return c;
  }

  // ---------------- Sonolus Play Session ----------------
  function createSession(opts) {
    const rawNotes = opts.notes || [];
    const samplePath = opts.samplePath;
    const getLaneWidthPx = typeof opts.getLaneWidthPx === 'function'
      ? opts.getLaneWidthPx
      : () => (opts.laneWidthPx || 72);
    const releaseTails = Boolean(opts.releaseTails);
    const cbJudge = opts.callbacks?.judge || (() => {});
    const cbPickup = opts.callbacks?.pickup || (() => {});

    // Expand chart notes into Sonolus entities while keeping 1:1 references to the renderer's note objects
    const tapEntities = []; // single notes + hold heads
    const holdEntries = []; // hold connectors + ticks + tails
    const allEntities = []; // for fast cursor scans & auto mode

    function classifySingle(n) {
      if (n.type === 'trace') return n.flick ? 'traceFlick' : 'trace';
      return n.flick ? 'flick' : 'tap';
    }

    function windowForEntity(kind, critical) {
      switch (kind) {
        case 'tap':
        case 'headTap':
          return critical ? WINDOWS.tapCritical : WINDOWS.tapNormal;
        case 'flick':
        case 'headFlick':
          return critical ? WINDOWS.flickCritical : WINDOWS.flickNormal;
        case 'trace':
        case 'headTrace':
          return critical ? WINDOWS.traceCritical : WINDOWS.traceNormal;
        case 'traceFlick':
        case 'headTraceFlick':
          return critical ? WINDOWS.traceFlickCritical : WINDOWS.traceFlickNormal;
        case 'tailRelease':
          return critical ? WINDOWS.slideEndCritical : WINDOWS.slideEndNormal;
        case 'tailTrace':
          return critical ? WINDOWS.slideEndTraceCritical : WINDOWS.slideEndTraceNormal;
        case 'tailFlick':
          return critical ? WINDOWS.slideEndFlickCritical : WINDOWS.slideEndFlickNormal;
        case 'tailTraceFlick':
          return critical ? WINDOWS.traceFlickCritical : WINDOWS.traceFlickNormal;
        case 'tick':
          return WINDOWS.slideTick;
        default:
          return WINDOWS.tapNormal;
      }
    }

    for (let idx = 0; idx < rawNotes.length; idx += 1) {
      const n = rawNotes[idx];
      if (!n.isHold) {
        const kind = classifySingle(n);
        const win = windowForEntity(kind, Boolean(n.critical));
        const ent = {
          id: allEntities.length,
          n,
          part: kind,
          kind,
          targetTime: n.at,
          lane: n.lane,
          w: n.w || 1,
          critical: Boolean(n.critical),
          flickDir: n.flick || false,
          win,
          inputMin: n.at + win.bad[0],
          inputMax: n.at + win.bad[1],
          bounds: makeBounds(n.lane, n.w || 1, LENIENCY),
          despawn: false,
          capturedTouchId: null,
          capturedTouchTime: DEFAULT_BEST_TOUCH_TIME,
          bestTouchTime: DEFAULT_BEST_TOUCH_TIME,
          bestTouchMatchesDir: false,
          holdRef: null,
        };
        allEntities.push(ent);
        tapEntities.push(ent);
      } else {
        const headPt = n.points && n.points.length ? n.points[0] : { lane: n.lane, w: n.w || 1 };
        const tailPt = n.points && n.points.length ? n.points[n.points.length - 1] : { lane: n.lane, w: n.w || 1 };
        const hold = {
          n,
          at: n.at,
          endAt: n.endAt,
          critical: Boolean(n.critical),
          headEntity: null,
          tailEntity: null,
          tickEntities: [],
          lastActiveTime: DEFAULT_BEST_TOUCH_TIME,
          activeBounds: makeBounds(headPt.lane, headPt.w || 1, LENIENCY),
          silentTail: false,
          done: false,
        };

        // 1. Hold Head
        if (!n.hiddenHead) {
          const hKind = n.headTrace ? 'headTrace' : 'headTap';
          const hWin = windowForEntity(hKind, Boolean(n.critical));
          const hEnt = {
            id: allEntities.length,
            n,
            part: 'head',
            kind: hKind,
            targetTime: n.at,
            lane: headPt.lane,
            w: headPt.w || 1,
            critical: Boolean(n.critical),
            flickDir: false,
            win: hWin,
            inputMin: n.at + hWin.bad[0],
            inputMax: n.at + hWin.bad[1],
            bounds: makeBounds(headPt.lane, headPt.w || 1, LENIENCY),
            despawn: false,
            capturedTouchId: null,
            capturedTouchTime: DEFAULT_BEST_TOUCH_TIME,
            bestTouchTime: DEFAULT_BEST_TOUCH_TIME,
            bestTouchMatchesDir: false,
            holdRef: hold,
          };
          hold.headEntity = hEnt;
          allEntities.push(hEnt);
          tapEntities.push(hEnt);
        } else {
          n.headState = 'passed';
        }

        // 2. Hold Ticks (visible + hidden mid-hold ticks)
        const ticks = n.ticks || [];
        for (let ti = 0; ti < ticks.length; ti += 1) {
          const tk = ticks[ti];
          const tWin = WINDOWS.slideTick;
          const tEnt = {
            id: allEntities.length,
            n,
            tk,
            part: 'tick',
            kind: 'tick',
            targetTime: tk.at,
            lane: tk.lane,
            w: tk.w || 1,
            critical: tk.critical != null ? Boolean(tk.critical) : Boolean(n.critical),
            hiddenTick: tk.visible === false,
            flickDir: false,
            win: tWin,
            inputMin: tk.at + tWin.bad[0],
            inputMax: tk.at + tWin.bad[1],
            bounds: makeBounds(tk.lane, tk.w || 1, LENIENCY),
            despawn: false,
            capturedTouchId: null,
            capturedTouchTime: DEFAULT_BEST_TOUCH_TIME,
            bestTouchTime: DEFAULT_BEST_TOUCH_TIME,
            bestTouchMatchesDir: true,
            holdRef: hold,
          };
          hold.tickEntities.push(tEnt);
          allEntities.push(tEnt);
        }

        // 3. Hold Tail
        let tKind = null;
        if (n.hiddenTail) tKind = null;
        else if (n.tailTrace && n.tailFlick) tKind = 'tailTraceFlick';
        else if (n.tailFlick) tKind = 'tailFlick';
        else if (n.tailTrace) tKind = 'tailTrace';
        else if (releaseTails) tKind = 'tailRelease';

        if (tKind) {
          const tailCrit = n.tailCritical != null ? Boolean(n.tailCritical) : Boolean(n.critical);
          const tWin = windowForEntity(tKind, tailCrit);
          const tEnt = {
            id: allEntities.length,
            n,
            part: 'tail',
            kind: tKind,
            targetTime: n.endAt,
            lane: tailPt.lane,
            w: tailPt.w || 1,
            critical: tailCrit,
            flickDir: n.tailFlick || false,
            win: tWin,
            inputMin: n.endAt + tWin.bad[0],
            inputMax: n.endAt + tWin.bad[1],
            bounds: makeBounds(tailPt.lane, tailPt.w || 1, LENIENCY),
            despawn: false,
            capturedTouchId: null,
            capturedTouchTime: DEFAULT_BEST_TOUCH_TIME,
            bestTouchTime: DEFAULT_BEST_TOUCH_TIME,
            bestTouchMatchesDir: false,
            holdRef: hold,
          };
          hold.tailEntity = tEnt;
          allEntities.push(tEnt);
        } else {
          hold.silentTail = true;
        }

        holdEntries.push(hold);
      }
    }

    // Sort active lookup lists by inputMin for fast scanning
    allEntities.sort((a, b) => a.inputMin - b.inputMin || a.targetTime - b.targetTime || a.id - b.id);
    let entityCursor = 0;

    // ---------------- Touch State & Sonolus InputManager Memory ----------------
    // Map touchId -> persistent touch object across frames
    const liveTouches = new Map();
    const disallowedReleases = new Map(); // touchId -> untilTimeMs
    let lastFrameMs = null;

    function isAllowedRelease(touchId, targetTimeMs) {
      const until = disallowedReleases.get(touchId);
      if (until == null) return true;
      return until <= targetTimeMs;
    }

    function disallowRelease(touchId, untilTimeMs) {
      const prev = disallowedReleases.get(touchId);
      disallowedReleases.set(touchId, prev != null ? Math.max(prev, untilTimeMs) : untilTimeMs);
    }

    function buildFrameTouches(nowMs, batch) {
      const laneW = Math.max(20, getLaneWidthPx());
      const frameList = [];
      const seenThisFrame = new Set();

      // Group incoming samples by touchId (preserving multiple began/end cycles if same id re-taps)
      const byId = new Map();
      for (let i = 0; i < batch.length; i += 1) {
        const s = batch[i];
        let arr = byId.get(s.touchId);
        if (!arr) { arr = []; byId.set(s.touchId, arr); }
        arr.push(s);
      }

      for (const [id, samples] of byId) {
        seenThisFrame.add(id);
        let t = liveTouches.get(id);
        let started = false;
        let ended = false;
        let cancelled = false;
        let dxSum = 0;
        let dySum = 0;
        let dtSum = 0;
        let moveTime = nowMs;
        let startTime = t ? t.startTime : nowMs;
        let prevLane = t ? t.lane : OUTSIDE;
        let curLane = prevLane;
        let hasValidMove = false;

        for (let i = 0; i < samples.length; i += 1) {
          const s = samples[i];
          const sTime = Number.isFinite(s.musicMs) ? s.musicMs : nowMs;
          if (s.phase === 'began') {
            started = true;
            startTime = sTime;
            prevLane = s.centerLane;
            curLane = s.centerLane;
            moveTime = sTime;
            dxSum = 0;
            dySum = 0;
            dtSum = 0;
            disallowedReleases.delete(id);
          } else if (s.phase === 'move') {
            if (!started && t && !hasValidMove) prevLane = t.lane;
            curLane = s.centerLane;
            dxSum += s.domDx || 0;
            dySum += s.domDy || 0;
            dtSum += Math.max(0, s.dtMs || 0);
            moveTime = sTime;
            hasValidMove = true;
          } else if (s.phase === 'end' || s.phase === 'cancel') {
            ended = true;
            cancelled = s.phase === 'cancel';
            if (Number.isFinite(s.centerLane)) curLane = s.centerLane;
            dxSum += s.domDx || 0;
            dySum += s.domDy || 0;
            dtSum += Math.max(0, s.dtMs || 0);
            moveTime = sTime;
          }
        }

        const distPx = Math.hypot(dxSum, dySum);
        // Compute velocity in lanes/sec (Sonolus: Layout.flick_speed_threshold = 2 * w_scale)
        const dtSec = dtSum >= 4 ? Math.min(0.1, dtSum / 1000) : (1 / 60);
        const speedLanesPerSec = cancelled ? 0 : (distPx / laneW) / dtSec;

        const touchObj = {
          id,
          started,
          ended,
          cancelled,
          lane: cancelled ? OUTSIDE : curLane,
          prevLane: cancelled ? OUTSIDE : prevLane,
          startTime,
          time: moveTime,
          domDx: cancelled ? 0 : dxSum,
          domDy: cancelled ? 0 : dySum,
          speedLanesPerSec,
        };

        if (ended) {
          liveTouches.delete(id);
        } else {
          liveTouches.set(id, {
            id,
            lane: touchObj.lane,
            startTime: touchObj.startTime,
          });
        }
        if (!cancelled) frameList.push(touchObj);
      }

      // Add stationary held touches that didn't emit a DOM event this frame
      for (const [id, st] of liveTouches) {
        if (seenThisFrame.has(id)) continue;
        frameList.push({
          id,
          started: false,
          ended: false,
          cancelled: false,
          lane: st.lane,
          prevLane: st.lane,
          startTime: st.startTime,
          time: nowMs,
          domDx: 0,
          domDy: 0,
          speedLanesPerSec: 0,
        });
      }

      // Prune disallowedReleases for touches no longer present
      for (const id of Array.from(disallowedReleases.keys())) {
        if (!liveTouches.has(id) && !seenThisFrame.has(id)) {
          disallowedReleases.delete(id);
        }
      }

      return frameList;
    }

    // ---------------- Entity Resolution & Hold Visual Sync ----------------
    function syncHoldResolved(hold, nowMs) {
      if (hold.done) return;
      const headDone = !hold.headEntity || hold.headEntity.despawn;
      const tailDone = hold.silentTail ? (nowMs >= hold.endAt) : (!hold.tailEntity || hold.tailEntity.despawn);
      let ticksDone = true;
      for (let i = 0; i < hold.tickEntities.length; i += 1) {
        if (!hold.tickEntities[i].despawn) { ticksDone = false; break; }
      }
      if (headDone && tailDone && ticksDone && nowMs >= hold.endAt) {
        hold.done = true;
        hold.n.holding = false;
        hold.n.holdState = 'release';
        hold.n.resolved = true;
        if (hold.silentTail && hold.n.tailState === 'pending') hold.n.tailState = 'hit';
      }
    }

    function emitEntity(ent, label, desc, actualMs, wrongWay = false) {
      if (ent.despawn) return;
      ent.despawn = true;
      const offsetMs = actualMs - ent.targetTime;
      const finalDesc = wrongWay && label === 'GREAT' ? 'FLICK_MISS' : desc;
      const fx = {
        lane: ent.lane,
        w: ent.w,
        critical: ent.critical,
        hiddenTick: Boolean(ent.hiddenTick),
      };

      if (ent.part === 'tick') {
        if (ent.tk) ent.tk.resolved = true;
      } else if (ent.part === 'head') {
        ent.n.headState = label === 'MISS' ? 'missed' : 'hit';
        if (label !== 'MISS') {
          ent.n.holdState = 'input';
          ent.n.holding = true;
          if (ent.holdRef) ent.holdRef.lastActiveTime = actualMs;
        }
      } else if (ent.part === 'tail') {
        ent.n.tailState = label === 'MISS' ? 'missed' : 'hit';
        ent.n.holding = false;
        ent.n.holdState = 'release';
      } else {
        ent.n.resolved = true;
      }

      cbJudge(ent.n, ent.part, label, finalDesc, offsetMs, fx);
    }

    function judgeEntity(ent, actualMs, wrongWay = false) {
      const res = judgeWindow(ent.win, actualMs, ent.targetTime, wrongWay);
      emitEntity(ent, res.label, res.desc, actualMs, wrongWay);
    }

    function completeEntityPerfect(ent) {
      emitEntity(ent, 'PERFECT', 'JUST', ent.targetTime, false);
    }

    function failLateEntity(ent) {
      emitEntity(ent, 'MISS', 'LATE', ent.inputMax, false);
    }

    // Exact Sonolus should_do_delayed_trigger() (sekai/play/note.py:464-493)
    function shouldDoDelayedTrigger(ent, nowMs, dtMs, frameTouches) {
      if (nowMs - dtMs <= ent.targetTime && nowMs < ent.inputMax) return false;
      if (ent.bestTouchTime === DEFAULT_BEST_TOUCH_TIME) return false;
      if (!ent.bestTouchMatchesDir && nowMs < ent.targetTime + ent.win.perfect[1]) return false;
      if (nowMs < ent.targetTime + (ent.targetTime - ent.bestTouchTime)) {
        if (nowMs < ent.targetTime + ent.win.perfect[1]) return false;
        for (let i = 0; i < frameTouches.length; i += 1) {
          const t = frameTouches[i];
          if (!t.ended && containsLane(ent.bounds, t.lane)) return false;
        }
      }
      return true;
    }

    function isTapKind(kind) {
      return kind === 'tap' || kind === 'flick' || kind === 'headTap' || kind === 'headFlick';
    }

    function isReleaseKind(kind) {
      return kind === 'tailRelease';
    }

    function isHeadKind(kind) {
      return kind === 'headTap' || kind === 'headFlick' || kind === 'headTrace' || kind === 'headTraceFlick';
    }

    // Exact Sonolus preassign_taps() (sekai/play/input_manager.py:110-172)
    function preassignTaps(activeTaps, frameTouches, nowMs) {
      if (!activeTaps.length || !frameTouches.length) return;
      activeTaps.sort((a, b) => a.targetTime - b.targetTime || a.id - b.id);

      const nT = frameTouches.length;
      const assigned = new Uint8Array(nT);
      for (let i = 0; i < nT; i += 1) {
        if (!frameTouches[i].started) assigned[i] = 1;
      }
      const scores = new Float64Array(nT);
      const preferred = new Int32Array(nT);

      for (let iter = 0; iter < nT; iter += 1) {
        preferred.fill(-1);
        scores.fill(0);

        for (let i = 0; i < nT; i += 1) {
          if (assigned[i]) continue;
          const touch = frameTouches[i];
          for (let ni = 0; ni < activeTaps.length; ni += 1) {
            const ent = activeTaps[ni];
            if (ent.capturedTouchId !== null) continue;
            if (!containsLane(ent.bounds, touch.lane)) continue;
            if (touch.startTime < ent.inputMin || touch.startTime > ent.inputMax) continue;
            const sc = closenessScore(touch.lane, ent.bounds) + (nowMs - ent.targetTime) / INPUT_SCORE_TIME_SCALE_MS;
            if (preferred[i] === -1 || sc > scores[i]) {
              scores[i] = sc;
              preferred[i] = ni;
            }
          }
        }

        let anyAssigned = false;
        for (let i = 0; i < nT; i += 1) {
          const ni = preferred[i];
          if (ni < 0) continue;
          let isBest = true;
          for (let j = 0; j < nT; j += 1) {
            if (j === i || preferred[j] !== ni) continue;
            if (scores[j] > scores[i] || (scores[j] === scores[i] && j < i)) {
              isBest = false;
              break;
            }
          }
          if (!isBest) continue;
          const ent = activeTaps[ni];
          const touch = frameTouches[i];
          if (!isHeadKind(ent.kind)) {
            disallowRelease(touch.id, ent.targetTime + SLIDE_END_LOCKOUT_MS);
          }
          ent.capturedTouchId = touch.id;
          ent.capturedTouchTime = Math.min(touch.time, touch.startTime);
          assigned[i] = 1;
          anyAssigned = true;
        }
        if (!anyAssigned) break;
      }

      // Shared-boundary chord (project rule): one finger planted exactly on the
      // touching edge of two simultaneous tap/hold-head notes hits BOTH notes.
      // Same-lane stacked notes still require two fingers; this only fills in a
      // second note whose actual note segment meets the first at that edge.
      for (let i = 0; i < nT; i += 1) {
        const touch = frameTouches[i];
        if (!touch.started) continue;
        let first = null;
        for (let ni = 0; ni < activeTaps.length; ni += 1) {
          if (activeTaps[ni].capturedTouchId === touch.id) { first = activeTaps[ni]; break; }
        }
        if (!first || (first.kind !== 'tap' && first.kind !== 'headTap')) continue;
        for (let ni = 0; ni < activeTaps.length; ni += 1) {
          const other = activeTaps[ni];
          if (other === first || other.capturedTouchId !== null) continue;
          if (other.kind !== 'tap' && other.kind !== 'headTap') continue;
          if (Math.abs(other.targetTime - first.targetTime) > 14) continue;
          const overlapL = Math.max(first.bounds.segL, other.bounds.segL);
          const overlapR = Math.min(first.bounds.segR, other.bounds.segR);
          if (overlapR - overlapL > 0.05) continue;
          const edge = (overlapL + overlapR) * 0.5;
          if (Math.abs(touch.lane - edge) > 0.16) continue;
          if (!containsLane(other.bounds, touch.lane)) continue;
          if (touch.startTime < other.inputMin || touch.startTime > other.inputMax) continue;
          other.capturedTouchId = touch.id;
          other.capturedTouchTime = Math.min(touch.time, touch.startTime);
          break;
        }
      }
    }

    // Exact Sonolus preassign_releases() (sekai/play/input_manager.py:175-246)
    function preassignReleases(activeReleases, frameTouches, nowMs) {
      if (!activeReleases.length || !frameTouches.length) return;
      activeReleases.sort((a, b) => a.targetTime - b.targetTime || a.id - b.id);

      const nT = frameTouches.length;
      const assigned = new Uint8Array(nT);
      for (let i = 0; i < nT; i += 1) {
        if (!frameTouches[i].ended) assigned[i] = 1;
      }
      const scores = new Float64Array(nT);
      const preferred = new Int32Array(nT);

      for (let iter = 0; iter < nT; iter += 1) {
        preferred.fill(-1);
        scores.fill(0);

        for (let i = 0; i < nT; i += 1) {
          if (assigned[i]) continue;
          const touch = frameTouches[i];
          for (let ni = 0; ni < activeReleases.length; ni += 1) {
            const ent = activeReleases[ni];
            if (ent.capturedTouchId !== null) continue;
            if (!containsLane(ent.bounds, touch.lane)) continue;
            if (touch.time < ent.inputMin || touch.time > ent.inputMax) continue;

            // Exact ignore_lockout check: if no ongoing touch still holds the slide, allow release immediately!
            let ignoreLockout = false;
            if (ent.holdRef) {
              const hb = ent.holdRef.activeBounds;
              let ongoing = false;
              for (let k = 0; k < nT; k += 1) {
                if (!frameTouches[k].ended && containsLane(hb, frameTouches[k].lane)) {
                  ongoing = true;
                  break;
                }
              }
              ignoreLockout = !ongoing;
            }
            if (!ignoreLockout && !isAllowedRelease(touch.id, ent.targetTime)) continue;

            const sc = closenessScore(touch.lane, ent.bounds) + (nowMs - ent.targetTime) / INPUT_SCORE_TIME_SCALE_MS;
            if (preferred[i] === -1 || sc > scores[i]) {
              scores[i] = sc;
              preferred[i] = ni;
            }
          }
        }

        let anyAssigned = false;
        for (let i = 0; i < nT; i += 1) {
          const ni = preferred[i];
          if (ni < 0) continue;
          let isBest = true;
          for (let j = 0; j < nT; j += 1) {
            if (j === i || preferred[j] !== ni) continue;
            if (scores[j] > scores[i] || (scores[j] === scores[i] && j < i)) {
              isBest = false;
              break;
            }
          }
          if (!isBest) continue;
          const ent = activeReleases[ni];
          const touch = frameTouches[i];
          ent.capturedTouchId = touch.id;
          ent.capturedTouchTime = touch.time;
          assigned[i] = 1;
          anyAssigned = true;
        }
        if (!anyAssigned) break;
      }
    }

    // ---------------- Per-Entity Touch Handlers (exact sekai/play/note.py) ----------------
    function handleTapOrRelease(ent, frameTouches) {
      if (ent.capturedTouchId === null) return;
      let touch = null;
      for (let i = 0; i < frameTouches.length; i += 1) {
        if (frameTouches[i].id === ent.capturedTouchId) { touch = frameTouches[i]; break; }
      }
      if (!touch) return;
      const t = isTapKind(ent.kind) ? touch.startTime : touch.time;
      judgeEntity(ent, t, false);
    }

    function checkTouchEligibleForFlick(ent, touch) {
      return touch.startTime >= ent.capturedTouchTime
        && touch.speedLanesPerSec >= FLICK_SPEED_THRESHOLD_LANES_PER_SEC
        && (containsLane(ent.bounds, touch.lane) || containsLane(ent.bounds, touch.prevLane));
    }

    function handleFlick(ent, frameTouches) {
      if (ent.capturedTouchId === null) return;
      // Pass 1: prefer matching-direction flick
      for (let i = 0; i < frameTouches.length; i += 1) {
        const touch = frameTouches[i];
        if (!checkTouchEligibleForFlick(ent, touch)) continue;
        if (!checkDirectionMatches(ent.flickDir, touch.domDx, touch.domDy)) continue;
        judgeEntity(ent, touch.time, false);
        return;
      }
      // Pass 2: wrong-direction flick (PERFECT -> GREAT)
      for (let i = 0; i < frameTouches.length; i += 1) {
        const touch = frameTouches[i];
        if (!checkTouchEligibleForFlick(ent, touch)) continue;
        judgeEntity(ent, touch.time, true);
        return;
      }
    }

    function handleTrace(ent, nowMs, dtMs, frameTouches) {
      let hasTouch = false;
      for (let i = 0; i < frameTouches.length; i += 1) {
        if (containsLane(ent.bounds, frameTouches[i].lane)) {
          hasTouch = true;
          break;
        }
      }
      if (!hasTouch) return;
      if (nowMs >= ent.targetTime) {
        if (nowMs - dtMs <= ent.targetTime && ent.targetTime <= nowMs) {
          completeEntityPerfect(ent);
        } else {
          judgeEntity(ent, nowMs, false);
        }
      } else {
        ent.bestTouchTime = nowMs;
        ent.bestTouchMatchesDir = true;
      }
    }

    function checkTouchEligibleForTraceFlick(ent, touch) {
      return touch.time >= ent.inputMin
        && touch.speedLanesPerSec >= FLICK_SPEED_THRESHOLD_LANES_PER_SEC
        && (containsLane(ent.bounds, touch.lane) || containsLane(ent.bounds, touch.prevLane));
    }

    function handleTraceFlick(ent, nowMs, dtMs, frameTouches) {
      let hasTouch = false;
      let hasCorrectDir = false;
      for (let i = 0; i < frameTouches.length; i += 1) {
        const touch = frameTouches[i];
        if (!containsLane(ent.bounds, touch.lane) && !containsLane(ent.bounds, touch.prevLane)) continue;
        if (!checkTouchEligibleForTraceFlick(ent, touch)) continue;
        hasTouch = true;
        if (checkDirectionMatches(ent.flickDir, touch.domDx, touch.domDy)) {
          hasCorrectDir = true;
        }
      }
      if (!hasTouch) return;
      if (nowMs >= ent.targetTime) {
        if (hasCorrectDir) {
          if (nowMs - dtMs <= ent.targetTime && ent.targetTime <= nowMs) {
            completeEntityPerfect(ent);
          } else {
            judgeEntity(ent, nowMs, false);
          }
          return;
        }
        if (nowMs > ent.targetTime + ent.win.perfect[1]) {
          judgeEntity(ent, nowMs, true);
          return;
        }
      }
      // Record best touch (earlier or wrong-direction within perfect window)
      let curErr = Math.abs(ent.bestTouchTime - ent.targetTime);
      if (!ent.bestTouchMatchesDir) curErr = Math.max(curErr, ent.win.perfect[1]);
      let inErr = Math.abs(nowMs - ent.targetTime);
      if (!hasCorrectDir) inErr = Math.max(inErr, ent.win.perfect[1]);
      if (inErr < curErr) {
        ent.bestTouchTime = nowMs;
        ent.bestTouchMatchesDir = hasCorrectDir;
      }
    }

    function handleTick(ent, nowMs, frameTouches) {
      let hasTouch = false;
      for (let i = 0; i < frameTouches.length; i += 1) {
        if (containsLane(ent.bounds, frameTouches[i].lane)) {
          hasTouch = true;
          break;
        }
      }
      if (!hasTouch) return;
      if (nowMs >= ent.targetTime) {
        completeEntityPerfect(ent);
      } else {
        // Exact sekai/play/note.py:633: ticks always judge PERFECT if touched in window!
        ent.bestTouchTime = ent.targetTime;
        ent.bestTouchMatchesDir = true;
      }
    }

    // ---------------- Active Slide Connectors (exact SlideConnector.ts / connector.py) ----------------
    function updateHoldConnectors(nowMs, frameTouches) {
      for (let i = 0; i < holdEntries.length; i += 1) {
        const h = holdEntries[i];
        if (h.done) continue;
        if (nowMs < h.at) continue;
        if (nowMs >= h.endAt) {
          h.n.holding = false;
          syncHoldResolved(h, nowMs);
          continue;
        }
        const sp = h.n.points && samplePath
          ? samplePath(h.n.points, Math.min(Math.max(nowMs, h.at), h.endAt))
          : { lane: h.n.lane, w: h.n.w || 1 };
        const hb = makeBounds(sp.lane, sp.w || 1, LENIENCY);
        h.activeBounds = hb;
        let held = false;
        for (let ti = 0; ti < frameTouches.length; ti += 1) {
          const touch = frameTouches[ti];
          if (!touch.ended && containsLane(hb, touch.lane)) {
            held = true;
            break;
          }
        }
        const wasHeld = Boolean(h.n.holding);
        if (held) {
          h.lastActiveTime = nowMs;
          h.n.holding = true;
          h.n.holdState = 'input';
          if (!wasHeld) cbPickup(h.n, sp.lane, sp.w || 1);
        } else {
          h.n.holding = false;
          if (h.n.holdState === 'input') h.n.holdState = 'last';
        }
      }
    }

    // ---------------- Main Per-Frame Play Loop ----------------
    // A paint/GC hitch can make this frame later than a note's inputMax even
    // though the pointer event itself happened inside the window. Accept a
    // newly started (tap/head) or ended (release tail) touch whose OWN event
    // time is still in the window; otherwise that valid input is discarded as
    // a late MISS just because rAF arrived late.
    function hasFreshInputForLateEntity(ent, frameTouches) {
      if (ent.capturedTouchId !== null) return false;
      if (isTapKind(ent.kind)) {
        for (let i = 0; i < frameTouches.length; i += 1) {
          const t = frameTouches[i];
          if (!t.started) continue;
          if (t.startTime < ent.inputMin || t.startTime > ent.inputMax) continue;
          if (containsLane(ent.bounds, t.lane)) return true;
        }
      } else if (isReleaseKind(ent.kind)) {
        for (let i = 0; i < frameTouches.length; i += 1) {
          const t = frameTouches[i];
          if (!t.ended) continue;
          if (t.time < ent.inputMin || t.time > ent.inputMax) continue;
          if (containsLane(ent.bounds, t.lane)) return true;
        }
      }
      return false;
    }

    function frame(nowMs, batch = []) {
      const dtMs = lastFrameMs != null && nowMs > lastFrameMs ? Math.min(nowMs - lastFrameMs, 100) : FRAME_MS;
      lastFrameMs = nowMs;

      const frameTouches = buildFrameTouches(nowMs, batch);

      // Advance entityCursor past despawned entities
      while (entityCursor < allEntities.length && allEntities[entityCursor].despawn) {
        entityCursor += 1;
      }

      // 1. Active slide connectors (updates activeBounds + visual holding glow)
      updateHoldConnectors(nowMs, frameTouches);

      // 2. Sequential pass: delayed triggers & collect active tap/release input candidates
      const activeTaps = [];
      const activeReleases = [];
      const windowEntities = [];

      for (let i = entityCursor; i < allEntities.length; i += 1) {
        const ent = allEntities[i];
        if (ent.despawn) continue;
        if (ent.inputMin > nowMs) break; // sorted by inputMin

        if (shouldDoDelayedTrigger(ent, nowMs, dtMs, frameTouches)) {
          if (ent.bestTouchMatchesDir) judgeEntity(ent, ent.bestTouchTime, false);
          else judgeEntity(ent, ent.bestTouchTime, true);
          continue;
        }

        const lateButValid = nowMs > ent.inputMax && hasFreshInputForLateEntity(ent, frameTouches);
        if (nowMs <= ent.inputMax || lateButValid) {
          windowEntities.push(ent);
          if (ent.capturedTouchId === null) {
            if (isTapKind(ent.kind)) {
              activeTaps.push(ent);
            } else if (isReleaseKind(ent.kind)) {
              const h = ent.holdRef;
              const headReady = !h || !h.headEntity || h.headEntity.despawn || h.headEntity.capturedTouchId !== null;
              if (headReady) activeReleases.push(ent);
            }
          }
        }
      }

      // 3. InputManager pre-assignment (taps & releases)
      preassignTaps(activeTaps, frameTouches, nowMs);
      preassignReleases(activeReleases, frameTouches, nowMs);

      // 4. Per-entity touch evaluation
      for (let i = 0; i < windowEntities.length; i += 1) {
        const ent = windowEntities[i];
        if (ent.despawn) continue;
        const k = ent.kind;
        if (k === 'tap' || k === 'headTap' || k === 'tailRelease') {
          handleTapOrRelease(ent, frameTouches);
        } else if (k === 'flick' || k === 'headFlick') {
          handleFlick(ent, frameTouches);
        } else if (k === 'trace' || k === 'headTrace' || k === 'tailTrace') {
          handleTrace(ent, nowMs, dtMs, frameTouches);
        } else if (k === 'traceFlick' || k === 'headTraceFlick' || k === 'tailFlick' || k === 'tailTraceFlick') {
          handleTraceFlick(ent, nowMs, dtMs, frameTouches);
        } else if (k === 'tick') {
          handleTick(ent, nowMs, frameTouches);
        }
      }

      // 5. Late misses (past inputMax) & hold completion sync
      for (let i = entityCursor; i < allEntities.length; i += 1) {
        const ent = allEntities[i];
        if (ent.despawn) continue;
        if (ent.inputMin > nowMs) break;
        if (nowMs > ent.inputMax) {
          // If a delayed trigger latched a valid touch right before expiry, judge it instead of missing!
          if (ent.bestTouchTime !== DEFAULT_BEST_TOUCH_TIME) {
            judgeEntity(ent, ent.bestTouchTime, !ent.bestTouchMatchesDir);
          } else {
            failLateEntity(ent);
          }
        }
      }

      for (let i = 0; i < holdEntries.length; i += 1) {
        const h = holdEntries[i];
        if (!h.done && nowMs >= h.endAt) syncHoldResolved(h, nowMs);
      }
    }

    // ---------------- AUTO LIVE Spectator Driver ----------------
    function auto(nowMs) {
      while (entityCursor < allEntities.length && allEntities[entityCursor].despawn) {
        entityCursor += 1;
      }
      for (let i = entityCursor; i < allEntities.length; i += 1) {
        const ent = allEntities[i];
        if (ent.despawn) continue;
        if (ent.targetTime <= nowMs) {
          completeEntityPerfect(ent);
        } else if (ent.inputMin > nowMs) {
          break;
        }
      }
      for (let i = 0; i < holdEntries.length; i += 1) {
        const h = holdEntries[i];
        if (h.done) continue;
        if (nowMs >= h.at && nowMs < h.endAt) {
          h.n.holdState = 'input';
          h.n.holding = true;
        } else if (nowMs >= h.endAt) {
          syncHoldResolved(h, nowMs);
        }
      }
    }

    function reset() {
      liveTouches.clear();
      disallowedReleases.clear();
      lastFrameMs = null;
    }

    return {
      frame,
      auto,
      isHeld(n) { return Boolean(n.holding); },
      reset,
    };
  }

  window.SonolusEngine = {
    FRAME_MS,
    ON_TIME_HALF_MS,
    OUTSIDE,
    LENIENCY,
    INPUT_SCORE_TIME_SCALE_MS,
    SLIDE_END_LOCKOUT_MS,
    FLICK_SPEED_THRESHOLD_LANES_PER_SEC,
    WINDOWS,
    judgeWindow,
    preemptTimeMs,
    approachProgress,
    checkDirectionMatches,
    AudioClockDrift,
    LiveClock,
    countFor,
    createSession,
  };
})();
