// Regression tests for the v53+ Sonolus engine. Run: node --test scripts/test_sonolus_engine.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
require('../app/src/main/assets/sonolus_engine.js');
const SE = window.SonolusEngine;

function note(at, lane, options = {}) {
  return { at, lane, w: 1, critical: false, flick: false, type: 'tap', isHold: false,
    headState: 'pending', resolved: false, ticks: [], ...options };
}
function began(id, lane, musicMs) {
  return { touchId: id, phase: 'began', centerLane: lane, prevCenterLane: lane, musicMs,
    domDx: 0, domDy: 0, dtMs: 0 };
}
function run(notes, frames) {
  const hits = [];
  const session = SE.createSession({ notes,
    samplePath: () => ({ lane: 0, w: 1 }),
    releaseTails: true,
    callbacks: { judge: (n, part, label, desc, offsetMs) => hits.push([n.at, n.lane, label, offsetMs]), pickup: () => {} } });
  for (const [nowMs, batch] of frames) session.frame(nowMs, batch || []);
  return hits;
}

test('LiveClock takes a 180ms rAF gap in one step instead of capping at 100ms', () => {
  const c = new SE.LiveClock();
  c.reset(0);
  assert.equal(c.step(180, 180), 180);
  assert.equal(c.step(200, 200), 200);
  assert.equal(c.step(150, 150), 200, 'a stale timestamp must not rewind the clock');
});

test('two simultaneous fingers each judge their own note', () => {
  const hits = run([note(1000, 0), note(1000, 2)], [[1010, [began(1, 0, 1000), began(2, 2, 1000)]]]);
  assert.deepEqual(hits.map(h => h[1]), [0, 2]);
  assert.ok(hits.every(h => h[2] === 'PERFECT'));
});

test('one finger on the shared boundary hits both simultaneous adjacent notes', () => {
  const hits = run([note(1000, 0), note(1000, 1)], [[1010, [began(1, 0.5, 1000)]]]);
  assert.equal(hits.length, 2);
  assert.ok(hits.every(h => h[2] === 'PERFECT'));
});

test('one finger away from the shared edge only hits its own note', () => {
  const hits = run([note(1000, 0), note(1000, 1)], [[1010, [began(1, 0, 1000)]]]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0][1], 0);
});

test('one finger on a shared edge does not double-hit notes more than 14ms apart', () => {
  const hits = run([note(1000, 0), note(1015, 1)], [[1010, [began(1, 0.5, 1000)]]]);
  assert.equal(hits.length, 1);
});

test('a touch timestamped inside the window is still judged when its rAF arrives after inputMax', () => {
  const hits = run([note(1000, 0)], [[1600, [began(1, 0, 1000)]]]);
  assert.deepEqual(hits, [[1000, 0, 'PERFECT', 0]]);
});

test('a genuinely late touch still misses', () => {
  const hits = run([note(1000, 0)], [[1600, [began(1, 0, 1200)]]]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0][2], 'MISS');
});
