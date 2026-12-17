/* Web Audio host for the OpenSekai clock. Only the owner of the current
 * generation can install a source, start the clock or report a failure. */
(() => {
  'use strict';
  const OSE = window.OpenSekaiEngine;

  function audioError(stage, cause) {
    return Object.assign(new Error('Live audio failed at ' + stage), { stage, cause });
  }

  // A local HTML page can load classic sibling scripts, but Chromium rejects
  // fetch(file:...). Keep using the same decoder and transport in both cases.
  let desktopPack;
  function desktopAudioFiles() {
    if (desktopPack) return desktopPack;
    desktopPack = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'desktop-audio.js';
      script.onload = script.onerror = () => {
        script.remove();
        if (script.audioFiles) resolve(script.audioFiles);
        else reject(audioError('desktop'));
      };
      document.head.append(script);
    }).catch(error => {
      desktopPack = null;
      throw error;
    });
    return desktopPack;
  }

  async function readAudioBytes(url) {
    if (window.location?.protocol === 'file:' && !url.startsWith('blob:')) {
      const files = await desktopAudioFiles();
      const encoded = files[url];
      if (typeof encoded !== 'string') throw audioError('desktop');
      // decodeAudioData takes ownership of its input, so return fresh bytes.
      if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded).buffer;
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes.buffer;
    }
    const response = await fetch(url);
    if (!response.ok) throw new Error('Audio HTTP ' + response.status);
    return response.arrayBuffer();
  }

  async function bounded(promise, ms) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Audio preparation timed out')), ms);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function decodeSong(ctx, url) {
    let bytes;
    try {
      bytes = await bounded(readAudioBytes(url), 30000);
    } catch (error) {
      throw error?.stage ? error : audioError('read', error);
    }
    try {
      return await bounded(ctx.decodeAudioData(bytes), 30000);
    } catch (error) {
      throw audioError('decode', error);
    }
  }

  class LiveTransport {
    constructor(getContext, getBuffer) {
      this.getContext = getContext;
      this.getBuffer = getBuffer;
      this.clock = new OSE.LiveClock();
      this.generation = 0;
      this.ready = false;
      this.output = null;
    }

    stop() {
      ++this.generation;
      this.ready = false;
      if (!this.output) return;
      const { source, gain } = this.output;
      this.output = null;
      if (source) {
        try { source.stop(); } catch {}
        source.disconnect();
        gain.disconnect();
      }
    }

    async start(url, leadMs, elapsedMs = 0) {
      this.stop();
      const owner = this.generation;
      if (url) {
        try {
          const ctx = this.getContext();
          if (!ctx) throw audioError('context');
          const [, buffer] = await Promise.all([
            ctx.state === 'running' ? null : bounded(ctx.resume(), 4000)
              .catch(error => { throw audioError('context', error); }),
            this.getBuffer(url, ctx),
          ]);
          if (owner !== this.generation) return false;
          if (!buffer) throw audioError('decode');
          if (ctx !== this.getContext() || ctx.state !== 'running') throw audioError('context');
          // The same origin covers pre-roll, a normal start, and a seek on resume.
          const zero = ctx.currentTime - elapsedMs / 1000;
          const offset = Math.max(0, (elapsedMs - leadMs) / 1000);
          this.output = { ctx, zero };
          if (offset < buffer.duration) {
            const source = ctx.createBufferSource();
            const gain = ctx.createGain();
            Object.assign(this.output, { source, gain });
            source.buffer = buffer;
            gain.gain.value = 0.82;
            source.connect(gain);
            gain.connect(ctx.destination);
            source.start(zero + Math.max(elapsedMs, leadMs) / 1000, offset);
          }
        } catch (error) {
          if (owner !== this.generation) return false;
          this.stop();
          throw error;
        }
      }
      this.clock.reset(performance.now(), elapsedMs);
      this.ready = true;
      return true;
    }

    sample(now) {
      const out = this.output;
      if (!this.ready || (out && out.ctx.state !== 'running')) return null;
      return this.clock.step(now, out ? (out.ctx.currentTime - out.zero) * 1000 : null);
    }
  }

  // Cache only the selected track. A superseded fetch must never evict a
  // newer request or restore a buffer from an old AudioContext.
  class SongCache {
    clear() { this.entry = null; }

    load(ctx, url) {
      if (!url || !ctx) return Promise.resolve(null);
      if (this.entry?.url === url && this.entry.ctx === ctx) return this.entry.promise;
      const entry = { ctx, url };
      this.entry = entry;
      entry.promise = decodeSong(ctx, url).catch(error => {
        if (this.entry === entry) this.clear();
        throw error;
      });
      return entry.promise;
    }
  }

  Object.assign(OSE, { LiveTransport, SongCache, readAudioBytes });
})();
