/** 面板 1：两个背景候选段的波形、试听与事件检测比较 */
import { AudioPlayer } from '../audio/player';
import { analyzeCandidate } from '../audio/analysis';
import { AudioClip, Candidate } from '../audio/types';
import { store } from '../state/store';
import { WaveformView } from './waveform';
import { badge, clear, el, fmtMs } from './dom';

export function initCandidatePanel(
  grid: HTMLElement,
  summary: HTMLElement,
  runButton: HTMLButtonElement,
  mainClip: AudioClip,
  candidates: Candidate[],
  player: AudioPlayer,
): void {
  const views: WaveformView[] = [];

  for (const candidate of candidates) {
    const localSamples = mainClip.samples.subarray(
      candidate.startFrame,
      candidate.startFrame + candidate.length,
    );
    const card = el('div', { class: 'candidate-card', id: `candidate-card-${candidate.id}` });
    const head = el('div', { class: 'candidate-head' }, [
      el('span', { class: 'candidate-title' }, [`候选段 ${candidate.id}`]),
      el('span', { class: 'badge badge-muted', id: `candidate-badge-${candidate.id}` }, ['未检测']),
    ]);
    const canvas = el('canvas', { class: 'waveform' }) as HTMLCanvasElement;
    const meta = el('div', { class: 'hint', id: `candidate-meta-${candidate.id}` }, [
      `源位置 ${fmtMs(candidate.startFrame, mainClip.sampleRate)} 起 · 时长 ${fmtMs(candidate.length, mainClip.sampleRate)}`,
    ]);
    const buttons = el('div', { class: 'panel-actions' }, [
      el('button', { class: 'btn btn-small', type: 'button' }, ['试听整段']),
      el('button', { class: 'btn btn-small btn-primary', type: 'button' }, ['选为背景源']),
    ]);
    const detail = el('div', { id: `candidate-detail-${candidate.id}` });
    card.append(head, canvas, meta, buttons, detail);
    grid.append(card);

    const view = new WaveformView(canvas, { height: 110 });
    view.resize();
    view.draw({
      samples: localSamples instanceof Float32Array ? localSamples : Float32Array.from(localSamples),
      sampleRate: mainClip.sampleRate,
      events: candidate.events,
    });
    views.push(view);

    const [playBtn, selectBtn] = buttons.querySelectorAll('button');
    playBtn.dataset.defaultLabel = '试听整段';
    playBtn.addEventListener('click', async () => {
      if (player.isPlaying()) {
        player.stop();
        return;
      }
      const copy = Float32Array.from(localSamples);
      await player.play(copy, mainClip.sampleRate);
      playBtn.textContent = '停止';
    });
    selectBtn.addEventListener('click', () => {
      store.patch({ selectedCandidate: candidate.id });
    });
  }

  runButton.addEventListener('click', () => {
    const reports = candidates.map((candidate) => {
      const local = mainClip.samples.subarray(
        candidate.startFrame,
        candidate.startFrame + candidate.length,
      );
      return analyzeCandidate(
        candidate.id,
        local instanceof Float32Array ? local : Float32Array.from(local),
        mainClip.sampleRate,
        candidate.events,
      );
    });
    store.setCandidateReports(reports);
  });

  const render = () => {
    const state = store.getState();
    clear(summary);

    for (const candidate of candidates) {
      const card = document.getElementById(`candidate-card-${candidate.id}`);
      card?.classList.toggle('selected', state.selectedCandidate === candidate.id);
      const badgeEl = document.getElementById(`candidate-badge-${candidate.id}`);
      const detail = document.getElementById(`candidate-detail-${candidate.id}`);
      if (!badgeEl || !detail) continue;

      if (!state.candidateChecksRun) {
        badgeEl.replaceChildren(badge('warning', '◔', '未检测'));
        clear(detail);
        continue;
      }
      const report = state.candidateReports.find((r) => r.candidateId === candidate.id);
      if (!report) continue;
      badgeEl.replaceChildren(
        report.recommendation === 'clean'
          ? badge('good', '✓', '背景干净')
          : badge('critical', '✕', `含 ${report.detected.length} 个不应复制的事件`),
      );
      clear(detail);
      const list = el('div', {});
      list.append(
        el('div', { class: 'metric-line' }, [
          el('span', {}, ['噪声地板']),
          el('span', { class: 'metric-value' }, [`${report.floorDb.toFixed(1)} dB`]),
        ]),
        el('div', { class: 'metric-line' }, [
          el('span', {}, ['最响 20ms 窗口']),
          el('span', { class: 'metric-value' }, [`${report.peakWindowDb.toFixed(1)} dB`]),
        ]),
      );
      for (const det of report.detected) {
        const known = det.knownKind === 'hidden' ? '隐藏事件（窄带摩擦声）' : det.knownKind === 'pulse' ? '脉冲' : '未知事件';
        list.append(
          el('div', { class: 'collision-alert' }, [
            `⚠ 段内 ${fmtMs(det.frame, mainClip.sampleRate)} 检测到事件：${known}，峰值 ${det.rmsDb.toFixed(1)} dB —— 不应整段复制`,
          ]),
        );
      }
      detail.append(list);
    }

    const contaminated = state.candidateReports.find((r) => r.recommendation === 'contaminated');
    const clean = state.candidateReports.find((r) => r.recommendation === 'clean');
    if (state.candidateChecksRun && contaminated && clean) {
      summary.append(
        badge('good', '✓', `候选段 ${clean.candidateId} 适合作为背景源`),
        badge('critical', '✕', `候选段 ${contaminated.candidateId} 含事件，避免复制`),
      );
    }
  };

  store.subscribe(render);
  render();

  player.addStopListener(() => {
    for (const button of grid.querySelectorAll<HTMLButtonElement>('[data-default-label]')) {
      button.textContent = button.dataset.defaultLabel ?? button.textContent;
    }
  });

  window.addEventListener('resize', () => {
    for (const view of views) {
      view.resize();
      const candidate = candidates[views.indexOf(view)];
      const local = mainClip.samples.subarray(candidate.startFrame, candidate.startFrame + candidate.length);
      view.draw({
        samples: local instanceof Float32Array ? local : Float32Array.from(local),
        sampleRate: mainClip.sampleRate,
        events: candidate.events,
      });
    }
  });
}
