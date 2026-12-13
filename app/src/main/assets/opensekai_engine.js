/* opensekai_engine.js — 1:1 JavaScript port of OpenSekai Atlas (MIT License, https://github.com/Whirlw/opensekai-atlas)
 *
 * Ports OpenSekai's core Project SEKAI-accurate playback & judgement modules:
 * - LiveConfig (60 fps frame judgement windows, PJSK speed curve, exponential approach projection)
 * - JudgeTuning (Shipped 1.25 / 1.5 / 1.5 lane offsets, 5 cm/s reference-frame flick velocity)
 * - JudgeWindow & LongEndJudgement (5-tier asymmetric windows + JUST/FAST/LATE classification)
 * - AudioClockDrift (9-sample lower-quartile dead-band + 1%/2s monotonic slew clock)
 * - FlickGesture & FlickTailJudge (1/60s swipe accumulator, 180° cone, early-swipe arming + 50ms grace)
 * - LiveCandidatePipeline (4-step multi-touch chord allocator: KeepSoleOptions, AssignMatchedPairs,
 *   ResolveByDistance, PickForOneFinger + 1/6s one-touch-one-note guard)
 * - LiveHoldCoordinator & HoldBody (any-finger hold upkeep, 50ms Last grace, mid-hold pickup, ±83.3ms trace contact)
 */
(() => {
  'use strict';

  const REFERENCE_FRAME_SECONDS = 1 / 60;
  const REFERENCE_FRAME_MS = 1000 / 60;
  const ON_TIME_HALF_MS = 1000 / 120; // ±8.333 ms (LiveConfig.OnTimeWindowHalfSeconds)
  const HOLD_GRACE_MS = 3 * REFERENCE_FRAME_MS; // 50.0 ms (LongNote.HoldGraceSeconds)
  const RECENT_PRESS_GUARD_MS = 1000 / 6; // 166.667 ms (1/6 s one-touch-one-note guard)
  const CONTACT_WINDOW_MS = 5 * REFERENCE_FRAME_MS; // ±83.333 ms (ConnectionNote.CONTACT_WINDOW_FRAMES = 5)
  const TAIL_TRACE_EARLY_MS = 6.5 * REFERENCE_FRAME_MS; // 108.333 ms
  const TAIL_TRACE_LATE_MS = 8 * REFERENCE_FRAME_MS; // 133.333 ms

  // Grade ordering (matches OpenSekai NoteResult enum: higher = better)
  const GRADE_ORDER = {
    NONE: 0,
    MISS: 1,
    BAD: 2,
    GOOD: 3,
    GREAT: 4,
    PERFECT: 5,
  };

  // Exact LiveConfig.LoadMasterConfig() frame windows (converted to ms at 60 fps)
  function makeWindow(pB, pA, grB, grA, gdB, gdA, bdB, bdA) {
    return {
      perfectBefore: pB * REFERENCE_FRAME_MS,
      perfectAfter: pA * REFERENCE_FRAME_MS,
      greatBefore: grB * REFERENCE_FRAME_MS,
      greatAfter: grA * REFERENCE_FRAME_MS,
      goodBefore: gdB * REFERENCE_FRAME_MS,
      goodAfter: gdA * REFERENCE_FRAME_MS,
      badBefore: bdB * REFERENCE_FRAME_MS,
      badAfter: bdA * REFERENCE_FRAME_MS,
    };
  }

  const JUDGE_WINDOWS = {
    Normal: makeWindow(2.5, 2.5, 5, 5, 6.5, 6.5, 7.5, 7.5),
    Normal_Critical: makeWindow(3.3, 3.3, 4.5, 4.5, 6.5, 6.5, 7.5, 7.5),
    Flick: makeWindow(2.5, 2.5, 6.5, 7.5, 7, 8, 7.5, 8.5),
    Flick_Critical: makeWindow(3.5, 3.5, 6.5, 7.5, 7, 8, 7.5, 8.5),
    Long: makeWindow(2.5, 2.5, 5, 5, 6.5, 6.5, 7.5, 7.5),
    Long_Critical: makeWindow(3.3, 3.3, 4.5, 4.5, 6.5, 6.5, 7.5, 7.5),
    Long_End: makeWindow(3.5, 4, 6.5, 8, 7.5, 8.5, 7.5, 8.5),
    Long_End_Flick: makeWindow(3.5, 4, 6.5, 8, 7.5, 8.5, 7.5, 8.5),
    Friction: makeWindow(5, 5, 5, 5, 5, 5, 5, 5),
    Friction_Flick: makeWindow(6.5, 7.5, 6.5, 7.5, 6.5, 7.5, 6.5, 7.5),
  };

  // Exact JudgeTuning.Shipped constants
  const JUDGE_TUNING = {
    NORMAL_LANE_OFFSET: 1.25,
    LONG_LANE_OFFSET: 1.5,
    FLICK_LANE_OFFSET: 1.5,
    // 5 cm/s expressed per 1/60s frame in inches (5 / 2.54 / 60 = 0.0328084 in)
    FLICK_DISTANCE_INCHES: 5 / 2.54 / 60,
    // In CSS pixels (1in = 96 CSS px), 5 cm/s = 3.1496 CSS px per 1/60s frame (~189 CSS px/s)
    flickDistanceCssPx(cssDpi = 96) {
      return Math.max(0, cssDpi) * this.FLICK_DISTANCE_INCHES;
    },
    laneOffsetFor(note) {
      if (!note) return this.NORMAL_LANE_OFFSET;
      if (note.flick || note.tailFlick) return this.FLICK_LANE_OFFSET;
      if (note.isHold) return this.LONG_LANE_OFFSET;
      return this.NORMAL_LANE_OFFSET;
    },
  };

  // Exact PressCandidateWindow.cs (touchMinusNoteMs: negative = early, positive = late)
  const PressCandidateWindow = {
    EARLY_MS: 125,
    TAP_LATE_MS: 125,
    FLICK_LATE_MS: 141.7,
    acceptsTap(touchMinusNoteMs) {
      return touchMinusNoteMs >= -this.EARLY_MS - 1e-3 && touchMinusNoteMs <= this.TAP_LATE_MS + 1e-3;
    },
    acceptsFlick(touchMinusNoteMs) {
      return touchMinusNoteMs >= -this.EARLY_MS - 1e-3 && touchMinusNoteMs <= this.FLICK_LATE_MS + 1e-3;
    },
  };

  // Exact LongEndJudgement.cs (no Bad band; offsetMs = touchMs - tailMs, negative = early)
  const LongEndJudgement = {
    EARLY_PERFECT_MS: 58.3,
    EARLY_GREAT_MS: 108.3,
    EARLY_GOOD_MS: 125.0,
    LATE_PERFECT_MS: 66.7,
    LATE_GREAT_MS: 133.3,
    LATE_GOOD_MS: 141.7,
    accepts(touchMinusTailMs) {
      return touchMinusTailMs >= -this.EARLY_GOOD_MS && touchMinusTailMs <= this.LATE_GOOD_MS;
    },
    isPerfect(touchMinusTailMs) {
      return touchMinusTailMs >= -this.EARLY_PERFECT_MS && touchMinusTailMs <= this.LATE_PERFECT_MS;
    },
    isPast(touchMinusTailMs) {
      return touchMinusTailMs > this.LATE_GOOD_MS;
    },
    evaluate(touchMinusTailMs, trueDirection = true) {
      if (!this.accepts(touchMinusTailMs)) {
        return { label: 'NONE', desc: 'NONE' };
      }
      const early = touchMinusTailMs < 0;
      const mag = early ? -touchMinusTailMs : touchMinusTailMs;
      let label;
      if (early) {
        if (mag <= this.EARLY_PERFECT_MS) label = 'PERFECT';
        else if (mag <= this.EARLY_GREAT_MS) label = 'GREAT';
        else label = 'GOOD';
      } else {
        if (mag <= this.LATE_PERFECT_MS) label = 'PERFECT';
        else if (mag <= this.LATE_GREAT_MS) label = 'GREAT';
        else label = 'GOOD';
      }
      if (!trueDirection && label === 'PERFECT') {
        return { label: 'GREAT', desc: 'FLICK_MISS' };
      }
      const desc = (label === 'GREAT' || label === 'GOOD')
        ? (early ? 'FAST' : 'LATE')
        : (Math.abs(touchMinusTailMs) <= ON_TIME_HALF_MS ? 'JUST' : (early ? 'FAST' : 'LATE'));
      return { label, desc };
    },
  };

  // Exact JudgeWindow.cs (noteMinusInputMs: positive = early/FAST, negative = late/LATE)
  const JudgeWindow = {
    windowForNote(note) {
      if (!note) return JUDGE_WINDOWS.Normal;
      if (note.type === 'trace') return note.flick ? JUDGE_WINDOWS.Friction_Flick : JUDGE_WINDOWS.Friction;
      if (note.flick) return note.critical ? JUDGE_WINDOWS.Flick_Critical : JUDGE_WINDOWS.Flick;
      if (note.isHold) return note.critical ? JUDGE_WINDOWS.Long_Critical : JUDGE_WINDOWS.Long;
      return note.critical ? JUDGE_WINDOWS.Normal_Critical : JUDGE_WINDOWS.Normal;
    },
    accepts(win, noteMinusInputMs) {
      return noteMinusInputMs < win.badBefore && noteMinusInputMs > -win.badAfter;
    },
    isPast(win, noteMinusNowMs) {
      return noteMinusNowMs < -win.badAfter;
    },
    descriptionFor(noteMinusInputMs) {
      if (noteMinusInputMs >= -ON_TIME_HALF_MS && noteMinusInputMs <= ON_TIME_HALF_MS) return 'JUST';
      return noteMinusInputMs > ON_TIME_HALF_MS ? 'FAST' : 'LATE';
    },
    resultFor(win, noteMinusInputMs, isDirection = true) {
      const desc = this.descriptionFor(noteMinusInputMs);
      if (noteMinusInputMs <= win.perfectBefore && noteMinusInputMs >= -win.perfectAfter) {
        return isDirection
          ? { label: 'PERFECT', desc }
          : { label: 'GREAT', desc: 'FLICK_MISS' };
      }
      if (noteMinusInputMs <= win.greatBefore && noteMinusInputMs >= -win.greatAfter) {
        return { label: 'GREAT', desc };
      }
      if (noteMinusInputMs <= win.goodBefore && noteMinusInputMs >= -win.goodAfter) {
        return { label: 'GOOD', desc };
      }
      if (noteMinusInputMs <= win.badBefore && noteMinusInputMs >= -win.badAfter) {
        return { label: 'BAD', desc };
      }
      return { label: 'MISS', desc };
    },
  };

  // Exact LiveConfig speed curve & exponential perspective approach (LiveConfig.cs lines 307-341)
  function noteDisplayOffsetTimeMs(noteSpeed) {
    const rate = Math.max(noteSpeed - 1, 0) / 11;
    const reverseRate = 1 - Math.min(rate, 1);
    const eased = 1 - Math.pow(Math.max(reverseRate, 0), 1.31);
    return (Math.max(eased, 0) * -3.65 + 4.0) * 1000;
  }

  function getNoteViewProgress(linearProgress) {
    const value = Math.pow(1.06, (Math.min(linearProgress, 2.0) - 1.0) * 45.0);
    if (value <= 0.04 || Number.isNaN(value)) return 0;
    return !Number.isFinite(value) ? 2 : value;
  }

  // Exact AudioClockDrift.cs (9-sample lower-quartile dead-band + 1%/2s monotonic slew)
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
      const band = Math.max(this.MIN_DEAD_BAND_MS, spreadMs);
      return Math.min(band, this.HARD_RESYNC_MS * 0.5);
    }
    decide(errorMs, spreadMs) {
      const spread = Math.max(0, spreadMs);
      const mag = Math.abs(errorMs);
      if (mag >= this.HARD_RESYNC_MS) {
        return {
          kind: errorMs < 0 ? 'jumpForward' : 'wait',
          errorMs,
          spreadMs: spread,
          rateScale: 1,
          jumpMs: errorMs < 0 ? -errorMs : 0,
          waitMs: errorMs > 0 ? errorMs : 0,
        };
      }
      if (mag < this.deadBand(spread)) {
        return { kind: 'none', errorMs, spreadMs: spread, rateScale: 1, jumpMs: 0, waitMs: 0 };
      }
      let rate = -errorMs / this.SLEW_TIME_CONSTANT_MS;
      if (rate < -this.MAX_SLEW_RATE) rate = -this.MAX_SLEW_RATE;
      else if (rate > this.MAX_SLEW_RATE) rate = this.MAX_SLEW_RATE;
      return { kind: 'slew', errorMs, spreadMs: spread, rateScale: 1 + rate, jumpMs: 0, waitMs: 0 };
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

  // Monotonic LiveClock driven by AudioClockDrift (never steps backwards)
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
    // Advance monotonic clock on each rAF; optionally feed hardware audio position (ms)
    step(nowPerfMs, audioMs = null) {
      this.prevMusicMs = this.musicMs;
      let dt = Math.max(0, Math.min(100, nowPerfMs - this.lastPerfMs));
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
          } else {
            this.rateScale = corr.rateScale;
          }
        }
      }
      return this.musicMs;
    }
    // Map a DOM PointerEvent.timeStamp to monotonic musicMs (InputTimeMapping: clamped [-250ms, 0ms])
    resolveInputMusicMs(eventTimeStampMs, nowPerfMs) {
      if (!Number.isFinite(eventTimeStampMs)) return this.musicMs;
      const rawDelta = eventTimeStampMs - nowPerfMs;
      const clampedDelta = Math.max(-250, Math.min(0, rawDelta));
      return this.musicMs + clampedDelta * this.rateScale;
    }
  }

  // Exact FlickGesture.cs (Y-up internally; accepts DOM dx/dy where dy down is positive!)
  const FlickGesture = {
    EPSILON: 1e-5,
    requiredDirection(dir) {
      if (dir === 'left') return { x: -1, y: 1 };
      if (dir === 'right') return { x: 1, y: 1 };
      if (dir === 'downleft') return { x: -1, y: -1 };
      if (dir === 'downright') return { x: 1, y: -1 };
      if (dir === 'down') return { x: 0, y: -1 };
      return { x: 0, y: 1 };
    },
    toReferenceFrame(dx, dyUp, deltaTimeSec) {
      const frameScale = deltaTimeSec / REFERENCE_FRAME_SECONDS;
      if (frameScale <= 0) return { x: dx, y: dyUp };
      return { x: dx / frameScale, y: dyUp / frameScale };
    },
    // domDy: positive downward (standard browser clientY delta)
    tryUpdate(domDx, domDy, deltaTimeSec, dir, flickDistancePx) {
      const dyUp = -domDy;
      if (domDx * domDx + dyUp * dyUp <= this.EPSILON) {
        return { passed: false, trueDirection: false };
      }
      const perFrame = this.toReferenceFrame(domDx, dyUp, deltaTimeSec);
      const sqr = perFrame.x * perFrame.x + perFrame.y * perFrame.y;
      if (sqr <= flickDistancePx * flickDistancePx) {
        return { passed: false, trueDirection: false };
      }
      if (!dir || dir === 'up' || dir === 'default' || dir === 'down') {
        return { passed: true, trueDirection: true };
      }
      const req = this.requiredDirection(dir);
      const len = Math.sqrt(sqr);
      const rLen = Math.hypot(req.x, req.y) || 1;
      const dot = (perFrame.x / len) * (req.x / rLen) + (perFrame.y / len) * (req.y / rLen);
      return { passed: true, trueDirection: dot >= 0 };
    },
  };

  // Helper: convert 12-lane edge coords [lane, lane+w] <-> OpenSekai center coords [0..11]
  // A finger at edge coordinate edgeLane (0..12) is at OpenSekai center coordinate (edgeLane - 0.5).
  function edgeToCenterLane(edgeLane) {
    return edgeLane - 0.5;
  }

  function noteCenterBounds(lane, w, offset) {
    const laneStart = lane;
    const laneEnd = lane + Math.max(1, w) - 1;
    return {
      laneStart,
      laneEnd,
      judgeStart: laneStart - offset,
      judgeEnd: laneEnd + offset,
      faceStart: laneStart - 0.5,
      faceEnd: laneEnd + 0.5,
      center: (laneStart + laneEnd) * 0.5,
    };
  }

  function laneDistance(lane, w, touchCenterLane) {
    const c = lane + (Math.max(1, w) - 1) * 0.5;
    return Math.abs(touchCenterLane - c);
  }

  function isFaceHit(lane, w, touchCenterLane) {
    return touchCenterLane >= lane - 0.5 && touchCenterLane <= lane + Math.max(1, w) - 0.5;
  }

  function inWidenedRange(lane, w, offset, touchCenterLane) {
    if (!Number.isFinite(touchCenterLane)) return false;
    return touchCenterLane >= lane - offset && touchCenterLane <= lane + Math.max(1, w) - 1 + offset;
  }

  // Exact FlickTailJudge.cs (early-swipe arming + 50ms grace after leaving/lifting)
  function createFlickTailJudge(tailLane, tailW, tailDir, tailAtMs, flickDistancePx) {
    const fingers = new Map(); // touchId -> { seen, accX, accY, winStartMs, armed, trueDirection, leftAtMs, swipeTimeMs }
    const inLanes = (centerLane) => inWidenedRange(tailLane, tailW, JUDGE_TUNING.FLICK_LANE_OFFSET, centerLane);

    function trySwipe(f, domDx, domDy, dtMs, nowMs) {
      if (f.winStartMs == null) {
        f.winStartMs = nowMs - Math.max(dtMs, 0);
        f.accX = 0;
        f.accY = 0;
      }
      f.accX += domDx;
      f.accY += domDy;
      const elapsedMs = nowMs - f.winStartMs;
      const accDist = Math.hypot(f.accX, f.accY);
      if (elapsedMs + 0.1 < REFERENCE_FRAME_MS && accDist < flickDistancePx) {
        return { passed: false, trueDirection: false };
      }
      const netX = f.accX;
      const netY = f.accY;
      f.accX = 0;
      f.accY = 0;
      f.winStartMs = nowMs;
      const res = FlickGesture.tryUpdate(netX, netY, REFERENCE_FRAME_SECONDS, tailDir, flickDistancePx);
      if (!res.passed) return res;
      const speedPxPerMs = Math.hypot(netX, netY) / Math.max(elapsedMs, 0.1);
      const minSpeed = flickDistancePx / REFERENCE_FRAME_MS;
      return { passed: speedPxPerMs >= minSpeed, trueDirection: res.trueDirection };
    }

    function settle(nowMs, directSwipeMs = null, directTrueDir = false) {
      let best = null;
      if (directSwipeMs != null) {
        const g = LongEndJudgement.evaluate(directSwipeMs - tailAtMs, directTrueDir);
        if (g.label !== 'NONE') best = { ...g, offsetMs: tailAtMs - directSwipeMs };
      }
      for (const f of fingers.values()) {
        if (!f.armed) continue;
        const dueMs = f.leftAtMs != null ? f.leftAtMs + HOLD_GRACE_MS : tailAtMs;
        if (dueMs > nowMs) continue;
        const g = LongEndJudgement.evaluate(dueMs - tailAtMs, f.trueDirection);
        if (g.label !== 'NONE' && (!best || GRADE_ORDER[g.label] > GRADE_ORDER[best.label])) {
          best = { ...g, offsetMs: tailAtMs - dueMs };
        }
      }
      if (best) fingers.clear();
      return best;
    }

    return {
      offer(touchId, phase, centerLane, prevCenterLane, domDx, domDy, dtMs, nowMs) {
        if (phase === 'cancel') {
          fingers.delete(touchId);
          return null;
        }
        const offsetMs = nowMs - tailAtMs; // negative = early
        let f = fingers.get(touchId);
        if (f) f.seen = true;
        if (offsetMs < -LongEndJudgement.EARLY_GOOD_MS || LongEndJudgement.isPast(offsetMs)) {
          return null;
        }
        const ended = phase === 'end';
        const moveLane = Number.isFinite(prevCenterLane) ? prevCenterLane : centerLane;
        const hasMove = (domDx * domDx + domDy * domDy) > 1e-6;
        if (hasMove && inLanes(moveLane)) {
          if (!f) {
            f = { seen: true, accX: 0, accY: 0, winStartMs: null, armed: false, trueDirection: false, leftAtMs: null, swipeTimeMs: 0 };
            fingers.set(touchId, f);
          }
          const sw = trySwipe(f, domDx, domDy, dtMs, nowMs);
          if (sw.passed) {
            if (offsetMs < 0) {
              f.armed = true;
              f.swipeTimeMs = nowMs;
              f.trueDirection = sw.trueDirection;
            } else {
              return settle(nowMs, nowMs, sw.trueDirection);
            }
          }
        }
        if (!f) return null;
        if (f.armed && f.leftAtMs == null && (ended || !inLanes(centerLane))) {
          f.leftAtMs = nowMs;
        } else if (!f.armed && ended) {
          fingers.delete(touchId);
        }
        return null;
      },
      endInputFrame(nowMs) {
        for (const [id, f] of fingers.entries()) {
          if (!f.seen) {
            if (f.armed) {
              if (f.leftAtMs == null) f.leftAtMs = nowMs;
            } else {
              fingers.delete(id);
              continue;
            }
          }
          f.seen = false;
        }
        const res = settle(nowMs);
        if (res) return res;
        if (LongEndJudgement.isPast(nowMs - tailAtMs)) {
          fingers.clear();
          return { label: 'MISS', desc: 'NONE', offsetMs: tailAtMs - nowMs };
        }
        return null;
      },
      clear() {
        fingers.clear();
      },
    };
  }

  // Exact 4-step LiveCandidatePipeline.cs for simultaneous multi-touch Began presses
  function allocatePressCandidates(pressInputs, candidateNotes, judgedTouchTimes, preferNoteFace = true) {
    // pressInputs: [{ touchId, centerLane, musicMs, candidates: [] }]
    for (const inp of pressInputs) {
      inp.candidates.length = 0;
    }

    // 1. Collect admissible press candidates for each Began input
    for (let ni = 0; ni < candidateNotes.length; ni += 1) {
      const note = candidateNotes[ni];
      if (!note || note.resolved || note.headState !== 'pending') continue;
      // Traces (non-flick) and headTrace notes are contact-judged, not press-judged
      if (note.type === 'trace' || note.headTrace) continue;
      // Standalone flick already armed by an earlier press waits for swipe in resident pass
      if (note.flick && !note.isHold && note.flickArmed) continue;

      const laneOff = JUDGE_TUNING.laneOffsetFor(note);
      for (let ii = 0; ii < pressInputs.length; ii += 1) {
        const inp = pressInputs[ii];
        if (!inWidenedRange(note.lane, note.w || 1, laneOff, inp.centerLane)) continue;
        const touchMinusNote = inp.musicMs - note.at;
        const okWin = note.flick
          ? PressCandidateWindow.acceptsFlick(touchMinusNote)
          : PressCandidateWindow.acceptsTap(touchMinusNote);
        if (!okWin) continue;

        // One-touch-one-note 1/6s guard
        const prevConsumed = judgedTouchTimes.get(inp.touchId);
        if (prevConsumed != null && (inp.musicMs - prevConsumed) <= RECENT_PRESS_GUARD_MS) {
          const win = JudgeWindow.windowForNote(note);
          const grade = JudgeWindow.resultFor(win, note.at - inp.musicMs, true).label;
          if (GRADE_ORDER[grade] <= GRADE_ORDER.GREAT) continue;
        }
        inp.candidates.push(note);
      }
    }

    const claimsShared = (note, claimant, other) => {
      const d1 = laneDistance(note.lane, note.w || 1, claimant.centerLane);
      const d2 = laneDistance(note.lane, note.w || 1, other.centerLane);
      if (d1 !== d2) return d1 < d2;
      return claimant.touchId < other.touchId;
    };

    const precedes = (a, b, centerLane = null) => {
      if (centerLane != null && a.at === b.at) {
        if (preferNoteFace) {
          const fa = isFaceHit(a.lane, a.w || 1, centerLane) ? 1 : 0;
          const fb = isFaceHit(b.lane, b.w || 1, centerLane) ? 1 : 0;
          if (fa !== fb) return fa > fb;
        }
        const da = laneDistance(a.lane, a.w || 1, centerLane);
        const db = laneDistance(b.lane, b.w || 1, centerLane);
        if (da !== db) return da < db;
      }
      if (a.at !== b.at) return a.at < b.at;
      return (a.chartOrder || 0) < (b.chartOrder || 0);
    };

    const sortList = (arr, centerLane = null) => {
      for (let i = 1; i < arr.length; i += 1) {
        const cur = arr[i];
        let j = i - 1;
        while (j >= 0 && precedes(cur, arr[j], centerLane)) {
          arr[j + 1] = arr[j];
          j -= 1;
        }
        arr[j + 1] = cur;
      }
    };

    // Deduplication Step 1: KeepSoleOptions
    if (pressInputs.length > 1) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const inp of pressInputs) {
          for (let i = inp.candidates.length - 1; i >= 0 && inp.candidates.length > 1; i -= 1) {
            const note = inp.candidates[i];
            let soleOfOther = false;
            for (const other of pressInputs) {
              if (other !== inp && other.candidates.length === 1 && other.candidates[0] === note) {
                soleOfOther = true;
                break;
              }
            }
            if (soleOfOther) {
              inp.candidates.splice(i, 1);
              changed = true;
            }
          }
        }
      }

      // Deduplication Step 2: AssignMatchedPairs
      const samePair = (a, b) => a.length === 2 && b.length === 2 && ((a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]));
      for (let i = 0; i < pressInputs.length; i += 1) {
        const keys = pressInputs[i].candidates;
        if (keys.length !== 2) continue;
        const grp = [];
        for (let j = 0; j < pressInputs.length; j += 1) {
          if (samePair(keys, pressInputs[j].candidates)) grp.push(j);
        }
        if (grp.length !== 2 || grp[0] !== i) continue;
        const pairKeys = keys.slice();
        sortList(pairKeys, null);
        const f0 = pressInputs[grp[0]];
        const f1 = pressInputs[grp[1]];
        let firstToF0;
        if (preferNoteFace && pairKeys[0].at === pairKeys[1].at) {
          const direct = (isFaceHit(pairKeys[0].lane, pairKeys[0].w || 1, f0.centerLane) ? 1 : 0)
            + (isFaceHit(pairKeys[1].lane, pairKeys[1].w || 1, f1.centerLane) ? 1 : 0);
          const swapped = (isFaceHit(pairKeys[0].lane, pairKeys[0].w || 1, f1.centerLane) ? 1 : 0)
            + (isFaceHit(pairKeys[1].lane, pairKeys[1].w || 1, f0.centerLane) ? 1 : 0);
          firstToF0 = direct !== swapped ? (direct > swapped) : claimsShared(pairKeys[0], f0, f1);
        } else {
          firstToF0 = claimsShared(pairKeys[0], f0, f1);
        }
        f0.candidates.length = 0;
        f1.candidates.length = 0;
        f0.candidates.push(firstToF0 ? pairKeys[0] : pairKeys[1]);
        f1.candidates.push(firstToF0 ? pairKeys[1] : pairKeys[0]);
        for (let j = 0; j < pressInputs.length; j += 1) {
          if (j === grp[0] || j === grp[1]) continue;
          const o = pressInputs[j].candidates;
          for (let k = o.length - 1; k >= 0; k -= 1) {
            if (o[k] === pairKeys[0] || o[k] === pairKeys[1]) o.splice(k, 1);
          }
        }
      }

      // Deduplication Step 3: ResolveByDistance
      for (const inp of pressInputs) {
        for (let i = inp.candidates.length - 1; i >= 0; i -= 1) {
          const note = inp.candidates[i];
          for (const other of pressInputs) {
            if (other === inp || !other.candidates.includes(note)) continue;
            if (claimsShared(note, other, inp)) {
              inp.candidates.splice(i, 1);
              break;
            }
          }
        }
      }
    }

    // Step 4: PickForOneFinger (prefer Great/Perfect over an earlier Good/Bad)
    const assignments = [];
    for (const inp of pressInputs) {
      if (!inp.candidates.length) continue;
      sortList(inp.candidates, inp.centerLane);
      let pick = -1;
      let earliest = -1;
      for (let i = 0; i < inp.candidates.length; i += 1) {
        const n = inp.candidates[i];
        const win = JudgeWindow.windowForNote(n);
        const grade = JudgeWindow.resultFor(win, n.at - inp.musicMs, true).label;
        if (GRADE_ORDER[grade] >= GRADE_ORDER.GREAT) {
          pick = i;
          break;
        }
        if (earliest < 0) earliest = i;
      }
      const idx = pick >= 0 ? pick : earliest;
      if (idx >= 0) {
        assignments.push({ input: inp, note: inp.candidates[idx] });
      }
    }
    return assignments;
  }

  window.OpenSekaiEngine = {
    REFERENCE_FRAME_SECONDS,
    REFERENCE_FRAME_MS,
    ON_TIME_HALF_MS,
    HOLD_GRACE_MS,
    RECENT_PRESS_GUARD_MS,
    CONTACT_WINDOW_MS,
    TAIL_TRACE_EARLY_MS,
    TAIL_TRACE_LATE_MS,
    GRADE_ORDER,
    JUDGE_WINDOWS,
    JUDGE_TUNING,
    PressCandidateWindow,
    LongEndJudgement,
    JudgeWindow,
    AudioClockDrift,
    LiveClock,
    FlickGesture,
    noteDisplayOffsetTimeMs,
    getNoteViewProgress,
    edgeToCenterLane,
    noteCenterBounds,
    laneDistance,
    isFaceHit,
    inWidenedRange,
    createFlickTailJudge,
    allocatePressCandidates,
  };
})();
