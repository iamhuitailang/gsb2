/** 面板 2：缺口范围、候选段、复制起点控件 + 主示例波形标注 */
import { AudioClip, Candidate } from '../audio/types';
import { store } from '../state/store';
import { WaveformView, MarkedRegion } from './waveform';
import { PALETTE } from './palette';
import { el } from './dom';

interface RangeRef {
  input: HTMLInputElement;
  valueNode: HTMLElement;
}

function rangeControl(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  unit: string,
  onChange: (value: number) => void,
): { item: HTMLElement; ref: RangeRef } {
  const valueNode = el('span', { class: 'control-value' }, [`${value} ${unit}`]);
  const input = el('input', {
    type: 'range',
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(value),
  }) as HTMLInputElement;
  input.addEventListener('input', () => {
    const v = Number(input.value);
    valueNode.textContent = `${v} ${unit}`;
    onChange(v);
  });
  const item = el('div', { class: 'control-item' }, [el('label', {}, [label]), input, valueNode]);
  return { item, ref: { input, valueNode } };
}

export function initGapPanel(
  controls: HTMLElement,
  canvas: HTMLCanvasElement,
  hint: HTMLElement,
  mainClip: AudioClip,
  candidates: Candidate[],
): WaveformView {
  const sr = mainClip.sampleRate;
  const candidateLengthMs = (candidates[0]?.length ?? 0) / sr * 1000;
  const durationMs = (mainClip.samples.length / sr) * 1000;

  const candidateSelect = el('select', {}) as HTMLSelectElement;
  for (const id of ['A', 'B'] as const) {
    candidateSelect.append(el('option', { value: id }, [`候选段 ${id}`]));
  }
  candidateSelect.addEventListener('change', () => {
    store.patch({ selectedCandidate: candidateSelect.value as 'A' | 'B' });
  });

  const gapStartCtl = rangeControl('缺口起点', store.getState().gapStartMs, 200, durationMs - 600, 10, 'ms', (v) =>
    store.patch({ gapStartMs: v }),
  );
  const gapLengthCtl = rangeControl('缺口时长', store.getState().gapLengthMs, 80, 800, 10, 'ms', (v) =>
    store.patch({ gapLengthMs: v }),
  );
  const sourceStartCtl = rangeControl(
    '目标起点（候选段内）',
    store.getState().sourceStartMs,
    0,
    candidateLengthMs - 320,
    10,
    'ms',
    (v) => store.patch({ sourceStartMs: v }),
  );
  const crossfadeCtl = rangeControl('交叉渐变时长', store.getState().crossfadeMs, 4, 200, 4, 'ms', (v) =>
    store.patch({ crossfadeMs: v }),
  );

  controls.append(
    gapStartCtl.item,
    gapLengthCtl.item,
    sourceStartCtl.item,
    crossfadeCtl.item,
    el('div', { class: 'control-item' }, [el('label', {}, ['背景源候选段']), candidateSelect]),
  );

  const view = new WaveformView(canvas);
  view.resize();

  const tooltip = el('div', { class: 'tooltip' }) as HTMLDivElement;
  tooltip.style.display = 'none';
  document.body.append(tooltip);

  const syncRange = (ref: RangeRef, value: number, max: number, unit: string) => {
    ref.input.max = String(max);
    const clamped = Math.min(value, max);
    ref.input.value = String(clamped);
    ref.valueNode.textContent = `${clamped} ${unit}`;
    return clamped;
  };

  const draw = () => {
    const state = store.getState();

    // 动态边界：缺口起点要给缺口留位置；源起点要给“源起点+缺口长度”留位置；
    // 渐变不能超过缺口的一半，否则两侧渐变会重叠。
    const gapStartMax = durationMs - state.gapLengthMs - 50;
    const gapStart = syncRange(gapStartCtl.ref, state.gapStartMs, gapStartMax, 'ms');
    if (gapStart !== state.gapStartMs) store.patch({ gapStartMs: gapStart });

    const sourceMax = Math.max(0, candidateLengthMs - state.gapLengthMs);
    const sourceStart = syncRange(sourceStartCtl.ref, state.sourceStartMs, sourceMax, 'ms');
    if (sourceStart !== state.sourceStartMs) store.patch({ sourceStartMs: sourceStart });

    const crossfadeMax = Math.max(4, Math.floor(state.gapLengthMs / 2 / 4) * 4);
    const crossfade = syncRange(crossfadeCtl.ref, state.crossfadeMs, crossfadeMax, 'ms');
    if (crossfade !== state.crossfadeMs) store.patch({ crossfadeMs: crossfade });

    gapLengthCtl.ref.valueNode.textContent = `${state.gapLengthMs} ms`;

    const gapStartFrame = Math.round((gapStart / 1000) * sr);
    const gapEndFrame = Math.round(((gapStart + state.gapLengthMs) / 1000) * sr);
    const candidate = candidates.find((c) => c.id === state.selectedCandidate);
    const regions: MarkedRegion[] = [
      { startFrame: gapStartFrame, endFrame: gapEndFrame, color: PALETTE.gapFill, label: '缺口' },
    ];
    if (candidate) {
      regions.push({
        startFrame: candidate.startFrame,
        endFrame: candidate.startFrame + candidate.length,
        color: PALETTE.regionFill,
        label: `候选段 ${candidate.id}`,
      });
    }
    view.draw({ samples: mainClip.samples, sampleRate: sr, regions, events: mainClip.events });
    candidateSelect.value = state.selectedCandidate;

    const overrun = sourceStart + state.gapLengthMs - candidateLengthMs;
    if (overrun > 0) {
      hint.textContent = `⚠ 复制范围超出候选段 ${overrun.toFixed(0)} ms，请前移目标起点或缩小缺口`;
      hint.style.color = PALETTE.statusCritical;
    } else {
      hint.textContent = `缺口 ${gapStart.toFixed(0)}–${(gapStart + state.gapLengthMs).toFixed(0)} ms · 从候选段 ${state.selectedCandidate} 的 ${sourceStart.toFixed(0)} ms 处取 ${state.gapLengthMs} ms 背景`;
      hint.style.color = PALETTE.inkMuted;
    }
  };

  canvas.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const t = view.timeAtX(x, sr);
    const value = view.sampleAtX(x);
    tooltip.style.display = 'block';
    tooltip.style.left = `${event.clientX + 14}px`;
    tooltip.style.top = `${event.clientY + 14}px`;
    tooltip.replaceChildren(
      el('div', { class: 'tt-title' }, [`${(t * 1000).toFixed(1)} ms`]),
      el('div', { class: 'tt-row' }, [el('span', {}, ['幅度']), el('span', {}, [value.toFixed(4)])]),
    );
  });
  canvas.addEventListener('pointerleave', () => {
    tooltip.style.display = 'none';
  });

  store.subscribe(draw);
  draw();
  window.addEventListener('resize', () => {
    view.resize();
    draw();
  });
  return view;
}
