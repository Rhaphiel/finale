/* opensekai_judge.js — Project SEKAI judgement, ported from OpenSekai Atlas (MIT, https://github.com/Whirlw/opensekai-atlas)
 *
 * One frame of judging, in the order the OpenSekai live loop runs it:
 *   1. press pass   LiveCandidatePipeline: Began touches -> taps, unarmed flicks, long-note heads
 *                   (AdmitsPress lane+window rule, KeepSoleOptions / AssignMatchedPairs / ResolveByDistance /
 *                   PickForOneFinger, one touch one note)
 *   2. resident     FlickNote: an armed flick is completed by a 5 cm/s swipe of any finger in its lanes
 *                   FrictionFlickNote: a trace flick reads every sample in its lanes, graded at its time
 *                   FlickTailJudge: slide end flicks (early swipe armed, graded at tail / 50 ms after leaving)
 *   3. lifts        LiveHoldCoordinator.JudgeLifts: a finger leaving the screen releases one ordinary tail
 *                   (LongEndJudgement table, quick-tap rule)
 *   4. contacts     FrictionNote / ConnectionNote: trace notes, trace heads and trace tails by contact
 *   5. holds        LongNote.Body: any finger on the moving body holds it, 50 ms grace, combo ticks,
 *                   a held ordinary tail is Perfect at its time
 *   6. timeouts     JudgeWindow.IsPast for every note that is still open
 *
 * Lanes are OpenSekai lane-centre coordinates: lane i spans i-0.5 .. i+0.5, a note at lane l with width w
 * covers centres l .. l+w-1 and is judged on that range widened by its category's offset
 * (JudgeTuning.Shipped: normal 1.25, long 1.5, flick 1.5).
 * Times are chart milliseconds on the music clock.
 */
(() => {
  'use strict';

  const OSE = window.OpenSekaiEngine;
  const F = 1000 / 60; // one reference frame
  const OUTSIDE = -Infinity;
  const OFF_NORMAL = 1.25;
  const OFF_LONG = 1.5;
  const OFF_FLICK = 1.5;
  const PRESS_EARLY = 125;
  const PRESS_TAP_LATE = 125;
  const PRESS_FLICK_LATE = 141.7;
  const CONTACT = 5 * F; // ConnectionNote.CONTACT_WINDOW_FRAMES
  const TRACE_TAIL_EARLY = 6.5 * F; // FrictionNote tail window
  const TRACE_TAIL_LATE = 8 * F;
  const TF_EARLY = 6.5 * F; // FrictionFlickNote GradeEarlyWindow
  const TF_LATE = 7.5 * F; // GradeLateWindow
  const TF_MISS_AFTER = 8.5 * F;
  const GRACE = 3 * F; // LongNote.HoldGraceSeconds
  const QUICK_TAP = 1000 / 6; // LiveHoldCoordinator.QUICK_TAP_SECONDS
  const ON_TIME = 1000 / 120;
  const LIST_LEAD = 350; // JudgeListLead.SECONDS
  const RANK = { NONE: 0, MISS: 1, BAD: 2, GOOD: 3, GREAT: 4, PERFECT: 5 };
  const W = OSE.JUDGE_WINDOWS;
  const LongEnd = OSE.LongEndJudgement;

  const resultFor = (win, noteMinusInput, isDirection = true) => OSE.JudgeWindow.resultFor(win, noteMinusInput, isDirection);
  const accepts = (win, noteMinusInput) => noteMinusInput < win.badBefore && noteMinusInput > -win.badAfter;
  const finite = (x) => Number.isFinite(x);

  function swipe(dx, dy, dtSec, dir, distPx) {
    return OSE.FlickGesture.tryUpdate(dx, dy, Math.max(1 / 240, Math.min(0.1, dtSec)), dir, distPx);
  }

  // ---------------------------------------------------------------- FlickTailJudge (slide end flick)
  class TailFlick {
    constructor(key, dir, early, late, grade, distPx) {
      this.key = key;
      this.dir = dir;
      this.early = early;
      this.late = late;
      this.grade = grade; // (touchMs, trueDirection) -> {label, desc} | null
      this.dist = distPx;
      this.fingers = new Map();
      this.lastFrame = null;
    }

    frameDelta(now) {
      return this.lastFrame != null && now > this.lastFrame ? Math.min(now - this.lastFrame, 100) : F;
    }

    inLanes(lane) {
      if (!finite(lane)) return false;
      const r = this.key.tailRange;
      return lane >= r[0] && lane <= r[1];
    }

    trySwipe(f, dx, dy, dtMs, now) {
      if (f.winStart == null) {
        f.winStart = now - Math.max(dtMs, 0);
        f.ax = 0;
        f.ay = 0;
      }
      f.ax += dx;
      f.ay += dy;
      const elapsed = now - f.winStart;
      if (elapsed + 0.1 < F && Math.hypot(f.ax, f.ay) < this.dist) return null;
      const nx = f.ax;
      const ny = f.ay;
      f.ax = 0;
      f.ay = 0;
      f.winStart = now;
      const g = swipe(nx, ny, 1 / 60, this.dir, this.dist);
      if (!g.passed) return null;
      const speed = Math.hypot(nx, ny) / Math.max(elapsed, 0.1);
      return speed >= this.dist / F ? g : null;
    }

    offer(s, frameDt) {
      if (this.key.tailSettled || s.phase === 'cancel') return null;
      const now = s.t;
      const offset = now - this.key.endAt;
      let f = this.fingers.get(s.id);
      if (f) f.seen = true;
      if (offset < -this.early || offset > this.late) return null;
      const ended = s.phase === 'ended';
      const moveLane = finite(s.prevLane) || ended ? s.prevLane : s.lane;
      const moved = s.dx * s.dx + s.dy * s.dy > 0;
      if (moved && this.inLanes(moveLane)) {
        if (!f) {
          f = { seen: true, winStart: null, ax: 0, ay: 0, armed: false, trueDir: false, leftAt: null, swipeAt: 0 };
          this.fingers.set(s.id, f);
        }
        const g = this.trySwipe(f, s.dx, s.dy, frameDt, now);
        if (g) {
          if (offset < 0) {
            f.armed = true;
            f.swipeAt = now;
            f.trueDir = g.trueDirection;
          } else {
            const done = this.settle(now, now, g.trueDirection);
            if (done) return done;
          }
        }
      }
      if (!f) return null;
      if (f.armed && f.leftAt == null && (ended || !this.inLanes(s.lane))) f.leftAt = now;
      else if (!f.armed && ended) this.fingers.delete(s.id);
      return null;
    }

    endFrame(now) {
      this.lastFrame = now;
      for (const [id, f] of this.fingers) {
        if (!f.seen) {
          if (f.armed) {
            if (f.leftAt == null) f.leftAt = now;
          } else {
            this.fingers.delete(id);
            continue;
          }
        }
        f.seen = false;
      }
      const done = this.settle(now, null, false);
      if (done) return done;
      if (now - this.key.endAt > this.late) return { label: 'MISS', desc: 'NONE', t: now };
      return null;
    }

    settle(now, swipeAt, swipeDir) {
      let best = null;
      if (swipeAt != null) {
        const g = this.grade(swipeAt, swipeDir);
        if (g) best = { ...g, t: swipeAt };
      }
      for (const f of this.fingers.values()) {
        if (!f.armed) continue;
        const due = f.leftAt != null ? f.leftAt + GRACE : this.key.endAt;
        if (due > now) continue;
        const g = this.grade(due, f.trueDir);
        if (g && (!best || RANK[g.label] > RANK[best.label])) best = { ...g, t: f.swipeAt };
      }
      if (best) this.fingers.clear();
      return best;
    }
  }

  // ---------------------------------------------------------------- note keys
  function classify(n) {
    if (n.isHold) return 'hold';
    if (n.type === 'trace') return n.flick ? 'traceFlick' : 'trace';
    return n.flick ? 'flick' : 'tap';
  }

  function range(lane, w, off) {
    return [lane - off, lane + Math.max(1, w) - 1 + off];
  }

  function makeKey(n, order, opts) {
    const kind = classify(n);
    const w = n.w || 1;
    const k = {
      n,
      kind,
      order,
      at: n.at,
      endAt: n.isHold ? n.endAt : n.at,
      critical: Boolean(n.critical),
      done: false,
      laneStart: n.lane,
      laneEnd: n.lane + w - 1,
    };
    if (kind === 'tap') {
      k.range = range(n.lane, w, OFF_NORMAL);
      k.win = k.critical ? W.Normal_Critical : W.Normal;
    } else if (kind === 'flick') {
      k.range = range(n.lane, w, OFF_FLICK);
      k.win = k.critical ? W.Flick_Critical : W.Flick;
      k.armed = false;
      k.armedBy = new Set();
    } else if (kind === 'trace') {
      k.range = range(n.lane, w, OFF_NORMAL);
      k.contactAt = null;
    } else if (kind === 'traceFlick') {
      k.range = range(n.lane, w, OFF_FLICK);
      k.tf = { fingers: new Set(), moved: false, everCorrect: false, correctAt: 0, lastSwipeAt: 0, still: 0, swiped: false, contact: false };
    } else {
      const head = n.points ? n.points[0] : { lane: n.lane, w };
      const tail = n.points ? n.points[n.points.length - 1] : { lane: n.lane, w };
      k.headKind = n.hiddenHead ? 'hidden' : (n.headTrace ? 'trace' : 'press');
      if (n.hiddenTail) k.tailKind = 'hidden';
      else if (n.tailTrace && n.tailFlick) k.tailKind = 'traceFlick';
      else if (n.tailFlick) k.tailKind = 'flick';
      else if (n.tailTrace) k.tailKind = 'trace';
      else k.tailKind = opts.releaseTails ? 'release' : 'silent';
      k.range = range(head.lane, head.w, OFF_LONG); // head (bar) judge lanes
      k.laneStart = head.lane;
      k.laneEnd = head.lane + (head.w || 1) - 1;
      k.win = k.critical ? W.Long_Critical : W.Long;
      const tailOff = k.tailKind === 'trace' ? OFF_NORMAL : (k.tailKind === 'flick' || k.tailKind === 'traceFlick' ? OFF_FLICK : OFF_LONG);
      k.tailRange = range(tail.lane, tail.w, tailOff);
      k.tailLaneCenter = tail.lane + ((tail.w || 1) - 1) / 2;
      k.tailCritical = Boolean(n.tailCritical);
      k.headSettled = k.headKind === 'hidden';
      k.headHitAt = null;
      k.headContactAt = null;
      k.tailSettled = k.tailKind === 'hidden' || k.tailKind === 'silent';
      k.tailContactAt = null;
      k.state = 'scrolling'; // LongNote.Body: scrolling | input | last | release
      k.graceAt = 0;
      k.pressedThisFrame = false;
      k.everTouched = false;
      k.tickIdx = 0;
      if (k.tailKind === 'flick') {
        k.tailJudge = new TailFlick(k, n.tailFlick, LongEnd.EARLY_GOOD_MS, LongEnd.LATE_GOOD_MS,
          (t, dir) => {
            const g = LongEnd.evaluate(t - k.endAt, dir);
            return g.label === 'NONE' ? null : g;
          }, opts.flickDistancePx);
      } else if (k.tailKind === 'traceFlick') {
        k.tailJudge = new TailFlick(k, n.tailFlick, TF_EARLY, TF_LATE,
          (t, dir) => {
            if (t < k.endAt - TF_EARLY || t > k.endAt + TF_LATE) return null;
            return dir ? { label: 'PERFECT', desc: 'JUST' } : { label: 'GREAT', desc: 'FLICK_MISS' };
          }, opts.flickDistancePx);
      }
    }
    return k;
  }

  /** Judged items a note contributes to the 1,000,000 score split (and to the combo). */
  function countFor(n, releaseTails = true) {
    if (!n.isHold) return 1;
    let c = (n.ticks ? n.ticks.length : 0);
    if (!n.hiddenHead) c += 1;
    if (!n.hiddenTail && (n.tailFlick || n.tailTrace || releaseTails)) c += 1;
    return c;
  }

  // ---------------------------------------------------------------- press pipeline (LiveCandidatePipeline)
  const center = (k) => (k.laneStart + k.laneEnd) * 0.5;
  const laneDistance = (k, lane) => Math.abs(lane - center(k));
  const faceHit = (k, lane) => (lane >= k.laneStart - 0.5 && lane <= k.laneEnd + 0.5 ? 1 : 0);

  function pressGrade(k, t) {
    return resultFor(k.win, k.at - t, true).label;
  }

  function precedesForOneFinger(a, b) {
    if (a.at !== b.at) return a.at < b.at;
    return a.order < b.order;
  }

  function precedes(a, b, lane) {
    if (lane != null && a.at === b.at) {
      const fa = faceHit(a, lane);
      const fb = faceHit(b, lane);
      if (fa !== fb) return fa > fb;
      const da = laneDistance(a, lane);
      const db = laneDistance(b, lane);
      if (da !== db) return da < db;
    }
    return precedesForOneFinger(a, b);
  }

  function sortKeys(arr, lane = null) {
    for (let i = 1; i < arr.length; i += 1) {
      const cur = arr[i];
      let j = i - 1;
      while (j >= 0 && precedes(cur, arr[j], lane)) {
        arr[j + 1] = arr[j];
        j -= 1;
      }
      arr[j + 1] = cur;
    }
  }

  function claims(k, claimant, other) {
    const d1 = laneDistance(k, claimant.lane);
    const d2 = laneDistance(k, other.lane);
    if (d1 !== d2) return d1 < d2;
    return claimant.id < other.id;
  }

  function deduplicate(inputs) {
    // 1. KeepSoleOptions
    let changed = true;
    while (changed) {
      changed = false;
      for (const inp of inputs) {
        for (let i = inp.cands.length - 1; i >= 0 && inp.cands.length > 1; i -= 1) {
          if (i >= inp.cands.length) continue;
          const k = inp.cands[i];
          if (inputs.some((o) => o !== inp && o.cands.length === 1 && o.cands[0] === k)) {
            inp.cands.splice(i, 1);
            changed = true;
          }
        }
      }
    }
    // 2. AssignMatchedPairs
    const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
    for (let i = 0; i < inputs.length; i += 1) {
      const keys = inputs[i].cands;
      if (keys.length !== 2) continue;
      const grp = [];
      for (let j = 0; j < inputs.length; j += 1) if (same(keys, inputs[j].cands)) grp.push(j);
      if (grp.length !== 2 || grp[0] !== i) continue;
      const pair = keys.slice();
      sortKeys(pair);
      const f0 = inputs[grp[0]];
      const f1 = inputs[grp[1]];
      let firstToF0;
      if (pair[0].at === pair[1].at) {
        const direct = faceHit(pair[0], f0.lane) + faceHit(pair[1], f1.lane);
        const swapped = faceHit(pair[0], f1.lane) + faceHit(pair[1], f0.lane);
        firstToF0 = direct !== swapped ? direct > swapped : claims(pair[0], f0, f1);
      } else {
        firstToF0 = claims(pair[0], f0, f1);
      }
      f0.cands = [firstToF0 ? pair[0] : pair[1]];
      f1.cands = [firstToF0 ? pair[1] : pair[0]];
      for (let j = 0; j < inputs.length; j += 1) {
        if (j === grp[0] || j === grp[1]) continue;
        inputs[j].cands = inputs[j].cands.filter((x) => x !== pair[0] && x !== pair[1]);
      }
    }
    // 3. ResolveByDistance
    for (const inp of inputs) {
      for (let i = inp.cands.length - 1; i >= 0; i -= 1) {
        const k = inp.cands[i];
        for (const o of inputs) {
          if (o === inp || !o.cands.includes(k)) continue;
          if (claims(k, o, inp)) {
            inp.cands.splice(i, 1);
            break;
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------- session
  function createSession(opts) {
    const cb = opts.callbacks;
    const samplePath = opts.samplePath;
    const dist = opts.flickDistancePx;
    const keys = opts.notes.map((n, i) => makeKey(n, i, opts));
    keys.sort((a, b) => a.at - b.at || a.order - b.order);
    const touches = new Map(); // id -> { lane, alive, keyPressAt, pressConsumedAt }
    let cursor = 0;
    let lastNow = null;

    function active(now) {
      while (cursor < keys.length && keys[cursor].done) cursor += 1;
      const out = [];
      for (let i = cursor; i < keys.length; i += 1) {
        const k = keys[i];
        if (k.at - now > LIST_LEAD) break;
        if (!k.done) out.push(k);
      }
      return out;
    }

    function fxOf(k, part) {
      if (k.kind !== 'hold') return { lane: k.n.lane, w: k.n.w || 1, critical: k.critical };
      if (part === 'tail') {
        const p = k.n.points[k.n.points.length - 1];
        return { lane: p.lane, w: p.w, critical: k.tailCritical };
      }
      if (part === 'head') {
        const p = k.n.points[0];
        return { lane: p.lane, w: p.w, critical: k.critical };
      }
      return null;
    }

    function emit(k, part, label, desc, t, extra = null) {
      const offset = part === 'tick' ? 0 : (k.kind === 'hold' && part === 'tail' ? k.endAt - t : k.at - t);
      cb.judge(k.n, part, label, desc || 'NONE', offset, extra || fxOf(k, part));
    }

    function finishSingle(k, label, desc, t) {
      k.done = true;
      k.n.resolved = true;
      emit(k, k.kind, label, desc, t);
    }

    function bodySpan(k, t) {
      const c = Math.max(k.at, Math.min(k.endAt, t));
      return samplePath(k.n.points, c);
    }

    function bodyRange(k, t) {
      const sp = bodySpan(k, t);
      return [sp.lane - OFF_LONG, sp.lane + sp.w - 1 + OFF_LONG, sp];
    }

    function settleHead(k, label, desc, t) {
      k.headSettled = true;
      const n = k.n;
      if (label === 'MISS') {
        n.headState = 'missed';
      } else {
        n.headState = 'hit';
        k.headHitAt = t;
        k.everTouched = true;
        k.pressedThisFrame = true;
        k.state = 'input';
        n.holdState = 'input';
        n.holding = true;
      }
      emit(k, 'head', label, desc, t);
    }

    function settleTail(k, label, desc, t) {
      if (k.tailSettled) return;
      k.tailSettled = true;
      k.n.tailDone = true;
      // combo points still open when the end is decided settle with it (LongNote.SettleComboPointsAtEnd)
      flushTicks(k, Infinity, label !== 'MISS', t);
      emit(k, 'tail', label, desc, t);
    }

    function flushTicks(k, upTo, good, t) {
      const ticks = k.n.ticks || [];
      while (k.tickIdx < ticks.length && ticks[k.tickIdx].at <= upTo) {
        const tk = ticks[k.tickIdx];
        k.tickIdx += 1;
        if (tk.resolved) continue;
        tk.resolved = true;
        emit(k, 'tick', good ? 'PERFECT' : 'MISS', good ? 'JUST' : 'NONE', t, {
          lane: tk.lane, w: tk.w, critical: tk.critical != null ? Boolean(tk.critical) : k.critical, hiddenTick: tk.visible === false,
        });
      }
    }

    function maybeFinishHold(k, now) {
      if (k.done || !k.tailSettled) return;
      const independent = k.tailKind !== 'release';
      if (independent && now < k.endAt) return;
      if (!k.headSettled) return;
      flushTicks(k, Infinity, k.state === 'input' || k.state === 'last', now);
      k.done = true;
      const n = k.n;
      n.resolved = true;
      n.holding = false;
      n.holdState = 'done';
      if (k.tailJudge) k.tailJudge.fingers.clear();
    }

    // Build this frame's samples: per touch one Began, one merged Moved, one Ended, or a Stationary.
    function buildSamples(raw, now) {
      const agg = new Map();
      for (const s of raw) {
        let a = agg.get(s.touchId);
        if (!a) {
          a = { began: null, move: null, end: null };
          agg.set(s.touchId, a);
        }
        if (s.phase === 'began') {
          a.began = { id: s.touchId, phase: 'began', lane: s.centerLane, prevLane: s.centerLane, dx: 0, dy: 0, t: s.musicMs };
        } else if (s.phase === 'move') {
          if (!a.move) {
            const prev = a.began ? a.began.lane : (touches.get(s.touchId)?.lane ?? s.prevCenterLane);
            a.move = { id: s.touchId, phase: 'moved', lane: s.centerLane, prevLane: prev, dx: 0, dy: 0, t: s.musicMs };
          }
          a.move.dx += s.domDx || 0;
          a.move.dy += s.domDy || 0;
          a.move.lane = s.centerLane;
          a.move.t = Math.max(a.move.t, s.musicMs);
        } else {
          const prev = a.move ? a.move.lane : (a.began ? a.began.lane : (touches.get(s.touchId)?.lane ?? s.centerLane));
          a.end = { id: s.touchId, phase: s.phase === 'cancel' ? 'cancel' : 'ended', lane: s.phase === 'cancel' ? OUTSIDE : s.centerLane, prevLane: prev, dx: s.domDx || 0, dy: s.domDy || 0, t: s.musicMs };
        }
      }
      const out = [];
      for (const [id, a] of agg) {
        if (a.began) {
          touches.set(id, { lane: a.began.lane, alive: true, keyPressAt: null, pressConsumedAt: null });
          out.push(a.began);
        }
        const st = touches.get(id);
        if (!st) continue; // a move/end of a touch that began before this live: ignored
        if (a.move) {
          if (a.began) a.move.t = Math.max(a.move.t, a.began.t);
          out.push(a.move);
          st.lane = a.move.lane;
        }
        if (a.end) {
          out.push(a.end);
          st.alive = false;
        }
      }
      for (const [id, st] of touches) {
        if (st.alive && !agg.has(id)) out.push({ id, phase: 'stationary', lane: st.lane, prevLane: st.lane, dx: 0, dy: 0, t: now });
      }
      return out;
    }

    function pressPass(samples, act) {
      const inputs = [];
      for (const s of samples) {
        if (s.phase !== 'began' || !finite(s.lane)) continue;
        const inp = { id: s.id, lane: s.lane, t: s.t, cands: [], s };
        for (const k of act) {
          let isPress = false;
          let late = PRESS_TAP_LATE;
          if (k.kind === 'tap') isPress = true;
          else if (k.kind === 'flick') {
            isPress = !k.armed;
            late = PRESS_FLICK_LATE;
          } else if (k.kind === 'hold') isPress = k.headKind === 'press' && !k.headSettled;
          if (!isPress) continue;
          if (s.lane < k.range[0] || s.lane > k.range[1]) continue;
          const off = s.t - k.at;
          if (off < -PRESS_EARLY - 1e-3 || off > late + 1e-3) continue;
          inp.cands.push(k);
        }
        if (inp.cands.length) inputs.push(inp);
      }
      if (!inputs.length) return;
      if (inputs.length > 1) deduplicate(inputs);
      inputs.sort((a, b) => a.t - b.t);
      for (const inp of inputs) {
        sortKeys(inp.cands, inp.lane);
        let pick = -1;
        let earliest = -1;
        for (let i = 0; i < inp.cands.length; i += 1) {
          const k = inp.cands[i];
          if (k.done || (k.kind === 'hold' && k.headSettled) || (k.kind === 'flick' && k.armed)) continue;
          const g = k.kind === 'flick' ? resultFor(k.win, k.at - inp.t, true).label : pressGrade(k, inp.t);
          if (RANK[g] >= RANK.GREAT) {
            pick = i;
            break;
          }
          if (earliest < 0) earliest = i;
        }
        const idx = pick >= 0 ? pick : earliest;
        if (idx < 0) continue;
        const k = inp.cands[idx];
        const st = touches.get(inp.id);
        if (st) st.pressConsumedAt = inp.t;
        if (k.kind === 'tap') {
          const r = resultFor(k.win, k.at - inp.t, true);
          if (st) st.keyPressAt = inp.t;
          finishSingle(k, r.label, r.desc, inp.t);
        } else if (k.kind === 'flick') {
          k.armed = true;
          k.armedBy.add(inp.id);
          k.n.flickArmed = true;
          if (st) st.keyPressAt = inp.t;
        } else {
          const r = resultFor(k.win, k.at - inp.t, true);
          settleHead(k, r.label, r.desc, inp.t);
        }
      }
    }

    function flickPass(samples, act, dtSec) {
      for (const s of samples) {
        if (!(s.dx || s.dy) || s.phase === 'cancel') continue;
        let best = null;
        for (const k of act) {
          if (k.kind !== 'flick' || !k.armed || k.done) continue;
          const own = k.armedBy.has(s.id);
          if (!own && (s.lane < k.range[0] || s.lane > k.range[1])) continue;
          if (!accepts(k.win, k.at - s.t)) continue;
          if (!best || (own && !best.own) || (own === best.own && k.at < best.k.at)) best = { k, own };
        }
        if (!best) continue;
        const k = best.k;
        const g = swipe(s.dx, s.dy, dtSec, k.n.flick, dist);
        if (!g.passed) continue;
        const r = resultFor(k.win, k.at - s.t, g.trueDirection);
        finishSingle(k, r.label, r.desc, s.t);
      }
    }

    function traceFlickPass(samples, act, now, dtSec) {
      for (const k of act) {
        if (k.kind !== 'traceFlick' || k.done) continue;
        const tf = k.tf;
        tf.contact = false;
        tf.swiped = false;
        for (const s of samples) {
          if (s.phase === 'cancel') continue;
          const registered = tf.fingers.has(s.id);
          const inLanes = finite(s.lane) && s.lane >= k.range[0] && s.lane <= k.range[1];
          if (!registered) {
            if (!inLanes || s.t <= k.at - TF_EARLY || s.t >= k.at + TF_LATE) continue;
            tf.fingers.add(s.id);
          }
          if (inLanes) tf.contact = true;
          if (!(s.dx || s.dy)) continue;
          const g = swipe(s.dx, s.dy, dtSec, k.n.flick, dist);
          if (!g.passed) continue;
          tf.moved = true;
          tf.swiped = true;
          tf.lastSwipeAt = s.t;
          if (g.trueDirection) {
            tf.everCorrect = true;
            tf.correctAt = s.t;
            if (s.t >= k.at + ON_TIME) {
              finishTraceFlick(k, s.t, true);
              break;
            }
          }
        }
        if (k.done) continue;
        tf.still = tf.swiped ? 0 : tf.still + 1;
        if (now >= k.at && tf.everCorrect && tf.correctAt < k.at) finishTraceFlick(k, k.at, true);
        else if (now > k.at + TF_MISS_AFTER) finishSingle(k, 'MISS', 'NONE', now);
        else if (now >= k.at && tf.moved && (!tf.contact || tf.still >= 2)) {
          finishTraceFlick(k, Math.max(tf.lastSwipeAt, k.at), tf.everCorrect);
        }
      }
    }

    function finishTraceFlick(k, t, correct) {
      const inWin = t >= k.at - TF_EARLY && t <= k.at + TF_LATE;
      if (!inWin) finishSingle(k, 'MISS', 'NONE', t);
      else if (correct) finishSingle(k, 'PERFECT', 'JUST', t);
      else finishSingle(k, 'GREAT', 'FLICK_MISS', t);
    }

    function tailFlickPass(samples, act, now) {
      for (const k of act) {
        if (k.kind !== 'hold' || !k.tailJudge || k.tailSettled) continue;
        const tj = k.tailJudge;
        const dtMs = tj.frameDelta(now);
        for (const s of samples) {
          const r = tj.offer(s, dtMs);
          if (r) {
            settleTail(k, r.label, r.desc, r.t);
            break;
          }
        }
        if (!k.tailSettled) {
          const r = tj.endFrame(now);
          if (r) settleTail(k, r.label, r.desc, r.t);
        }
      }
    }

    function liftPass(samples, act) {
      for (const s of samples) {
        if (s.phase !== 'ended' || !finite(s.lane)) continue;
        const st = touches.get(s.id);
        const pressAt = st ? st.keyPressAt : null;
        let best = null;
        for (const k of act) {
          if (k.kind !== 'hold' || k.tailKind !== 'release' || k.tailSettled) continue;
          if (s.lane < k.tailRange[0] || s.lane > k.tailRange[1]) continue;
          const off = s.t - k.endAt;
          if (!LongEnd.accepts(off)) continue;
          if (pressAt != null && s.t <= pressAt + QUICK_TAP && !LongEnd.isPerfect(off)) continue;
          const d = Math.abs(s.lane - k.tailLaneCenter);
          if (!best || k.endAt < best.k.endAt || (k.endAt === best.k.endAt && (d < best.d || (d === best.d && k.order < best.k.order)))) {
            best = { k, d };
          }
        }
        if (!best) continue;
        const g = LongEnd.evaluate(s.t - best.k.endAt, true);
        if (g.label !== 'NONE') settleTail(best.k, g.label, g.desc, s.t);
      }
    }

    function contactIn(samples, rng, from, to) {
      let first = null;
      for (const s of samples) {
        if (s.phase === 'cancel' || !finite(s.lane)) continue;
        if (s.lane < rng[0] || s.lane > rng[1]) continue;
        if (s.t < from || s.t > to) continue;
        if (first == null || s.t < first) first = s.t;
      }
      return first;
    }

    function contactPass(samples, act, now) {
      for (const k of act) {
        if (k.kind === 'trace' && !k.done) {
          const c = contactIn(samples, k.range, k.at - CONTACT, k.at + CONTACT);
          if (c != null && k.contactAt == null) k.contactAt = c;
          if (k.contactAt != null && now >= k.at) finishSingle(k, 'PERFECT', 'JUST', Math.max(k.at, k.contactAt));
        } else if (k.kind === 'hold') {
          if (k.headKind === 'trace' && !k.headSettled) {
            const c = contactIn(samples, k.range, k.at - CONTACT, k.at + CONTACT);
            if (c != null && k.headContactAt == null) k.headContactAt = c;
            if (k.headContactAt != null && now >= k.at) settleHead(k, 'PERFECT', 'JUST', Math.max(k.at, k.headContactAt));
          }
          if (k.tailKind === 'trace' && !k.tailSettled) {
            const c = contactIn(samples, k.tailRange, k.endAt - TRACE_TAIL_EARLY, k.endAt + TRACE_TAIL_LATE);
            if (c != null && k.tailContactAt == null) k.tailContactAt = c;
            if (k.tailContactAt != null && now >= k.endAt) settleTail(k, 'PERFECT', 'JUST', Math.max(k.endAt, k.tailContactAt));
          }
        }
      }
    }

    function holdPass(act, now) {
      for (const k of act) {
        if (k.kind !== 'hold' || k.done) continue;
        const n = k.n;
        if (k.headKind === 'hidden' && n.headState === 'pending' && now >= k.at) n.headState = 'passed';
        const headResolved = k.headSettled && (k.headKind !== 'hidden' || now >= k.at);
        const [lo, hi, sp] = bodyRange(k, now);
        let covered = false;
        for (const st of touches.values()) {
          if (st.alive && finite(st.lane) && st.lane >= lo && st.lane <= hi) {
            covered = true;
            break;
          }
        }
        if (headResolved) {
          const fingerOn = covered || k.pressedThisFrame;
          k.pressedThisFrame = false;
          if (fingerOn) {
            if (k.state !== 'input' && k.state !== 'last' && now <= k.endAt) cb.pickup?.(n, sp.lane, sp.w);
            k.state = 'input';
            k.everTouched = true;
          } else if (k.state === 'input') {
            k.state = 'last';
            k.graceAt = now;
          } else if (k.state === 'last') {
            if (now - k.graceAt > GRACE) k.state = 'release';
          } else if (k.state === 'scrolling') {
            k.state = 'release';
          }
          n.holdState = k.state;
          n.holding = k.state === 'input';
          // combo points (LongHoldCombo): judged through the bar when their time comes
          const ticks = n.ticks || [];
          const held = k.state === 'input' || k.state === 'last';
          while (k.tickIdx < ticks.length && ticks[k.tickIdx].at <= now) {
            const tk = ticks[k.tickIdx];
            k.tickIdx += 1;
            if (tk.resolved) continue;
            tk.resolved = true;
            emit(k, 'tick', held ? 'PERFECT' : 'MISS', held ? 'JUST' : 'NONE', tk.at, {
              lane: tk.lane, w: tk.w, critical: tk.critical != null ? Boolean(tk.critical) : k.critical, hiddenTick: tk.visible === false,
            });
          }
          // an ordinary end held to its time is Perfect
          if (!k.tailSettled && k.tailKind === 'release' && now >= k.endAt && held) settleTail(k, 'PERFECT', 'JUST', k.endAt);
        }
        if (k.tailKind === 'hidden' || k.tailKind === 'silent') {
          if (now >= k.endAt) k.tailSettled = true;
        }
      }
    }

    function timeoutPass(act, now) {
      for (const k of act) {
        if (k.done) continue;
        if (k.kind === 'tap' || k.kind === 'flick') {
          if (k.at - now < -k.win.badAfter) {
            finishSingle(k, 'MISS', 'NONE', now);
            k.n.flickArmed = false;
          }
        } else if (k.kind === 'trace') {
          if (now - k.at > CONTACT) finishSingle(k, 'MISS', 'NONE', now);
        } else if (k.kind === 'hold') {
          if (!k.headSettled) {
            const late = k.headKind === 'trace' ? CONTACT : k.win.badAfter;
            if (now - k.at > late) settleHead(k, 'MISS', 'NONE', now);
          }
          if (!k.tailSettled) {
            const late = k.tailKind === 'trace' ? TRACE_TAIL_LATE : (k.tailKind === 'release' ? LongEnd.LATE_GOOD_MS : Infinity);
            if (now - k.endAt > late) settleTail(k, 'MISS', 'NONE', now);
          }
          maybeFinishHold(k, now);
        }
      }
    }

    return {
      keys,
      frame(now, raw) {
        const dtSec = lastNow == null ? 1 / 60 : Math.max(1 / 240, Math.min(0.1, (now - lastNow) / 1000));
        lastNow = now;
        const samples = buildSamples(raw, now);
        const act = active(now);
        pressPass(samples, act);
        flickPass(samples, act, dtSec);
        traceFlickPass(samples, act, now, dtSec);
        tailFlickPass(samples, act, now);
        liftPass(samples, act);
        contactPass(samples, act, now);
        holdPass(act, now);
        timeoutPass(act, now);
        for (const [id, st] of touches) if (!st.alive) touches.delete(id);
      },
      auto(now) {
        lastNow = now;
        for (const k of active(now)) {
          if (k.done) continue;
          if (k.kind !== 'hold') {
            if (now >= k.at) finishSingle(k, 'PERFECT', 'JUST', k.at);
            continue;
          }
          if (!k.headSettled && now >= k.at) settleHead(k, 'PERFECT', 'JUST', k.at);
          if (k.headKind === 'hidden' && k.n.headState === 'pending' && now >= k.at) k.n.headState = 'passed';
          if (k.headSettled && now >= k.at) {
            k.state = 'input';
            k.n.holdState = 'input';
            k.n.holding = now < k.endAt;
            const ticks = k.n.ticks || [];
            while (k.tickIdx < ticks.length && ticks[k.tickIdx].at <= now) {
              const tk = ticks[k.tickIdx];
              k.tickIdx += 1;
              if (tk.resolved) continue;
              tk.resolved = true;
              emit(k, 'tick', 'PERFECT', 'JUST', tk.at, {
                lane: tk.lane, w: tk.w, critical: tk.critical != null ? Boolean(tk.critical) : k.critical, hiddenTick: tk.visible === false,
              });
            }
          }
          if (!k.tailSettled && now >= k.endAt) settleTail(k, 'PERFECT', 'JUST', k.endAt);
          if (k.tailKind === 'hidden' || k.tailKind === 'silent') {
            if (now >= k.endAt) k.tailSettled = true;
          }
          maybeFinishHold(k, now);
        }
      },
      /** True while a finger rests on the bar (for drawing the lit body). */
      isHeld(n) {
        return Boolean(n.holding);
      },
      reset() {
        touches.clear();
        lastNow = null;
      },
    };
  }

  window.OpenSekaiJudge = { createSession, countFor, OUTSIDE };
})();
