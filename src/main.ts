import './styles.css';
import { buildCandidates, buildMainClip, buildVerificationClip } from './audio/synthesis';
import { SAMPLE_RATE } from './audio/types';
import { AudioPlayer } from './audio/player';
import { store } from './state/store';
import { initCandidatePanel } from './ui/candidateView';
import { initGapPanel } from './ui/gapView';
import { initSeamPanel } from './ui/seamView';
import { initComparePanel } from './ui/compareView';
import { initVerifyPanel } from './ui/verifyView';
import { initExportPanel } from './ui/exportView';

function initTheme(): void {
  const toggle = document.getElementById('theme-toggle');
  const saved = localStorage.getItem('gap-fill-theme');
  if (saved === 'dark' || (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
    document.documentElement.dataset.theme = 'dark';
    toggle!.textContent = '切换浅色';
  }
  toggle?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('gap-fill-theme', next);
    toggle.textContent = next === 'dark' ? '切换浅色' : '切换深色';
    // CSS 变量换肤后，触发一次重绘让 canvas 颜色刷新
    window.dispatchEvent(new Event('resize'));
  });
}

function main(): void {
  initTheme();
  const mainClip = buildMainClip();
  const verifyClip = buildVerificationClip();
  const candidates = buildCandidates(mainClip);
  store.setClips(mainClip, verifyClip, candidates);

  const player = new AudioPlayer();

  initCandidatePanel(
    document.getElementById('candidate-grid')!,
    document.getElementById('detection-summary')!,
    document.getElementById('run-detection') as HTMLButtonElement,
    mainClip,
    candidates,
    player,
  );

  initGapPanel(
    document.getElementById('gap-controls')!,
    document.getElementById('main-waveform') as HTMLCanvasElement,
    document.getElementById('main-waveform-hint')!,
    mainClip,
    candidates,
  );

  initSeamPanel(document.getElementById('seam-content')!, mainClip, candidates, player);
  initComparePanel(document.getElementById('compare-grid')!, mainClip, candidates, player);

  initVerifyPanel(
    document.getElementById('verify-waveform') as HTMLCanvasElement,
    document.getElementById('verify-content')!,
    document.getElementById('run-verify') as HTMLButtonElement,
    verifyClip,
  );

  initExportPanel(document.getElementById('export-actions')!, mainClip, candidates);

  // 全局停止：任何播放开始时先让其他播放按钮复位由各面板自行处理
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) player.stop();
  });

  console.info(`练习页就绪：采样率 ${SAMPLE_RATE} Hz，主示例 ${mainClip.samples.length} 样点`);
}

main();
