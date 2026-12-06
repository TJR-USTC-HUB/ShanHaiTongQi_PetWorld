(() => {
  'use strict';
  const FADE = 150, TIMEOUT = 12000, SEGMENTS = 70, CACHE_LIMIT = 12;

  function mediaUrl(value) {
    if (typeof value !== 'string' || /[\\\s\u0000-\u001f\u007f]/.test(value)) return null;
    const path = value.split(/[?#]/, 1)[0];
    try {
      if (!/^\/(?:mobile-v2\/assets|api\/pets)\/.+/.test(path)) return null;
      if (path.split('/').some(part => {
        const decoded = decodeURIComponent(part);
        return decoded === '.' || decoded === '..' || /[/\\%\u0000-\u001f\u007f]/.test(decoded);
      })) return null;
      return new URL(value, window.location.origin).href;
    } catch { return null; }
  }

  function report(target, name) {
    target.dispatchEvent(new CustomEvent(name, { bubbles: true }));
  }

  function release(media) {
    if (!media) return;
    media.onload = media.onloadeddata = media.onerror = null;
    if (media.tagName === 'VIDEO' || media.tagName === 'AUDIO') media.pause();
    media.removeAttribute('src');
    media.removeAttribute('poster');
    if (media.tagName !== 'IMG') media.load();
    media.remove();
  }

  class PocketStage {
    constructor(container) {
      this.container = container;
      this.sequence = 0;
      this.layers = Array.from({ length: 2 }, () => {
        const layer = document.createElement('div');
        layer.className = 'pocket-stage-layer';
        layer.style.opacity = '0';
        layer.style.transition = `opacity ${FADE}ms`;
        container.append(layer);
        return layer;
      });
      this.active = this.pending = this.retiring = null;
    }

    show({ url, kind, poster, label, emotion }) {
      if (!this.container) return;
      const src = mediaUrl(url), posterSrc = poster ? mediaUrl(poster) : null;
      if (src && src === this.pending?.src) {
        this.pending.describe(label, emotion);
        return;
      }
      const sequence = ++this.sequence;
      this.pending?.dispose();
      if (!src || (poster && !posterSrc) || (kind !== 'image' && kind !== 'video')) {
        report(this.container, 'pocket-stage-error');
        return;
      }
      if (src === this.active?.src) {
        this.active.describe(label, emotion);
        return;
      }
      this.retiring?.dispose();
      const layer = this.layers.find(item => item !== this.active?.layer);
      const video = kind === 'video';
      const media = document.createElement(video ? 'video' : 'img');
      let timeout, frame, retirement;
      const describe = (text, mood) => {
        const name = typeof text === 'string' ? text : '';
        if (video) media.setAttribute('aria-label', name);
        else media.alt = name;
        if (typeof mood === 'string') layer.dataset.emotion = mood;
        else delete layer.dataset.emotion;
      };
      const entry = { src, layer, describe, dispose: () => {
        clearTimeout(timeout);
        clearTimeout(retirement);
        cancelAnimationFrame(frame);
        layer.style.opacity = '0';
        release(media);
        if (this.pending === entry) this.pending = null;
        if (this.active === entry) this.active = null;
        if (this.retiring === entry) this.retiring = null;
      } };
      const fail = () => {
        if (this.pending !== entry && this.active !== entry) return;
        if (this.active === entry && this.retiring) {
          this.active = this.retiring;
          this.retiring = null;
          this.active.restore();
        }
        entry.dispose();
        report(this.container, 'pocket-stage-error');
      };
      entry.restore = () => {
        clearTimeout(retirement);
        layer.style.opacity = '1';
      };
      entry.fadeOut = () => {
        layer.style.opacity = '0';
        retirement = setTimeout(entry.dispose, FADE);
      };
      const ready = () => {
        if (sequence !== this.sequence || this.pending !== entry) return;
        frame = requestAnimationFrame(() => {
          if (sequence !== this.sequence || this.pending !== entry) return;
          clearTimeout(timeout);
          this.retiring = this.active;
          this.active = entry;
          this.pending = null;
          layer.style.opacity = '1';
          this.retiring?.fadeOut();
        });
      };
      this.pending = entry;
      describe(label, emotion);
      media.onerror = fail;
      if (video) {
        media.playsInline = media.muted = media.loop = true;
        media.setAttribute('playsinline', '');
        if (posterSrc) media.poster = posterSrc;
        media.onloadeddata = () => {
          media.onloadeddata = null;
          Promise.resolve(media.play()).then(ready, fail);
        };
      } else if (!media.decode) media.onload = ready;
      layer.append(media);
      timeout = setTimeout(fail, TIMEOUT);
      media.src = src;
      if (!video && media.decode) media.decode().then(ready, fail);
    }

    destroy() {
      ++this.sequence;
      this.pending?.dispose();
      this.active?.dispose();
      this.retiring?.dispose();
      this.layers.forEach(layer => layer.remove());
      this.container = null;
    }
  }

  class PocketAudio {
    constructor() {
      this.audio = document.createElement('audio');
      this.audio.preload = 'none';
      this.cache = new Map();
      this.requests = new Set();
      this.draws = new WeakMap();
      this.sequence = 0;
    }

    unlock() {
      if (!this.audio) return Promise.resolve(false);
      try {
        const Context = window.AudioContext || window.webkitAudioContext;
        if (!Context) return Promise.resolve(false);
        this.context ||= new Context();
        return Promise.resolve(this.context.resume()).then(() => true, () => false);
      } catch { return Promise.resolve(false); }
    }

    async play(url, { loop = false, rate = 1 } = {}) {
      const audio = this.audio;
      if (!audio) return false;
      this.pause();
      const sequence = this.sequence, src = mediaUrl(url);
      const fail = () => {
        if (sequence === this.sequence) {
          this.stop();
          report(window, 'pocket-audio-error');
        }
        return false;
      };
      if (!src) return fail();
      audio.onerror = fail;
      audio.loop = Boolean(loop);
      audio.playbackRate = Number.isFinite(rate) ? Math.max(0.96, Math.min(1.04, rate)) : 1;
      if (audio.src !== src) audio.src = src;
      // 在手势调用栈内直接启动媒体元素。
      try { await audio.play(); return sequence === this.sequence; }
      catch { return fail(); }
    }

    pause() {
      ++this.sequence;
      if (this.audio) {
        this.audio.onerror = null;
        this.audio.pause();
      }
    }

    stop() {
      this.pause();
      if (this.audio) release(this.audio);
    }

    async drawWaveform(canvas, url) {
      if (!this.audio) return false;
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      const draw = {};
      this.draws.set(canvas, draw);
      const { width, height } = canvas, middle = height / 2;
      ctx.clearRect(0, 0, width, height);
      ctx.strokeStyle = '#f97316';
      ctx.beginPath(); ctx.moveTo(0, middle); ctx.lineTo(width, middle); ctx.stroke();
      const src = mediaUrl(url), Context = window.AudioContext || window.webkitAudioContext;
      if (!src || !Context) return false;
      const controller = new AbortController();
      let timer;
      try {
        let buffer = this.cache.get(src);
        if (!buffer) {
          this.context ||= new Context();
          this.requests.add(controller);
          const decode = async () => {
            const response = await fetch(src, { credentials: 'same-origin', redirect: 'error', signal: controller.signal });
            if (!response.ok) throw new Error();
            const bytes = await response.arrayBuffer();
            return new Promise((resolve, reject) => this.context.decodeAudioData(bytes, resolve, reject));
          };
          const deadline = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error()); }, TIMEOUT); });
          buffer = await Promise.race([decode(), deadline]);
        }
        if (!this.audio || this.draws.get(canvas) !== draw) return false;
        this.cache.delete(src);
        this.cache.set(src, buffer);
        if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value);
        const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
        const step = width / SEGMENTS;
        ctx.fillStyle = '#f97316';
        // 对各声道分段求均方根，保留静音段。
        for (let i = 0; i < SEGMENTS; i++) {
          const start = Math.floor(i * buffer.length / SEGMENTS), end = Math.floor((i + 1) * buffer.length / SEGMENTS);
          let sum = 0;
          for (const samples of channels) for (let j = start; j < end; j++) sum += samples[j] ** 2;
          const bar = height * Math.min(1, Math.sqrt(sum / Math.max(1, (end - start) * channels.length)));
          if (bar) ctx.fillRect(i * step, middle - bar / 2, step * 0.65, bar);
        }
        return true;
      } catch { return false; }
      finally { clearTimeout(timer); this.requests.delete(controller); }
    }

    destroy() {
      this.stop();
      this.audio = null;
      this.requests.forEach(request => request.abort());
      this.requests.clear(); this.cache.clear();
      this.context?.close().catch(() => {});
      this.context = null;
    }
  }

  window.PocketStage = PocketStage;
  window.PocketAudio = PocketAudio;
})();