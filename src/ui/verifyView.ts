/** 面板 5：1kHz 小样客观校验（固定配置，不跟随主示例参数） */
import { verifyFill } from '../audio/verification';
import { fillGap } from '../audio/fill';
import { AudioClip, Candidate, VERIFY_DURATION_S } from '../audio/types';
import { store } from '../state/store';
import { WaveformView } from './waveform';
import { PALETTE } from './palette';
import { badge, clear, el, fmtMs } from './dom';
import { toDb } from '../audio/analysis';

/** 校验专用固定配置（帧），位置写死以保证结论可复现 */
export function verifyFixedConfig(clip: AudioClip, candidates: Candidate[]) {
  const sr = clip.sampleRate;
  return {
    gapStartFrame: Math.round(1.8 * sr),
    gapEndFrame: Math.round(2.12 * sr),
    candidateId: candidates[0].id as 'A' | 'B',
    sourceStartFrame: Math.round(0.1 * sr),
    crossfadeFrames: Math.round(0.032 * sr),
  };
}

export function initVerifyPanel(
  canvas: HTMLCanvasElement,
  content: HTMLElement,
  runButton: HTMLButtonElement,
  verifyClip: AudioClip,
): void {
  const sr = verifyClip.sampleRate;
  const candidates: Candidate[] = [
    {
      id: 'A',
      startFrame: 0,
      length: Math.round(1.2 * sr),
      events: verifyClip.events
        .filter((e) => e.frame < 1.2 * sr)
        .map((e) => ({ ...e, frame: e.frame })),
    },
  ];
  const config = verifyFixedConfig(verifyClip, candidates);

  const view = new WaveformView(canvas, { height: 120 });
  view.resize();
  view.draw({
    samples: verifyClip.samples,
    sampleRate: sr,
    regions: [
      { startFrame: config.gapStartFrame, endFrame: config.gapEndFrame, color: PALETTE.gapFill, label: '校验缺口' },
      { startFrame: 0, endFrame: candidates[0].length, color: PALETTE.regionFill, label: '取样区' },
    ],
    events: verifyClip.events,
  });
  window.addEventListener('resize', () => {
    view.resize();
    view.draw({
      samples: verifyClip.samples,
      sampleRate: sr,
      regions: [
        { startFrame: config.gapStartFrame, endFrame: config.gapEndFrame, color: PALETTE.gapFill },
        { startFrame: 0, endFrame: candidates[0].length, color: PALETTE.regionFill },
      ],
      events: verifyClip.events,
    });
  });

  runButton.addEventListener('click', () => {
    const report = verifyFill({ clip: verifyClip, candidates, config });
    const filled = fillGap({ clip: verifyClip, candidates, config });
    store.saveVerification(report, filled.signature);
    view.resize();
    view.draw({
      samples: filled.output,
      sampleRate: sr,
      segments: filled.segments,
      segmentColors: { copied: PALETTE.series2, blend: PALETTE.series4 },
      events: verifyClip.events,
    });
    renderReport(report);
  });

  const renderReport = (report: ReturnType<typeof verifyFill>) => {
    clear(content);
    content.append(
      el('div', { class: 'panel-actions' }, [
        report.allPassed
          ? badge('good', '✓', '全部检查通过')
          : badge('critical', '✕', '存在未通过项'),
        el('span', { class: 'hint' }, [
          `缺口 RMS ${toDb(report.gapRmsBefore).toFixed(1)} dB → ${toDb(report.gapRmsAfter).toFixed(1)} dB`,
        ]),
      ]),
    );
    const list = el('ul', { class: 'check-list' });
    for (const check of report.checks) {
      list.append(
        el('li', { class: check.pass ? 'check-pass' : 'check-fail' }, [
          el('span', { class: 'check-icon' }, [check.pass ? '✓' : '✕']),
          el('div', {}, [
            el('div', {}, [check.label]),
            el('div', { class: 'check-detail' }, [check.detail]),
          ]),
        ]),
      );
    }
    content.append(list);

    const table = el('table', {});
    table.append(
      el('thead', {}, [el('tr', {}, [el('th', {}, ['脉冲位置']), el('th', {}, ['时间漂移']), el('th', {}, ['填补前幅度']), el('th', {}, ['填补后幅度'])])]),
    );
    const tbody = el('tbody', {});
    for (const p of report.pulseAmplitudes) {
      tbody.append(
        el('tr', {}, [
          el('td', {}, [`${(p.frame / sr).toFixed(3)} s`]),
          el('td', { style: Math.abs(p.driftMs) >= 0.5 ? `color:${PALETTE.statusCritical}` : '' }, [`${p.driftMs.toFixed(2)} ms`]),
          el('td', {}, [p.before.toFixed(4)]),
          el('td', {}, [p.after.toFixed(4)]),
        ]),
      );
    }
    table.append(tbody);
    content.append(table);
    content.append(
      el('p', { class: 'hint' }, [
        `小样时长 ${VERIFY_DURATION_S} s · 固定 1kHz 底声 · 缺口 ${fmtMs(config.gapStartFrame, sr)}–${fmtMs(config.gapEndFrame, sr)} · 渐变 ${fmtMs(config.crossfadeFrames, sr)}`,
      ]),
    );
  };
}
