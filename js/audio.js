/*
 * audio.js — Web Audio 程序合成播放层（仅浏览器）
 * 声音规格由 AB_CORE.cueSpec 纯函数生成；本文件只负责把规格调度到 AudioContext。
 * 另暴露 stats()：用 OfflineAudioContext 渲染并算 RMS / 过零率 / 频谱质心，
 * 供 tests/e2e_refresh_verify.py 自动确认两套声音都有声且 A 比 B 更亮。
 */
(function (root) {
  'use strict';

  const C = root.AB_CORE;

  // 把一条 cueSpec 调度到给定 context（实时或离线）的 destination。
  // 返回该规格在时间轴上的总时长（秒，含尾音）。
  function scheduleSpec(ctx, destination, spec, startAt, nodes) {
    const prof = spec.timbre;
    let endAt = startAt;

    spec.notes.forEach(function (note) {
      const t0 = startAt + note.start;
      const noteEnd = t0 + note.dur + (prof.tail || 0.5);
      if (noteEnd > endAt) endAt = noteEnd;

      // 包络：快速起音 + 指数衰减到近零，避免爆音。
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(Math.max(0.001, prof.peak), t0 + prof.attack);
      env.gain.exponentialRampToValueAtTime(0.0001, noteEnd);

      let voiceOut = env;
      if (prof.filter) {
        const filter = ctx.createBiquadFilter();
        filter.type = prof.filter.type || 'lowpass';
        filter.frequency.setValueAtTime(prof.filter.freq || 2000, t0);
        filter.Q.value = prof.filter.q || 0.6;
        env.connect(filter);
        voiceOut = filter;
      }
      voiceOut.connect(destination);

      const partialDefs = prof.partials || [{ ratio: 1, type: prof.oscType || 'sine', gain: 1 }];
      let baseOsc = null;
      partialDefs.forEach(function (p, pIndex) {
        const osc = ctx.createOscillator();
        osc.type = p.type || 'sine';
        osc.frequency.setValueAtTime(note.freq * p.ratio, t0);
        const pg = ctx.createGain();
        pg.gain.value = p.gain;
        osc.connect(pg);
        pg.connect(env);
        osc.start(t0);
        osc.stop(noteEnd + 0.05);
        nodes.push(osc);
        if (pIndex === 0 && Math.abs(p.ratio - 1) < 0.001) baseOsc = osc;
      });

      // B 版额外的微失谐暖声层。
      if (prof.detune) {
        const osc = ctx.createOscillator();
        osc.type = prof.detune.type || 'sine';
        osc.frequency.setValueAtTime(note.freq * prof.detune.ratio, t0);
        const pg = ctx.createGain();
        pg.gain.value = prof.detune.gain;
        osc.connect(pg);
        pg.connect(env);
        osc.start(t0);
        osc.stop(noteEnd + 0.05);
        nodes.push(osc);
      }

      // B 版轻微颤音（作用于基频振荡器）。
      if (prof.vibrato && baseOsc) {
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = prof.vibrato.rate;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = prof.vibrato.depthHz;
        lfo.connect(lfoGain);
        lfoGain.connect(baseOsc.frequency);
        lfo.start(t0 + (prof.vibrato.delay || 0));
        lfo.stop(noteEnd + 0.05);
        nodes.push(lfo);
      }
    });

    return endAt - startAt;
  }

  // 频谱质心（Hz）：取音频中段 2048 样本加 Hann 窗，对前 120 个频点做 DFT。
  // 只用于自动核验「A 比 B 亮」的定性对比，不参与发声。
  function spectralCentroid(samples, sampleRate) {
    const windowLen = Math.min(2048, samples.length);
    const start = Math.max(0, Math.floor((samples.length - windowLen) / 2));
    const windowed = new Float64Array(windowLen);
    for (let i = 0; i < windowLen; i += 1) {
      windowed[i] = samples[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (windowLen - 1)));
    }
    let num = 0;
    let den = 0;
    const bins = 120;
    for (let k = 1; k <= bins; k += 1) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < windowLen; i += 1) {
        const angle = (-2 * Math.PI * k * i) / windowLen;
        re += windowed[i] * Math.cos(angle);
        im += windowed[i] * Math.sin(angle);
      }
      const mag = Math.sqrt(re * re + im * im);
      const freq = (k * sampleRate) / windowLen;
      num += freq * mag;
      den += mag;
    }
    return den > 0 ? num / den : 0;
  }

  function analyzeBuffer(data, sampleRate) {
    let sumSq = 0;
    let peak = 0;
    let crossings = 0;
    for (let i = 0; i < data.length; i += 1) {
      const v = data[i];
      sumSq += v * v;
      const av = Math.abs(v);
      if (av > peak) peak = av;
      if (i > 0 && (data[i - 1] < 0 !== v < 0)) crossings += 1;
    }
    return {
      rms: Math.sqrt(sumSq / Math.max(1, data.length)),
      peak: peak,
      zcr: crossings / Math.max(1, data.length),
      centroid: spectralCentroid(data, sampleRate)
    };
  }

  const Engine = {
    ctx: null,
    master: null,
    nodes: [],
    playingClip: null,

    ensureContext: function () {
      if (!this.ctx) {
        const AC = root.AudioContext || root.webkitAudioContext;
        if (!AC) throw new Error('当前浏览器不支持 Web Audio');
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.9;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(function () { /* 手势后通常自动恢复 */ });
      }
      return this.ctx;
    },

    stopAll: function () {
      this.nodes.forEach(function (n) {
        try {
          if (n && typeof n.stop === 'function') n.stop();
        } catch (e) { /* 已停止的节点忽略 */ }
      });
      this.nodes = [];
      this.playingClip = null;
    },

    playSpec: function (spec) {
      this.stopAll();
      const ctx = this.ensureContext();
      const self = this;
      return Promise.resolve(ctx.state === 'suspended' ? ctx.resume() : null).then(function () {
        const t0 = ctx.currentTime + 0.04;
        const duration = scheduleSpec(ctx, self.master, spec, t0, self.nodes);
        return { durationMs: Math.round(duration * 1000) };
      });
    },

    /**
     * 播放某轮的某个片段。
     * clip='A'/'B' 播参考音；clip='X' 按计划冻结的 xSide 解析（UI 层拿不到也不需要真相）。
     */
    playClip: function (sheet, roundIndex, clip) {
      const planRow = sheet.plan[roundIndex];
      if (!planRow) return Promise.reject(new Error('轮次不存在'));
      const side = clip === 'X' ? planRow.xSide : clip;
      const spec = C.cueSpec(side, planRow.motifSeed);
      this.playingClip = clip + ':' + roundIndex;
      return this.playSpec(spec);
    },

    /** 离线渲染指定规格并返回声学特征（自动核验用，不发声）。 */
    stats: function (side, motifSeed) {
      const spec = C.cueSpec(side, motifSeed);
      const sampleRate = 44100;
      const duration = C.specDurationSec(spec);
      const OAC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
      if (!OAC) return Promise.reject(new Error('不支持 OfflineAudioContext'));
      const offline = new OAC(1, Math.ceil(sampleRate * duration), sampleRate);
      const bus = offline.createGain();
      bus.gain.value = 0.9;
      bus.connect(offline.destination);
      const nodes = [];
      scheduleSpec(offline, bus, spec, 0.05, nodes);
      return offline.startRendering().then(function (buffer) {
        return analyzeBuffer(buffer.getChannelData(0), sampleRate);
      });
    }
  };

  root.AB_AUDIO = Engine;
})(typeof window !== 'undefined' ? window : this);
