// Run with node --test scripts/test_opensekai.cjs (no browser dependencies).
const { test } = require('node:test');
const assert = require('node:assert/strict');
global.window = {};
require('../app/src/main/assets/opensekai_engine.js');
require('../app/src/main/assets/opensekai_audio.js');
const OSE = window.OpenSekaiEngine;

function note(at, lane = 0, options = {}) {
  return { at, lane, w: 1, headState: 'pending', type: 'tap', ...options };
}

function hold(tailFlick = '') {
  return note(1000, 0, {
    isHold: true, type: 'slide', endAt: 1500, points: [{ lane: 0, w: 1 }],
    tickIndex: 0, ticks: [1150, 1300, 1470].map(at => ({ lane: 0, w: 1, at })),
    tailFlick, flickTailJudge: tailFlick ? OSE.createFlickTailJudge(0, 1, tailFlick, 1500,
      OSE.JUDGE_TUNING.flickDistanceCssPx(96)) : null,
  });
}

function input(timeStamp, phase = 'began', centerLane = 0, touchId = 1, domDx = 0, domDy = 0) {
  return { timeStamp, phase, touchId, centerLane, domDx, domDy, dtMs: 8 };
}

function run(notes, offset = 0) {
  const clock = new OSE.LiveClock();
  const hits = [];
  const live = new OSE.LiveSession(notes, false, p => p[0], (n, part, span, g, delta) => {
    hits.push([n.at, part, g.label, delta, g.desc]);
  });
  return {
    live, hits,
    frame(ms, ...events) {
      clock.step(ms);
      live.frame(clock, offset, events);
      return hits.map(h => h[2]);
    },
  };
}

test('LiveClock keeps time across slow frames and never rewinds on stale timestamps', () => {
  const c = new OSE.LiveClock();
  c.reset(300, 500);
  assert.equal(c.step(600), 800);
  assert.equal(c.step(590), 800);
  assert.equal(c.step(610), 810);
  assert.equal(c.resolveInputMusicMs(200, 610), 560);
  assert.equal(c.resolveInputMusicMs(620, 610), 810);
  for (const hz of [60, 90, 120, 144]) {
    c.reset();
    for (let i = 1; i <= hz * 10; i++) {
      const now = i * 1000 / hz;
      const previous = c.musicMs;
      const time = c.step(now, Math.floor(now / 3) * 3);
      assert(time >= previous);
      assert(Math.abs(time - now) < 0.01);
    }
  }
});

test('nine-sample lower quartile ignores isolated stalls and corrects sustained drift', () => {
  const d = new OSE.AudioClockDrift();
  const samples = [0, 2, -4, 80, -2, -1, 1, 55, 0];
  assert.equal(samples.map(x => d.add(x)).at(-1).kind, 'none');
  assert.equal(d.decide(40, 0).rateScale, 0.99);
  assert.equal(d.decide(-80, 0).jumpMs, 80);
  assert.equal(d.decide(80, 0).waitMs, 80);
});

test('the chart offset is applied once even with 180 ms between event and paint', () => {
  const r = run([note(1000)], 50);
  assert.deepEqual(r.frame(1230, input(1050), input(1054, 'end')), ['PERFECT']);
  assert.equal(r.hits[0][3], 0);
});

test('multi-touch assignment preserves two heads, also handles a shared edge', () => {
  const pair = () => [note(1000), note(1010, 1)];
  assert.deepEqual(run(pair()).frame(1010, input(999), input(1001,'began',1,2)), ['PERFECT','PERFECT']);
  assert.deepEqual(run(pair()).frame(1010, input(1000,'began',0.5)), ['PERFECT','PERFECT']);
  assert.deepEqual(run(pair()).frame(1010, input(1000)), ['PERFECT']);
  assert.deepEqual(run([note(1000),note(1015,1)]).frame(1010,input(1000,'began',0.5)), ['PERFECT']);
});

test('one pointer ID can lift and press a second time in the same frame', () => {
  const r = run([note(1000),note(1080)]);
  assert.deepEqual(r.frame(1120, input(1001),input(1005,'end'),input(1082),input(1085,'end')),
    ['PERFECT','PERFECT']);
});

test('flick on pointerup is recognized, wrong direction is GREAT, cancel produces no swipe', () => {
  const flick = () => run([note(1000,0,{flick:'right'})]);
  const r = flick();
  assert.deepEqual(r.frame(1040,input(990),input(1000,'end',1,1,14)),['PERFECT']);
  assert.deepEqual(flick().frame(1040,input(990),input(1000,'move',0,1,-14),input(1010,'end')),['GREAT']);
  assert.deepEqual(flick().frame(1200,input(990),input(1000,'cancel',0,1,14)),['MISS']);
  assert.deepEqual(flick().frame(1010,input(990),input(1000,'move',0,1,0.1)),[]);
});

test('trace contact and mid-hold pickup do not require a new press', () => {
  const r = run([hold(),note(1310,0,{type:'trace'})]);
  r.frame(1130);
  r.frame(1160,input(1159));
  assert.deepEqual(r.frame(1600),['MISS','MISS','PERFECT','PERFECT','PERFECT']);
  assert.equal(r.hits.filter(h=>h[1]==='tail').length,0);
});

test('last-contact grace, missed ticks and a replacement finger are judged separately', () => {
  const r = run([hold()]);
  r.frame(1151,input(1000),input(1110,'end'));
  r.frame(1301);
  r.frame(1480,input(1380,'began',0,2));
  assert.deepEqual(r.frame(1800),['PERFECT','PERFECT','MISS','PERFECT']);
});

test('early tail swipe stays armed across stationary frames and does not skip ticks', () => {
  const r = run([hold('up')]);
  r.frame(1000,input(1000));
  r.frame(1400,input(1400,'move',0,1,0,-20));
  for (let t=1410; t<=1510; t+=10) r.frame(t);
  assert.deepEqual(r.frame(1800),Array(5).fill('PERFECT'));
  assert.deepEqual(r.hits.at(-1).slice(1,4),['tail','PERFECT',0]);
});

test('a cleared pointer cannot keep holding after pause', () => {
  const r = run([hold()]);
  r.frame(1010,input(1000));
  r.live.clearInput();
  assert.deepEqual(r.frame(1600),['PERFECT','MISS','MISS','MISS']);
});

test('sub-frame jumps, stops and reversals keep their full authored displacement', () => {
  const events = [[0,1],[100,10000],[110,0],[130,-1]];
  const timeline = new OSE.ScrollTimeline(events);
  assert.equal(timeline.position(100), 100);
  assert.equal(timeline.position(105), 50100);
  assert.equal(timeline.position(110), 100100);
  assert.equal(timeline.position(120), 100100);
  assert.equal(timeline.position(145), 100085);
  assert.equal(timeline.position(116) - timeline.position(99), 100001);
});

test('every bundled scroll segment uses the chart speed, even across frame boundaries', () => {
  require('../app/src/main/assets/charts/you_and_aizu.js');
  require('../app/src/main/assets/charts/younithm.js');
  const charts = [window.BUNDLED_SONG.diffs, ...window.BUNDLED_SONGS.map(s => s.difficulties)];
  for (const { sv } of charts.flatMap(group => Object.values(group))) {
    const timeline = new OSE.ScrollTimeline(sv);
    for (let i = 0; i < sv.length; i++) {
      const [at, speed] = sv[i];
      const end = sv[i + 1]?.[0] ?? at + 1;
      const distance = timeline.position(end) - timeline.position(at);
      assert.ok(Math.abs(distance - (end - at) * speed) < 1e-7,
        `Wrong displacement at ${at} ms for speed ${speed}`);
    }
  }
});

function audio(load) {
  const nodes = [];
  const ctx = {
    currentTime: 10, state: 'running',
    createBufferSource() {
      const source = {
        connect() {}, disconnect() {}, stop() { this.stopped = true; },
        start(when, offset) { Object.assign(this, { when, offset }); nodes.push(this); },
      };
      return source;
    },
    createGain: () => ({gain:{}, connect(){}, disconnect(){}}),
  };
  return { ctx, nodes, transport: new OSE.LiveTransport(() => ctx, load) };
}

test('late completion after retry or quit cannot restart the previous track', async () => {
  const pending = new Map();
  const { transport, nodes } = audio(url=>new Promise(resolve=>pending.set(url,resolve)));
  const first=transport.start('old',1000);
  const next=transport.start('new',2000);
  assert.equal(transport.ready,false);
  pending.get('new')({duration:120});
  assert.equal(await next,true);
  pending.get('old')({duration:120});
  assert.equal(await first,false);
  assert.equal(nodes.length,1);
  assert.equal(nodes[0].when,12);
  const last=transport.start('quit',0);
  assert.equal(nodes[0].stopped,true);
  transport.stop();
  pending.get('quit')({duration:120});
  assert.equal(await last,false);
  assert.equal(nodes.length,1);
});

test('resume respects pre-roll, later seeks, context interruptions and mute', async () => {
  const {transport,nodes,ctx}=audio(async()=>({duration:160}));
  await transport.start('song',1500,500);
  assert.equal(nodes[0].when,11);
  await transport.start('song',1500,4250);
  assert.equal(nodes[0].stopped,true);
  assert.equal(nodes[1].offset,2.75);
  assert.equal(transport.clock.musicMs,4250);
  ctx.state='interrupted';
  assert.equal(transport.sample(5500),null);
  await transport.start(null,1500);
  assert.equal(nodes[1].stopped,true);
  assert.equal(nodes.length,2);
  assert.equal(transport.ready,true);
});

test('failed decoding never starts silent gameplay, a retry can start', async () => {
  let buffer=null;
  const {transport,nodes}=audio(async()=>buffer);
  await assert.rejects(transport.start('music',1000));
  assert.equal(transport.ready,false);
  assert.equal(nodes.length,0);
  buffer={duration:60};
  assert.equal(await transport.start('music',1000),true);
  assert.equal(nodes.length,1);
});

test('file previews share one local pack, return fresh buffers and still load imported blobs', async t => {
  let scripts = 0;
  window.location = { protocol: 'file:' };
  global.document = {
    createElement: () => ({ remove() {} }),
    head: { append(script) {
      scripts++;
      assert.equal(script.src, 'desktop-audio.js');
      script.audioFiles = { 'charts/younithm.mp3': 'AQID', 'pjsk/audio/se_tap.mp3': 'BAU=' };
      script.onload();
    } },
  };
  t.after(() => { delete global.document; delete window.location; });
  const fetch = t.mock.method(global, 'fetch', async () => new Response(new Uint8Array([6])));
  const [song, se] = await Promise.all([
    OSE.readAudioBytes('charts/younithm.mp3'), OSE.readAudioBytes('pjsk/audio/se_tap.mp3'),
  ]);
  assert.deepEqual([...new Uint8Array(song)], [1, 2, 3]);
  assert.deepEqual([...new Uint8Array(se)], [4, 5]);
  assert.notEqual(await OSE.readAudioBytes('charts/younithm.mp3'), song);
  assert.equal(scripts, 1);
  await assert.rejects(OSE.readAudioBytes('missing.mp3'), { stage: 'desktop' });
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual([...new Uint8Array(await OSE.readAudioBytes('blob:null/imported'))], [6]);
  assert.equal(fetch.mock.callCount(), 1);
});

test('song cache identifies read and decode failures and retries on the next start', async t => {
  const cache = new OSE.SongCache();
  let attempt = 0;
  t.mock.method(global, 'fetch', async () => new Response('audio', { status: ++attempt === 1 ? 404 : 200 }));
  const ctx = { async decodeAudioData() {
    if (attempt === 2) throw new Error('bad data');
    return { duration: 178 };
  } };
  await assert.rejects(cache.load(ctx, 'song.mp3'), { stage: 'read' });
  await assert.rejects(cache.load(ctx, 'song.mp3'), { stage: 'decode' });
  const first = cache.load(ctx, 'song.mp3');
  assert.equal(first, cache.load(ctx, 'song.mp3'));
  assert.equal((await first).duration, 178);
  assert.equal(attempt, 3);
});
