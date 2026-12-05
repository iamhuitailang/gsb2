/**
 * 面板 3：接缝指标 + 两种渐变长度（8ms / 160ms）实时对照。
 * 每次参数变化都重新计算，渐变覆盖邻近脉冲时给出碰撞报警。
 */
import { fillGap } from '../audio/fill';
import { toDb } from '../audio/analysis';
import { AudioClip, Candidate, FillResult, SeamMetrics } from '../audio/types';
import { CROSSFADE_PRESETS, store } from '../state/store';
import { AudioPlayer } from '../audio/player';
import { badge, clear, el, fmtDb, fmtMs } from './dom';
import { PALETTE } from './palette';

export function initSeamPanel(
  container: HTMLElement,
  mainClip: AudioClip,
  candidates: Candidate[],
  player: AudioPlayer,
): void {
  const sr = mainClip.sampleRate;

  const render = () => {
    clear(container);
    const state = store.getState();
    const base = store.buildConfig(sr);

    const cards = el('div', { class: 'compare-grid' });
    const results: (FillResult | null)[] = [];

    for (const preset of CROSSFADE_PRESETS) {
      const config = {
        ...base,
        crossfadeFrames: Math.round((preset.ms / 1000) * sr),
      };
      let result: FillResult | null = null;
      let error: string | null = null;
      try {
        result = fillGap({ clip: mainClip, candidates, config });
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
      results.push(result);

      const card = el('div', { class: 'fill-card' });
      const head = el('div', { class: 'fill-card-head' }, [
        el('strong', {}, [preset.label]),
        result
          ? badge(result.collisions.some((c) => c.collided) ? 'critical' : 'good', result.collisions.some((c) => c.collided) ? '✕' : '✓', result.collisions.some((c) => c.collided) ? '碰到邻近脉冲' : '无碰撞')
          : badge('critical', '✕', '参数越界'),
      ]);
      card.append(head);

      if (error || !result) {
        card.append(el('div', { class: 'collision-alert' }, [`⚠ ${error ?? '无法计算'}`]));
        cards.append(card);
        continue;
      }

      for (const seam of result.seams) {
        card.append(seamBlock(seam, sr));
      }

      const collisionText = result.collisions
        .filter((c) => c.collided)
        .map((c) => {
          const names = c.events.map((e) => `${e.label}@${(e.frame / sr).toFixed(3)}s`).join('、');
          return `⚠ ${c.crossfadeMs} ms 渐变覆盖了邻近事件：${names}。渐变太长会削掉脉冲的起振，应缩短渐变或调整缺口。`;
        });
      if (collisionText.length) {
        for (const text of collisionText) card.append(el('div', { class: 'collision-alert' }, [text]));
      } else {
        card.append(
          el('div', { class: 'collision-ok' }, [
            `✓ ${preset.ms} ms 渐变窗口内没有邻近脉冲，事件起振不受影响`,
          ]),
        );
      }

      const buttons = el('div', { class: 'panel-actions' });
      const loopBtn = el('button', { class: 'btn btn-small btn-loop', type: 'button' }, ['循环试听接缝区']);
      const fullBtn = el('button', { class: 'btn btn-small btn-primary btn-full', type: 'button' }, ['试听整段成品']);
      loopBtn.dataset.defaultLabel = '循环试听接缝区';
      fullBtn.dataset.defaultLabel = '试听整段成品';
      const listenRegion = {
        startFrame: Math.max(0, base.gapStartFrame - config.crossfadeFrames * 4),
        endFrame: Math.min(mainClip.samples.length, base.gapEndFrame + config.crossfadeFrames * 4),
      };
      loopBtn.addEventListener('click', async () => {
        if (player.isPlaying()) {
          player.stop();
          return;
        }
        await player.play(result!.output, sr, listenRegion);
        loopBtn.textContent = '停止循环';
      });
      fullBtn.addEventListener('click', async () => {
        if (player.isPlaying()) {
          player.stop();
          return;
        }
        await player.play(result!.output, sr);
        fullBtn.textContent = '停止';
      });
      buttons.append(loopBtn, fullBtn);
      card.append(buttons);
      cards.append(card);
    }

    container.append(cards);
    container.append(
      el('p', { class: 'hint' }, [
        `音量差为“接入前原信号 RMS − 填入背景 RMS”；频带差为两侧低/高频带功率比之差，接近 0 表示音色衔接自然。当前手动渐变：${state.crossfadeMs} ms。`,
      ]),
    );
  };

  // 任何原因停止时，把本面板所有播放按钮复位到默认文案（含被其他面板顶替的情况）
  player.addStopListener(() => {
    for (const button of container.querySelectorAll<HTMLButtonElement>('[data-default-label]')) {
      button.textContent = button.dataset.defaultLabel ?? button.textContent;
    }
  });

  store.subscribe(render);
  render();
}

function seamBlock(seam: SeamMetrics, sr: number): HTMLElement {
  const block = el('div', {});
  const title = seam.side === 'left' ? '左接缝（缺口起点）' : '右接缝（缺口终点）';
  block.append(el('div', { class: 'waveform-title' }, [`${title} · ${fmtMs(seam.frame, sr)}`]));
  const table = el('table', {});
  table.append(
    el('thead', {}, [
      el('tr', {}, [el('th', {}, ['指标']), el('th', {}, ['接入前']), el('th', {}, ['填入背景']), el('th', {}, ['差值'])]),
    ]),
  );
  const tbody = el('tbody', {});
  tbody.append(
    metricRow('RMS 音量', `${toDb(seam.outsideRms).toFixed(1)} dB`, `${toDb(seam.fillRms).toFixed(1)} dB`, fmtDb(seam.rmsDeltaDb), Math.abs(seam.rmsDeltaDb) > 6),
    metricRow('低频功率', powerText(seam.outsideLow), powerText(seam.fillLow), '—', false),
    metricRow('高频功率', powerText(seam.outsideHigh), powerText(seam.fillHigh), '—', false),
    metricRow('低/高频带比差', '—', '—', fmtDb(seam.bandRatioDeltaDb), Math.abs(seam.bandRatioDeltaDb) > 6),
  );
  table.append(tbody);
  block.append(table);
  block.append(
    el('div', { class: 'metric-line' }, [
      el('span', {}, ['渐变后接缝中心残余 RMS']),
      el('span', { class: 'metric-value', style: `color:${PALETTE.inkSecondary}` }, [toDb(seam.postBlendRms).toFixed(1) + ' dB']),
    ]),
  );
  return block;
}

function metricRow(label: string, before: string, after: string, delta: string, warn: boolean): HTMLTableRowElement {
  return el('tr', {}, [
    el('td', {}, [label]),
    el('td', {}, [before]),
    el('td', {}, [after]),
    el('td', { style: warn ? `color:${PALETTE.statusCritical};font-weight:600` : 'font-weight:600' }, [delta]),
  ]);
}

function powerText(power: number): string {
  return `${(10 * Math.log10(Math.max(power, 1e-10))).toFixed(1)} dB`;
}
