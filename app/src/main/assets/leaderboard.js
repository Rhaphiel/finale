/* leaderboard.js — YOUNITHM online leaderboard client (Arcaea-style 我的排名 / 全部排名).
 *
 * - Fully optional: with no apiBase configured (leaderboard_config.js) nothing is sent and the panel stays hidden.
 * - A device keeps one immutable player id (UUID). Only the best unsent result is queued; it is retried when
 *   the app starts, when the Ready screen opens and after every run, so an offline clear is not lost.
 * - AUTO LIVE results are never submitted (the caller does not pass them).
 * - Requests are signed with HMAC-SHA256 (pure JS: WebCrypto is missing on some custom-scheme WebViews).
 */
(() => {
  'use strict';
  const CFG = window.FINALE_LEADERBOARD || {};
  const API = String(CFG.apiBase || '').replace(/\/+$/, '');
  const configured = /^https:\/\//i.test(API);
  const SONG = CFG.song || 'younithm';
  const DIFF = CFG.diff || 'aethereal';
  const PID_KEY = 'rank-finale:player-id:v1';
  const PENDING_KEY = 'rank-finale:lb-pending:v1';
  const TIMEOUT_MS = 6000;

  // ---------------------------------------------------------------- SHA-256 / HMAC (small, synchronous)
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  function sha256(bytes) {
    const l = bytes.length;
    const n = ((l + 9 + 63) >> 6) << 6;
    const m = new Uint8Array(n);
    m.set(bytes);
    m[l] = 0x80;
    const bits = l * 8;
    m[n - 4] = (bits >>> 24) & 255;
    m[n - 3] = (bits >>> 16) & 255;
    m[n - 2] = (bits >>> 8) & 255;
    m[n - 1] = bits & 255;
    m[n - 5] = Math.floor(bits / 4294967296) & 255;
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const rot = (x, r) => (x >>> r) | (x << (32 - r));
    for (let o = 0; o < n; o += 64) {
      for (let i = 0; i < 16; i += 1) w[i] = (m[o + i * 4] << 24) | (m[o + i * 4 + 1] << 16) | (m[o + i * 4 + 2] << 8) | m[o + i * 4 + 3];
      for (let i = 16; i < 64; i += 1) {
        const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i += 1) {
        const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    const out = new Uint8Array(32);
    for (let i = 0; i < 8; i += 1) {
      out[i * 4] = H[i] >>> 24;
      out[i * 4 + 1] = (H[i] >>> 16) & 255;
      out[i * 4 + 2] = (H[i] >>> 8) & 255;
      out[i * 4 + 3] = H[i] & 255;
    }
    return out;
  }
  const utf8 = (s) => new TextEncoder().encode(s);
  function hmacHex(key, msg) {
    let k = utf8(key);
    if (k.length > 64) k = sha256(k);
    const ipad = new Uint8Array(64 + msg.length);
    const opad = new Uint8Array(64 + 32);
    for (let i = 0; i < 64; i += 1) {
      const kb = k[i] || 0;
      ipad[i] = kb ^ 0x36;
      opad[i] = kb ^ 0x5c;
    }
    ipad.set(msg, 64);
    opad.set(sha256(ipad), 64);
    return Array.from(sha256(opad), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------------------------------------------------------------- identity & queue
  function randomHex(nBytes) {
    const a = new Uint8Array(nBytes);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (let i = 0; i < nBytes; i += 1) a[i] = Math.floor(Math.random() * 256);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function playerId() {
    let id = '';
    try { id = localStorage.getItem(PID_KEY) || ''; } catch {}
    if (!/^[0-9a-f-]{36}$/.test(id)) {
      const h = randomHex(16).split('');
      h[12] = '4';
      h[16] = ((parseInt(h[16], 16) & 3) | 8).toString(16);
      const s = h.join('');
      id = `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
      try { localStorage.setItem(PID_KEY, id); } catch {}
    }
    return id;
  }
  function loadPending() {
    try { return JSON.parse(localStorage.getItem(PENDING_KEY)) || null; } catch { return null; }
  }
  function savePending(p) {
    try {
      if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p));
      else localStorage.removeItem(PENDING_KEY);
    } catch {}
  }

  function request(path, opts = {}) {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? window.setTimeout(() => ctl.abort(), TIMEOUT_MS) : 0;
    return fetch(API + path, { ...opts, signal: ctl ? ctl.signal : undefined, cache: 'no-store', mode: 'cors', credentials: 'omit' })
      .then((r) => r.json().then((j) => ({ status: r.status, body: j })))
      .finally(() => window.clearTimeout(timer));
  }

  let flushing = null;
  function flush() {
    if (!configured) return Promise.resolve(null);
    if (flushing) return flushing;
    const p = loadPending();
    if (!p) return Promise.resolve(null);
    const body = {
      ...p,
      player_id: playerId(),
      ts: Date.now(),
      nonce: randomHex(12),
    };
    const canon = ['song', 'diff', 'player_id', 'nickname', 'score', 'perfect', 'great', 'good', 'bad', 'miss',
      'max_combo', 'total', 'status', 'ts', 'nonce'].map((k) => String(body[k] ?? '')).join('|');
    body.sig = hmacHex(String(CFG.appKey || ''), utf8(canon));
    // text/plain keeps it a "simple" CORS request (no preflight round trip on slow mobile networks)
    flushing = request('/api/v1/scores', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(body) })
      .then((res) => {
        // Accepted, or refused for good because of the data itself: drop it. Anything else (network, rate
        // limit, clock, a server or key misconfiguration) keeps it for the next try.
        const PERMANENT = ['bad_chart', 'bad_player', 'bad_numbers', 'bad_score', 'bad_counts', 'chart_mismatch', 'score_mismatch', 'bad_combo'];
        if (res.status === 200 || (res.status === 400 && res.body && PERMANENT.includes(res.body.error))) {
          const cur = loadPending();
          if (cur && cur.score === p.score && cur.at === p.at) savePending(null);
        }
        return res.body;
      })
      .catch(() => null)
      .finally(() => { flushing = null; });
    return flushing;
  }

  /** run: { nickname, score, counts:{PERFECT,GREAT,GOOD,BAD,MISS}, maxCombo, total, finishStatus } */
  function submit(run) {
    if (!configured || !run) return Promise.resolve(null);
    const cur = loadPending();
    const next = {
      song: SONG,
      diff: DIFF,
      nickname: String(run.nickname || '').slice(0, 20),
      score: Math.max(0, Math.min(1000000, Math.round(run.score))),
      perfect: run.counts.PERFECT | 0,
      great: run.counts.GREAT | 0,
      good: run.counts.GOOD | 0,
      bad: (run.counts.BAD || 0) | 0,
      miss: run.counts.MISS | 0,
      max_combo: run.maxCombo | 0,
      total: run.total | 0,
      status: run.finishStatus || 'clear',
      client: 'v44',
      at: Date.now(),
    };
    // Only the best unsent run matters: the server keeps one best score per player anyway.
    if (!cur || next.score > cur.score || cur.nickname !== next.nickname) savePending(cur && cur.score > next.score ? { ...cur, nickname: next.nickname } : next);
    return flush();
  }

  function fetchTop(offset = 0, limit = 50) {
    if (!configured) return Promise.resolve(null);
    return request(`/api/v1/leaderboard?song=${SONG}&diff=${DIFF}&offset=${offset}&limit=${limit}`).then((r) => (r.status === 200 ? r.body : null)).catch(() => null);
  }
  function fetchMe(around = 2) {
    if (!configured) return Promise.resolve(null);
    return request(`/api/v1/leaderboard/me?song=${SONG}&diff=${DIFF}&player_id=${playerId()}&around=${around}`).then((r) => (r.status === 200 ? r.body : null)).catch(() => null);
  }

  window.FinaleLeaderboard = { configured, submit, flush, fetchTop, fetchMe, playerId, song: SONG, diff: DIFF, _hmacHex: hmacHex };
  if (configured) window.setTimeout(() => { void flush(); }, 2500);
})();
