/**
 * 页面内验算：需求第 5 条的浏览器侧复现。
 * 与 node 测试共用同一份 dsp/wav 实现，但额外走一遍真实 WAV 字节的导出与回读，
 * 让“导出的文件”本身被核对，而不只是核对内存数组。
 */
import {
  computeStats,
  effectiveGain,
  generateSource,
  makeChannel,
  mixAll,
  sliceWindow,
  type ChannelConfig,
} from './dsp.ts';
import { decodeWav, encodeWav } from './wav.ts';

export interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
}

const EPS = 1e-6;

export function runSelfCheck(sampleRate = 48000): CheckResult[] {
  const results: CheckResult[] = [];
  const delaySamples = Math.round(0.05 * sampleRate);

  // 1) 50ms 精确落点
  results.push({
    name: '50ms 延时精确落点',
    pass: sampleRate === 48000 ? delaySamples === 2400 : true,
    detail: `${sampleRate}Hz 下 50ms = ${delaySamples} 样点${
      sampleRate === 48000 ? '（要求恰好 2400）' : ''
    }`,
  });

  const source = generateSource('impulse', sampleRate);
  const mainOff: ChannelConfig = { enabled: false, delaySamples: 0, gain: 1, invert: false };

  // 2) 反相同幅抵消
  const rPos = makeChannel({ enabled: true, delaySamples, gain: 1, invert: false });
  const rNeg = makeChannel({ enabled: true, delaySamples, gain: 1, invert: true });
  const cancelMix = mixAll(source, [mainOff, rPos, rNeg]);
  const cancelPeak = computeStats(cancelMix, sampleRate).peak;
  results.push({
    name: '反相同幅两路完全抵消',
    pass: cancelPeak === 0,
    detail: `两路增益分别为 ${effectiveGain(rPos)} / ${effectiveGain(
      rNeg,
    )}，叠加峰值 ${formatNum(cancelPeak)}（要求严格为 0）`,
  });

  // 3) 同相加强为两倍
  const rPos2 = makeChannel({ enabled: true, delaySamples, gain: 1, invert: false });
  const addMix = mixAll(source, [mainOff, rPos, rPos2]);
  const addPeak = computeStats(addMix, sampleRate).peak;
  const expectedPeak = new Float32Array([source[Math.round(0.04 * sampleRate)]])[0] * 2;
  results.push({
    name: '同相同幅两路互相加强',
    pass: Math.abs(addPeak - expectedPeak) < EPS,
    detail: `叠加峰值 ${formatNum(addPeak)}，单路峰值 ×2 = ${formatNum(expectedPeak)}`,
  });

  // 4) 导出→回读：时长、采样率、峰值一致
  const windowLen = Math.round(0.3 * sampleRate);
  const win = sliceWindow(addMix, 0, windowLen);
  const beforeStats = computeStats(win, sampleRate);
  const wavBytes = encodeWav(win, sampleRate, 'float32');
  const back = decodeWav(wavBytes);
  const afterStats = computeStats(back.data, back.sampleRate);
  const readbackOk =
    back.sampleRate === sampleRate &&
    back.data.length === windowLen &&
    Math.abs(afterStats.peak - beforeStats.peak) < EPS &&
    afterStats.peakSample === beforeStats.peakSample;
  results.push({
    name: 'WAV 导出后回读核对',
    pass: readbackOk,
    detail: `回读 ${back.sampleRate}Hz / ${back.data.length} 样点 / 峰值 ${formatNum(
      afterStats.peak,
    )} @#${afterStats.peakSample}；导出前峰值 ${formatNum(beforeStats.peak)} @#${
      beforeStats.peakSample
    }`,
  });

  // 5) 播放与导出时间一致：同一窗口数组，时长 = 样点数 / 采样率
  const durationSec = win.length / sampleRate;
  const timingOk = Math.abs(durationSec - 0.3) < 1e-9;
  results.push({
    name: '播放/导出时间一致',
    pass: timingOk,
    detail: `播放与导出共用窗口数组：${win.length} 样点 ÷ ${sampleRate}Hz = ${durationSec.toFixed(
      4,
    )}s`,
  });

  // 6) PCM16 量化误差有界（必须用幅度 ≤1 的合法信号；超限信号会被对称削波，不属量化误差）
  const bounded = sliceWindow(source, 0, windowLen);
  const pcm = decodeWav(encodeWav(bounded, sampleRate, 'pcm16'));
  let maxErr = 0;
  for (let i = 0; i < bounded.length; i++) {
    maxErr = Math.max(maxErr, Math.abs(pcm.data[i] - bounded[i]));
  }
  results.push({
    name: 'PCM16 量化误差有界',
    pass: maxErr <= 1 / 32768 + 1e-9,
    detail: `合法信号最大逐样点误差 ${formatNum(maxErr)}，量化阶 1/32768 = ${(1 / 32768).toExponential(2)}`,
  });

  // 7) PCM16 对超限信号对称削波（提示：超限导出前应开“限制峰值”预览）
  const clipped = decodeWav(encodeWav(win, sampleRate, 'pcm16'));
  const clippedPeak = computeStats(clipped.data, sampleRate).peak;
  results.push({
    name: 'PCM16 超限对称削波',
    pass: clippedPeak <= 1 + 1e-6 && beforeStats.peak > 1,
    detail: `输入峰值 ${formatNum(beforeStats.peak)} 经 PCM16 后峰值 ${formatNum(
      clippedPeak,
    )}（被限制在 ±1；float32 格式不削波）`,
  });

  return results;
}

function formatNum(v: number): string {
  if (v === 0) return '0';
  if (Math.abs(v) < 1e-4 || Math.abs(v) >= 1000) return v.toExponential(3);
  return v.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}
