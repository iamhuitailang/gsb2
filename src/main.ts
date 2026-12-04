/**
 * 界面主控：状态 → 控件回写 → 派生音频 → 波形/播放/导出/验算。
 * 控件 DOM 只构建一次，更新只回写数值，保证滑块拖动连续不丢焦点。
 */
import {
  CHANNEL_NAMES,
  cancellationPreset,
  clampState,
  defaultState,
  derive,
  type AppState,
} from './state.ts';
import {
  SOURCE_KINDS,
  SAMPLE_RATES,
  computeStats,
  type PreviewMode,
} from './dsp.ts';
import { decodeWav, encodeWav, type WavFormat } from './wav.ts';
import { Player } from './player.ts';
import { WaveformView, type HoverInfo, type WaveformLayer } from './waveform.ts';
import { runSelfCheck } from './verification.ts';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少元素 #${id}`);
  return el as T;
};

const cssVar = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const LAYER_COLOR_VARS = ['--c-source', '--c-main', '--c-r1', '--c-r2', '--c-mix'];
const LAYER_KEYS = ['source', 'main', 'r1', 'r2', 'mix'] as const;
const LAYER_NAMES = ['干声', '主声', '反射 1', '反射 2', '叠加混音'];
const PREVIEW_MODES: { id: PreviewMode; label: string }[] = [
  { id: 'off', label: '关闭' },
  { id: 'loudness', label: '保留响度（RMS 归一）' },
  { id: 'limit', label: '限制峰值（≤0.99）' },
];

let state: AppState = clampState(defaultState(48000));
let cursorSample: number | null = null;
let isPlaying = false;
const player = new Player();
const view = new WaveformView($('waveform'));

// ---------- 静态控件构建 ----------

function buildSourceRadios(): void {
  const host = $('source-kind');
  host.innerHTML = SOURCE_KINDS.map(
    (k) =>
      `<label><input type="radio" name="source" value="${k.id}" />${k.label}</label>`,
  ).join('');
  host.querySelectorAll('input').forEach((input) =>
    input.addEventListener('change', () => {
      state = clampState({ ...state, sourceKind: (input as HTMLInputElement).value as AppState['sourceKind'] });
      syncAll();
    }),
  );
}

function buildSampleRateSelect(): void {
  const sel = $<HTMLSelectElement>('sample-rate');
  sel.innerHTML = SAMPLE_RATES.map((r) => `<option value="${r}">${r} Hz</option>`).join(
    '',
  );
  sel.addEventListener('change', () => {
    const oldSr = state.sampleRate;
    const newSr = Number(sel.value) as AppState['sampleRate'];
    const k = newSr / oldSr;
    // 切换采样率时保持实际时间不变：延迟、窗口、光标按比例换算到新样点
    state = clampState({
      ...state,
      sampleRate: newSr,
      windowStart: Math.round(state.windowStart * k),
      windowLength: Math.round(state.windowLength * k),
      channels: state.channels.map((ch) => ({
        ...ch,
        delaySamples: Math.round(ch.delaySamples * k),
      })) as AppState['channels'],
    });
    if (cursorSample !== null) cursorSample = Math.round(cursorSample * k);
    buildChannelCards();
    syncAll();
  });
}

function buildPreviewRadios(): void {
  const host = $('preview-mode');
  host.innerHTML = PREVIEW_MODES.map(
    (m) =>
      `<label><input type="radio" name="preview" value="${m.id}" />${m.label}</label>`,
  ).join('');
  host.querySelectorAll('input').forEach((input) =>
    input.addEventListener('change', () => {
      state = { ...state, previewMode: (input as HTMLInputElement).value as PreviewMode };
      syncAll();
    }),
  );
}

function buildLegend(): void {
  const host = $('legend');
  host.innerHTML = LAYER_KEYS.map(
    (key, i) =>
      `<label><input type="checkbox" data-layer="${key}" ${
        state.layers[key] ? 'checked' : ''
      } /><span class="swatch" style="background:var(${LAYER_COLOR_VARS[i]})"></span>${
        LAYER_NAMES[i]
      }</label>`,
  ).join('');
  host.querySelectorAll('input').forEach((input) =>
    input.addEventListener('change', () => {
      const key = (input as HTMLInputElement).dataset.layer as keyof AppState['layers'];
      state = {
        ...state,
        layers: { ...state.layers, [key]: (input as HTMLInputElement).checked },
      };
      syncAll();
    }),
  );
}

interface ChannelRefs {
  enable: HTMLInputElement;
  card: HTMLDivElement;
  delayRange: HTMLInputElement;
  delayNum: HTMLInputElement;
  delayMs: HTMLSpanElement;
  gainRange: HTMLInputElement;
  gainNum: HTMLInputElement;
  invert: HTMLInputElement;
}
const channelRefs: ChannelRefs[] = [];

function buildChannelCards(): void {
  channelRefs.length = 0;
  const host = $('channels');
  const sr = state.sampleRate;
  host.innerHTML = '';
  state.channels.forEach((ch, idx) => {
    const colorVar = LAYER_COLOR_VARS[idx + 1];
    const card = document.createElement('div');
    card.className = 'channel-card';
    card.innerHTML = `
      <div class="channel-head">
        <span><span class="swatch" style="background:var(${colorVar})"></span>${CHANNEL_NAMES[idx]}</span>
        <label class="invert-check"><input type="checkbox" data-role="enable" ${
          ch.enabled ? 'checked' : ''
        } />启用</label>
      </div>
      <div>
        <div class="ctl-row">
          <span class="field-label" style="min-width:48px">延迟</span>
          <input type="range" data-role="delay-range" min="0" max="${sr}" step="1" />
          <input type="number" data-role="delay-num" min="0" max="${2 * sr}" step="1" />
          <span class="mono" data-role="delay-ms"></span>
        </div>
      </div>
      <div>
        <div class="ctl-row">
          <span class="field-label" style="min-width:48px">增益</span>
          <input type="range" data-role="gain-range" min="0" max="2" step="0.01" />
          <input type="number" data-role="gain-num" min="0" max="2" step="0.01" />
        </div>
      </div>
      <label class="invert-check"><input type="checkbox" data-role="invert" ${
        ch.invert ? 'checked' : ''
      } />反相（增益取负）</label>
    `;
    host.appendChild(card);
    const refs: ChannelRefs = {
      card,
      enable: card.querySelector('[data-role="enable"]')!,
      delayRange: card.querySelector('[data-role="delay-range"]')!,
      delayNum: card.querySelector('[data-role="delay-num"]')!,
      delayMs: card.querySelector('[data-role="delay-ms"]')!,
      gainRange: card.querySelector('[data-role="gain-range"]')!,
      gainNum: card.querySelector('[data-role="gain-num"]')!,
      invert: card.querySelector('[data-role="invert"]')!,
    };
    channelRefs.push(refs);

    refs.enable.addEventListener('change', () => updateChannel(idx, { enabled: refs.enable.checked }));
    refs.invert.addEventListener('change', () => updateChannel(idx, { invert: refs.invert.checked }));
    refs.delayRange.addEventListener('input', () =>
      updateChannel(idx, { delaySamples: Number(refs.delayRange.value) }),
    );
    refs.delayNum.addEventListener('change', () =>
      updateChannel(idx, { delaySamples: Number(refs.delayNum.value) }),
    );
    refs.gainRange.addEventListener('input', () =>
      updateChannel(idx, { gain: Number(refs.gainRange.value) }),
    );
    refs.gainNum.addEventListener('change', () =>
      updateChannel(idx, { gain: Number(refs.gainNum.value) }),
    );
  });
}

function updateChannel(idx: number, patch: Partial<AppState['channels'][number]>): void {
  const channels = state.channels.map((ch, i) =>
    i === idx ? { ...ch, ...patch } : ch,
  ) as AppState['channels'];
  state = clampState({ ...state, channels });
  syncAll();
}

function buildWindowControls(): void {
  const start = $<HTMLInputElement>('window-start');
  const length = $<HTMLInputElement>('window-length');
  start.addEventListener('input', () => {
    state = clampState({ ...state, windowStart: Number(start.value) });
    syncAll();
  });
  length.addEventListener('input', () => {
    state = clampState({ ...state, windowLength: Number(length.value) });
    syncAll();
  });
}

// ---------- 状态回写与渲染 ----------

function syncControls(): void {
  const sr = state.sampleRate;
  ($<HTMLSelectElement>('sample-rate')).value = String(sr);
  document
    .querySelectorAll<HTMLInputElement>('input[name="source"]')
    .forEach((r) => (r.checked = r.value === state.sourceKind));
  document
    .querySelectorAll<HTMLInputElement>('input[name="preview"]')
    .forEach((r) => (r.checked = r.value === state.previewMode));
  ($<HTMLSelectElement>('wav-format')).value = state.wavFormat;

  state.channels.forEach((ch, idx) => {
    const refs = channelRefs[idx];
    refs.enable.checked = ch.enabled;
    refs.card.classList.toggle('disabled', !ch.enabled);
    refs.delayRange.value = String(Math.min(ch.delaySamples, sr));
    refs.delayNum.value = String(ch.delaySamples);
    refs.delayMs.textContent = `${((ch.delaySamples / sr) * 1000).toFixed(3)} ms`;
    refs.gainRange.value = String(ch.gain);
    refs.gainNum.value = String(ch.gain);
    refs.invert.checked = ch.invert;
  });

  const derived = derive(state);
  const start = $<HTMLInputElement>('window-start');
  const length = $<HTMLInputElement>('window-length');
  start.max = String(Math.max(0, derived.mixLength - 1));
  length.max = String(derived.mixLength);
  start.value = String(state.windowStart);
  length.value = String(state.windowLength);
  $('window-start-readout').textContent =
    `#${state.windowStart} · ${((state.windowStart / sr) * 1000).toFixed(3)} ms`;
  $('window-length-readout').textContent =
    `#${state.windowLength} 样点 · ${(state.windowLength / sr).toFixed(4)} s`;

  // 反射到达跳转按钮（准确样点）
  const jumpHost = $('jump-buttons');
  jumpHost.innerHTML = '';
  state.channels.forEach((ch, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'jump-btn';
    btn.style.borderColor = `var(${LAYER_COLOR_VARS[idx + 1]})`;
    btn.textContent = `${CHANNEL_NAMES[idx]} → #${ch.delaySamples}`;
    btn.disabled = !ch.enabled;
    btn.addEventListener('click', () => jumpToSample(ch.delaySamples));
    jumpHost.appendChild(btn);
  });
}

function jumpToSample(globalSample: number): void {
  const sr = state.sampleRate;
  cursorSample = globalSample;
  const relative = globalSample - state.windowStart;
  if (relative < 0 || relative >= state.windowLength) {
    // 目标不在当前窗口：保持窗口长度，把目标放在约 50ms 引导余量处
    state = clampState({
      ...state,
      windowStart: Math.max(0, globalSample - Math.round(0.05 * sr)),
    });
  }
  syncAll();
}

function renderWaveform(): void {
  const sr = state.sampleRate;
  const d = derive(state);
  const rawLayers: WaveformLayer[] = [
    { name: LAYER_NAMES[0], data: d.winSource, color: cssVar('--c-source'), visible: state.layers.source },
    { name: LAYER_NAMES[1], data: d.winContributions[0], color: cssVar('--c-main'), visible: state.layers.main },
    { name: LAYER_NAMES[2], data: d.winContributions[1], color: cssVar('--c-r1'), visible: state.layers.r1 },
    { name: LAYER_NAMES[3], data: d.winContributions[2], color: cssVar('--c-r2'), visible: state.layers.r2 },
    { name: LAYER_NAMES[4], data: d.winMix, color: cssVar('--c-mix'), visible: state.layers.mix },
  ];
  const markers = state.channels
    .map((ch, chIdx) => ({ ch, chIdx }))
    .filter(({ ch }) => ch.enabled)
    .map(({ ch, chIdx }) => ({
      sample: ch.delaySamples - state.windowStart,
      color: cssVar(LAYER_COLOR_VARS[chIdx + 1]),
      label: CHANNEL_NAMES[chIdx],
    }));
  const relativeCursor =
    cursorSample === null ? null : cursorSample - state.windowStart;
  view.render(rawLayers, {
    sampleRate: sr,
    windowStart: state.windowStart,
    cursorSample:
      relativeCursor !== null &&
      relativeCursor >= 0 &&
      relativeCursor < state.windowLength
        ? relativeCursor
        : null,
    markers,
    onHover: showTooltip,
    onPick: (s) => {
      cursorSample = s + state.windowStart;
      syncAll();
    },
  });

  if (cursorSample !== null) {
    $('cursor-readout').textContent =
      `全局 #${cursorSample}（窗口内 #${cursorSample - state.windowStart}）· ${(
        (cursorSample / sr) * 1000
      ).toFixed(3)} ms`;
  } else {
    $('cursor-readout').textContent = '—';
  }

  const mixStats = computeStats(d.winMix, sr);
  const pvStats = computeStats(d.previewData, sr);
  $('preview-note').textContent =
    `${d.previewNote} ｜ 窗口混音峰值 ${mixStats.peak.toFixed(5)} @#${mixStats.peakSample}，` +
    `预览后峰值 ${pvStats.peak.toFixed(5)}，RMS ${pvStats.rms.toFixed(5)}`;
  $('play-readout').textContent =
    `${d.previewData.length} 样点 · ${(d.previewData.length / sr).toFixed(4)} s · 峰值 ${pvStats.peak.toFixed(5)}`;
}

function showTooltip(info: HoverInfo | null): void {
  const tip = $('tooltip');
  if (!info) {
    tip.hidden = true;
    return;
  }
  tip.hidden = false;
  tip.innerHTML = `
    <div class="tt-title">全局 #${info.globalSample} · 窗口内 #${info.sample} · ${info.timeMs.toFixed(3)} ms</div>
    ${info.values
      .map(
        (v) =>
          `<div class="tt-row"><span><span class="swatch" style="background:${v.color}"></span>${
            v.name
          }</span><span>${v.value.toFixed(5)}</span></div>`,
      )
      .join('')}
  `;
  const wrap = document.querySelector('.canvas-wrap')!.getBoundingClientRect();
  const x = Math.min(info.x + 14, wrap.width - 200);
  const y = Math.max(8, Math.min(info.y - 10, wrap.height - tip.offsetHeight - 8));
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

function syncAll(): void {
  syncControls();
  renderWaveform();
}

// ---------- 播放 ----------

function bindPlayback(): void {
  const playBtn = $('play');
  playBtn.addEventListener('click', async () => {
    // 重入保护：上一次播放尚未进入可停止状态时忽略新点击，避免叠音与节点脱管
    if (isPlaying) return;
    isPlaying = true;
    playBtn.textContent = '播放中…';
    try {
      const d = derive(state);
      await player.play(d.previewData, state.sampleRate, () => {
        isPlaying = false;
        playBtn.textContent = '播放当前窗口';
      });
      playBtn.textContent = player.running ? '播放中…' : '播放当前窗口';
      if (!player.running) isPlaying = false;
    } catch (err) {
      isPlaying = false;
      playBtn.textContent = '播放当前窗口';
      console.error('播放失败：', err);
    }
  });
  $('stop').addEventListener('click', () => {
    player.stop();
    isPlaying = false;
    $('play').textContent = '播放当前窗口';
  });
  // 页面卸载时关闭 AudioContext，释放硬件资源
  window.addEventListener('pagehide', () => void player.close());
}

// ---------- 导出与回读 ----------

function describeCombination(): string {
  const sr = state.sampleRate;
  const sourceLabel = SOURCE_KINDS.find((k) => k.id === state.sourceKind)?.label;
  const lines = state.channels.map((ch, i) => {
    const sign = ch.invert ? '−' : '+';
    return `${ch.enabled ? '开' : '关'} ${CHANNEL_NAMES[i]}：延迟 #${
      ch.delaySamples
    }（${((ch.delaySamples / sr) * 1000).toFixed(3)} ms），增益 ${sign}${ch.gain.toFixed(2)}`;
  });
  return [`合成源：${sourceLabel}`, ...lines].join(' ｜ ');
}

function bindExport(): void {
  $('wav-format').addEventListener('change', (e) => {
    state = { ...state, wavFormat: (e.target as HTMLSelectElement).value as WavFormat };
  });
  $('export').addEventListener('click', async () => {
    const d = derive(state);
    const sr = state.sampleRate;
    const before = computeStats(d.previewData, sr);
    const bytes = encodeWav(d.previewData, sr, state.wavFormat);
    const blob = new Blob([bytes], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `echo-mix-${sr}hz-${state.previewMode}.wav`;
    a.click();
    URL.revokeObjectURL(url);

    // 解码刚下载的真实字节进行回读核对
    const back = decodeWav(await blob.arrayBuffer());
    const after = computeStats(back.data, back.sampleRate);
    const rows: [string, string][] = [
      ['源组合', describeCombination()],
      ['回读格式', `${back.format === 'float32' ? '32-bit float' : '16-bit PCM'} · ${back.channels} 声道`],
      ['回读采样率', `${back.sampleRate} Hz（工程 ${sr} Hz）`],
      ['样点数 / 时长', `${back.data.length} 样点 · ${(back.data.length / back.sampleRate).toFixed(4)} s`],
      ['回读最大幅度（峰值）', `${after.peak.toFixed(6)} @样点 #${after.peakSample}（带符号 ${after.peakSigned.toFixed(6)}）`],
      ['导出前峰值', `${before.peak.toFixed(6)} @样点 #${before.peakSample}`],
      ['回读 RMS', after.rms.toFixed(6)],
      ['峰值偏差', Math.abs(after.peak - before.peak).toExponential(2)],
      ['预览模式 / 增益', `${state.previewMode} / ${d.previewGain.toFixed(5)}`],
    ];
    $('readback').innerHTML = `
      <table class="kv-table">
        ${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}
      </table>`;
  });
}

// ---------- 页面内验算 ----------

function bindVerification(): void {
  $('run-check').addEventListener('click', () => {
    const results = runSelfCheck(state.sampleRate);
    $('check-results').innerHTML = results
      .map(
        (r) => `
        <div class="check-row">
          <span class="check-badge ${r.pass ? 'pass' : 'fail'}">${r.pass ? '通过' : '失败'}</span>
          <div>
            <div>${r.name}</div>
            <div class="check-detail">${r.detail}</div>
          </div>
        </div>`,
      )
      .join('');
  });
}

// ---------- 主题 ----------

function bindTheme(): void {
  const saved = localStorage.getItem('echo-lab-theme');
  if (saved) document.documentElement.dataset.theme = saved;
  $('theme-toggle').addEventListener('click', () => {
    const root = document.documentElement;
    const darkNow =
      root.dataset.theme === 'dark' ||
      (!root.dataset.theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
    root.dataset.theme = darkNow ? 'light' : 'dark';
    localStorage.setItem('echo-lab-theme', root.dataset.theme);
    renderWaveform();
  });
}

// ---------- 预设 ----------

function bindPreset(): void {
  $('preset-cancel').addEventListener('click', () => {
    if (state.sampleRate !== 48000) {
      ($<HTMLSelectElement>('sample-rate')).value = '48000';
      state = clampState({ ...defaultState(48000) });
      buildChannelCards();
    }
    state = clampState(cancellationPreset({ ...state, sampleRate: 48000 }));
    cursorSample = Math.round(0.05 * 48000);
    syncAll();
  });
}

// ---------- 启动 ----------

buildSourceRadios();
buildSampleRateSelect();
buildPreviewRadios();
buildLegend();
buildChannelCards();
buildWindowControls();
bindPlayback();
bindExport();
bindVerification();
bindTheme();
bindPreset();
syncAll();
window.addEventListener('resize', () => renderWaveform());
