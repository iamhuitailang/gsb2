/**
 * 面板 4：两次填补并排对照。
 * 每张卡片分两条时间轴，避免坐标混用：
 *   上：成品波形 —— 原始信号 / 实际复制片段(copied) / 混合时段(blend) 分段着色；
 *   下：源样段波形（候选段局部时间轴）—— 高亮实际被取走的范围（含渐变外延）。
 * 保存后若再改任何参数，卡片立即标红并显示“结果已过期”，不沿用旧检查结论。
 */
import { fillGap } from '../audio/fill';
import { AudioClip, Candidate } from '../audio/types';
import { CROSSFADE_PRESETS, store, StoredFill } from '../state/store';
import { AudioPlayer } from '../audio/player';
import { WaveformView } from './waveform';
import { PALETTE } from './palette';
import { badge, clear, el, fmtMs } from './dom';

export function initComparePanel(
  grid: HTMLElement,
  mainClip: AudioClip,
  candidates: Candidate[],
  player: AudioPlayer,
): void {
  const sr = mainClip.sampleRate;
  const outputViews = new Map<number, WaveformView>();
  const sourceViews = new Map<number, WaveformView>();

  for (const slot of [1, 2] as const) {
    const card = el('div', { class: 'fill-card', id: `fill-card-${slot}` });

    const head = el('div', { class: 'fill-card-head' }, [
      el('strong', {}, [`填补 ${slot}`]),
      el('span', { id: `fill-status-${slot}` }),
    ]);

    const outputCanvas = el('canvas', { class: 'waveform' }) as HTMLCanvasElement;
    const outputView = new WaveformView(outputCanvas, { height: 110 });
    outputView.resize();
    outputViews.set(slot, outputView);

    const sourceCanvas = el('canvas', { class: 'waveform' }) as HTMLCanvasElement;
    sourceCanvas.style.height = '76px';
    const sourceView = new WaveformView(sourceCanvas, { height: 76 });
    sourceView.resize();
    sourceViews.set(slot, sourceView);

    const meta = el('div', { id: `fill-meta-${slot}`, class: 'hint' }, ['尚未保存填补']);
    const actions = el('div', { class: 'panel-actions' });
    const saveBtn = el('button', { class: 'btn btn-small btn-primary', type: 'button' }, [
      `把当前配置存入槽位 ${slot}`,
    ]);
    const clearBtn = el('button', { class: 'btn btn-small', type: 'button' }, ['清空']);
    const playBtn = el('button', { class: 'btn btn-small', type: 'button', disabled: true }, ['试听成品']);
    playBtn.dataset.defaultLabel = '试听成品';
    actions.append(saveBtn, playBtn, clearBtn);

    saveBtn.addEventListener('click', () => {
      const config = store.buildConfig(sr);
      try {
        const result = fillGap({ clip: mainClip, candidates, config });
        const preset = CROSSFADE_PRESETS.find((p) => p.ms === store.getState().crossfadeMs);
        const label = preset?.label ?? `自定义渐变 ${store.getState().crossfadeMs} ms`;
        store.saveFill(slot, result, label);
      } catch (err) {
        meta.textContent = `⚠ ${err instanceof Error ? err.message : String(err)}`;
      }
    });
    clearBtn.addEventListener('click', () => store.clearFill(slot));
    playBtn.addEventListener('click', async () => {
      const stored = store.getState().fills[slot - 1];
      if (!stored) return;
      if (player.isPlaying()) {
        player.stop();
        return;
      }
      await player.play(stored.result.output, sr);
      playBtn.textContent = '停止';
    });

    card.append(
      head,
      el('div', { class: 'waveform-title' }, ['成品时间轴（原始 / 复制 / 混合）']),
      outputCanvas,
      el('div', { class: 'waveform-title', id: `source-title-${slot}` }, ['源样段时间轴（保存后显示取走范围）']),
      sourceCanvas,
      meta,
      actions,
    );
    grid.append(card);
  }

  grid.append(
    el('div', { class: 'legend', style: 'grid-column: 1 / -1' }, [
      legendKey(PALETTE.waveform, '原始信号（未改动）'),
      legendKey(PALETTE.series2, '实际复制片段（copied）'),
      legendKey(PALETTE.series4, '混合时段（blend，等功率交叉渐变）'),
      legendKey(PALETTE.series3, '源样段中被取走的范围'),
    ]),
  );

  const render = () => {
    const state = store.getState();
    for (const slot of [1, 2] as const) {
      const stored: StoredFill | null = state.fills[slot - 1];
      const statusEl = document.getElementById(`fill-status-${slot}`);
      const metaEl = document.getElementById(`fill-meta-${slot}`);
      const sourceTitle = document.getElementById(`source-title-${slot}`);
      const playBtn = grid
        .querySelectorAll('.fill-card')[slot - 1]
        ?.querySelectorAll('button')[1] as HTMLButtonElement | undefined;
      const card = document.getElementById(`fill-card-${slot}`);
      const outputView = outputViews.get(slot)!;
      const sourceView = sourceViews.get(slot)!;
      if (!statusEl || !metaEl || !card) continue;

      if (!stored) {
        clear(statusEl);
        statusEl.append(badge('muted', '◔', '空槽位'));
        metaEl.textContent = '尚未保存填补';
        card.classList.remove('stale');
        if (playBtn) playBtn.disabled = true;
        outputView.resize();
        outputView.draw({ samples: mainClip.samples, sampleRate: sr, events: mainClip.events });
        const defaultCandidate = candidates.find((c) => c.id === state.selectedCandidate) ?? candidates[0];
        const local = mainClip.samples.subarray(
          defaultCandidate.startFrame,
          defaultCandidate.startFrame + defaultCandidate.length,
        );
        sourceView.resize();
        sourceView.draw({
          samples: local instanceof Float32Array ? local : Float32Array.from(local),
          sampleRate: sr,
        });
        if (sourceTitle) sourceTitle.textContent = `源样段时间轴 · 候选段 ${defaultCandidate.id}（尚未取料）`;
        continue;
      }

      if (playBtn) playBtn.disabled = false;
      const isCurrent = store.isFillCurrent(slot, sr);
      clear(statusEl);
      if (isCurrent) {
        statusEl.append(badge('good', '✓', '与当前参数一致'));
        card.classList.remove('stale');
      } else {
        statusEl.append(badge('critical', '↻', '结果已过期'));
        card.classList.add('stale');
      }

      const { config } = stored.result;
      metaEl.replaceChildren(
        el('div', {}, [
          `快照：候选段 ${config.candidateId} · 缺口 ${fmtMs(config.gapStartFrame, sr)}–${fmtMs(config.gapEndFrame, sr)} · 源起点 ${fmtMs(config.sourceStartFrame, sr)} · ${stored.crossfadeLabel}`,
        ]),
        el('div', { class: isCurrent ? '' : 'stale-note' }, [
          isCurrent
            ? `源样段实际取走 ${fmtMs(stored.result.copiedSourceStart, sr)} → ${fmtMs(stored.result.copiedSourceEnd, sr)}（主示例绝对时间，含渐变外延）`
            : '参数已变化，以上指标与波形是旧快照；请重新保存后再据此判断，不要沿用过期结论。',
        ]),
      );

      // 成品时间轴：只画成品分段，不画源区间（两条轴不混用）
      outputView.resize();
      outputView.draw({
        samples: stored.result.output,
        sampleRate: sr,
        segments: stored.result.segments,
        segmentColors: { copied: PALETTE.series2, blend: PALETTE.series4 },
        events: mainClip.events,
      });

      // 源样段时间轴：候选段局部坐标，高亮实际取走范围
      const candidate = candidates.find((c) => c.id === config.candidateId)!;
      const localSamples = mainClip.samples.subarray(
        candidate.startFrame,
        candidate.startFrame + candidate.length,
      );
      const localStart = stored.result.copiedSourceStart - candidate.startFrame;
      const localEnd = stored.result.copiedSourceEnd - candidate.startFrame;
      if (sourceTitle) {
        sourceTitle.textContent = `源样段时间轴 · 候选段 ${config.candidateId}（橙色为实际取走范围，局部坐标）`;
      }
      sourceView.resize();
      sourceView.draw({
        samples: localSamples instanceof Float32Array ? localSamples : Float32Array.from(localSamples),
        sampleRate: sr,
        regions: [
          {
            startFrame: localStart,
            endFrame: localEnd,
            color: PALETTE.sourceFill,
            borderColor: PALETTE.series3,
            label: '取走',
          },
        ],
        events: candidate.events,
      });
    }
  };

  store.subscribe(render);
  render();
  window.addEventListener('resize', render);

  player.addStopListener(() => {
    for (const button of grid.querySelectorAll<HTMLButtonElement>('[data-default-label]')) {
      button.textContent = button.dataset.defaultLabel ?? button.textContent;
    }
  });
}

function legendKey(color: string, text: string): HTMLElement {
  return el('span', { class: 'legend-key' }, [el('span', { class: 'legend-swatch', style: `background:${color}` }), text]);
}
