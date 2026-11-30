/*
 * audio.js —— 本地音频：解码、播放走带、波形峰值、WAV 编码、离线合成演示节奏音
 * 不访问任何网络服务；所有合成均通过 Web Audio 的 OfflineAudioContext 在本地完成。
 */
(function () {
  const LS = (globalThis.LS = globalThis.LS || {});

  function decodePromise(ctx, arrayBuffer) {
    // Safari 旧版用回调风格
    return new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(arrayBuffer, resolve, reject);
      if (p && p.then) p.then(resolve, reject);
    });
  }

  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.buffer = null;       // 当前激活 AudioBuffer
      this.source = null;
      this.gain = null;
      this._anchorCtxTime = 0;  // 播放锚点：AudioContext 时间
      this._anchorPos = 0;      // 播放锚点：音频时间
      this.rate = 1;
      this.playing = false;
      this.onEnded = null;
    }

    ensureCtx() {
      if (!this.ctx) {
        const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
        this.ctx = new AC();
      }
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return this.ctx;
    }

    async loadFile(file) {
      const ctx = this.ensureCtx();
      const ab = await file.arrayBuffer();
      const buffer = await decodePromise(ctx, ab);
      this.setBuffer(buffer, { name: file.name, kind: "file" });
      return this.describe();
    }

    setBuffer(buffer, meta = {}) {
      this.stopRaw();
      this.buffer = buffer;
      this._anchorPos = 0;
      this._anchorCtxTime = this.ctx ? this.ctx.currentTime : 0;
      this.peaks = computePeaks(buffer, 2400);
      this.meta = { name: meta.name || "未命名音频", kind: meta.kind || "buffer", duration: buffer.duration };
    }

    describe() {
      if (!this.buffer) return null;
      return {
        name: this.meta.name,
        kind: this.meta.kind,
        duration: this.buffer.duration,
        sampleRate: this.buffer.sampleRate,
        channels: this.buffer.numberOfChannels,
      };
    }

    stopRaw() {
      if (this.source) {
        try { this.source.onended = null; this.source.stop(); } catch (e) {}
        try { this.source.disconnect(); } catch (e) {}
        this.source = null;
      }
      this.playing = false;
    }

    /* 走带：播放位置只由 (currentTime - anchorCtx) * rate + anchorPos 决定，
       seek 只改锚点，不积累任何“拖动前的历史”。 */
    get position() {
      if (!this.buffer) return 0;
      if (!this.playing) return Math.min(this._anchorPos, this.buffer.duration);
      const t = this._anchorPos + (this.ctx.currentTime - this._anchorCtxTime) * this.rate;
      return Math.max(0, Math.min(t, this.buffer.duration));
    }

    setRate(rate) {
      this.rate = rate;
      if (!this.buffer || !this.ctx) return;
      const pos = this.position;
      const wasPlaying = this.playing;
      this.stopRaw();
      this._anchorPos = pos;
      this._anchorCtxTime = this.ctx.currentTime;
      if (wasPlaying) this._startSource(pos);
    }

    seek(pos) {
      if (!this.buffer) return;
      pos = Math.max(0, Math.min(pos, this.buffer.duration));
      const wasPlaying = this.playing;
      this.stopRaw();
      this._anchorPos = pos;
      this._anchorCtxTime = this.ctx ? this.ctx.currentTime : 0;
      if (wasPlaying) this._startSource(pos);
    }

    play() {
      if (!this.buffer || this.playing) return;
      this.ensureCtx();
      let pos = this._anchorPos;
      if (pos >= this.buffer.duration - 1e-4) pos = 0;
      this._startSource(pos);
    }

    pause() {
      if (!this.playing) return;
      const pos = this.position;
      this.stopRaw();
      this._anchorPos = pos;
      this._anchorCtxTime = this.ctx.currentTime;
    }

    toggle() { this.playing ? this.pause() : this.play(); }

    stop() {
      this.stopRaw();
      this._anchorPos = 0;
      this._anchorCtxTime = this.ctx ? this.ctx.currentTime : 0;
    }

    _startSource(offset) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffer;
      src.playbackRate.value = this.rate;
      this.gain = this.ctx.createGain();
      src.connect(this.gain).connect(this.ctx.destination);
      src.onended = () => {
        if (this.source !== src) return; // 已被 seek/stop 替换
        this.stopRaw();
        this._anchorPos = this.buffer.duration;
        this._anchorCtxTime = this.ctx.currentTime;
        if (this.onEnded) this.onEnded();
      };
      src.start(0, Math.max(0, offset));
      this.source = src;
      this._anchorPos = offset;
      this._anchorCtxTime = this.ctx.currentTime;
      this.playing = true;
    }
  }

  /* 波形峰值：每个桶记录 min/max，画成中心对称的波形条 */
  function computePeaks(buffer, buckets = 2000) {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
    const n = ch0.length;
    const size = Math.max(1, Math.floor(n / buckets));
    const peaks = [];
    for (let i = 0; i < n; i += size) {
      let min = 1, max = -1;
      const end = Math.min(n, i + size);
      if (ch1) {
        for (let j = i; j < end; j++) {
          const v = (ch0[j] + ch1[j]) * 0.5;
          if (v < min) min = v;
          if (v > max) max = v;
        }
      } else {
        for (let j = i; j < end; j++) {
          const v = ch0[j];
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
      peaks.push([min, max]);
    }
    return peaks;
  }

  /* ---------------- WAV 编码（16-bit PCM） ---------------- */
  function encodeWav(buffer) {
    const nCh = buffer.numberOfChannels;
    const rate = buffer.sampleRate;
    const len = buffer.length;
    const dataSize = len * nCh * 2;
    const ab = new ArrayBuffer(44 + dataSize);
    const dv = new DataView(ab);
    let p = 0;
    const writeStr = (s) => { for (let i = 0; i < s.length; i++) dv.setUint8(p++, s.charCodeAt(i)); };
    const writeU32 = (v) => { dv.setUint32(p, v, true); p += 4; };
    const writeU16 = (v) => { dv.setUint16(p, v, true); p += 2; };

    writeStr("RIFF"); writeU32(36 + dataSize); writeStr("WAVE");
    writeStr("fmt "); writeU32(16); writeU16(1); writeU16(nCh);
    writeU32(rate); writeU32(rate * nCh * 2); writeU16(nCh * 2); writeU16(16);
    writeStr("data"); writeU32(dataSize);

    const chans = [];
    for (let c = 0; c < nCh; c++) chans.push(buffer.getChannelData(c));
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < nCh; c++) {
        const s = Math.max(-1, Math.min(1, chans[c][i]));
        dv.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        p += 2;
      }
    }
    return new Blob([ab], { type: "audio/wav" });
  }

  /* ---------------- 演示节奏音（离线合成） ----------------
   * 4/4 拍、110 BPM、4 小节：
   *   底鼓(四拍) → D 大开；踩镲(反拍) → E 咧嘴；贝斯 → F 拢圆
   * 全部在 OfflineAudioContext 里渲染，不走网络、不需要录音。
   */
  async function renderDemo() {
    const bpm = 110;
    const beat = 60 / bpm;
    const bars = 4;
    const beatsPerBar = 4;
    const totalBeats = bars * beatsPerBar;
    const tail = 0.4;
    const duration = totalBeats * beat + tail;
    const rate = 44100;
    const offline = new OfflineAudioContext(2, Math.ceil(duration * rate), rate);
    const master = offline.createGain();
    master.gain.value = 0.9;
    master.connect(offline.destination);

    const kick = (t) => {
      const o = offline.createOscillator();
      const g = offline.createGain();
      o.frequency.setValueAtTime(150, t);
      o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      g.gain.setValueAtTime(0.95, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      o.connect(g).connect(master);
      o.start(t); o.stop(t + 0.25);
    };
    const hat = (t) => {
      const len = Math.floor(0.05 * rate);
      const buf = offline.createBuffer(1, len, rate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = offline.createBufferSource();
      src.buffer = buf;
      const hp = offline.createBiquadFilter();
      hp.type = "highpass"; hp.frequency.value = 6000;
      const g = offline.createGain();
      g.gain.value = 0.35;
      src.connect(hp).connect(g).connect(master);
      src.start(t);
    };
    const bass = (t, freq) => {
      const o = offline.createOscillator();
      o.type = "triangle";
      o.frequency.value = freq;
      const g = offline.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.28, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + beat * 0.42);
      const lp = offline.createBiquadFilter();
      lp.type = "lowpass"; lp.frequency.value = 900;
      o.connect(lp).connect(g).connect(master);
      o.start(t); o.stop(t + beat * 0.5);
    };

    const cues = [];
    const addCue = (start, end, viseme) =>
      cues.push({ id: LS.engine.uid(), start: Number(start.toFixed(3)), end: Number(end.toFixed(3)), viseme, transition: 0.05 });
    const bassNotes = [82.41, 82.41, 98.0, 73.42]; // E2 E2 G2 D2

    for (let b = 0; b < totalBeats; b++) {
      const t = b * beat;
      kick(t);
      addCue(t + 0.02, Math.min(t + beat * 0.34, duration), "D");
      hat(t + beat / 2);
      addCue(t + beat / 2, Math.min(t + beat * 0.78, duration), "E");
      // 每小节第一拍与第三拍给贝斯 → 圆唇
      if (b % 2 === 0) {
        bass(t, bassNotes[Math.floor(b / 2) % bassNotes.length]);
        addCue(Math.max(0, t + beat * 0.78), Math.min(t + beat * 0.98, duration), "F");
      }
    }

    const buffer = await offline.startRendering();
    const wavBlob = encodeWav(buffer);
    return {
      buffer,
      wavBlob,
      cues,
      meta: { name: "演示节奏 110BPM（本地合成）", kind: "demo", duration },
    };
  }

  LS.audio = { AudioEngine, computePeaks, encodeWav, renderDemo, decodePromise };
})();
