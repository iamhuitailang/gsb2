import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateSource,
  mixAll,
  channelContribution,
  sliceWindow,
  computeStats,
  makeChannel,
  applyPeakLimit,
  applyLoudnessNormalize,
  applyPreview,
  linearResample,
  firstNonZero,
  arrivalSample,
  LOUDNESS_TARGET_RMS,
  SOURCE_PEAK,
  type ChannelConfig,
} from '../src/dsp.ts';

const SR = 48000;
// 0.8 写入 Float32Array 后的实际存储值
const P = new Float32Array([SOURCE_PEAK])[0];
const DELAY_50MS = Math.round(0.05 * SR); // 必须精确等于 2400

test('合成源：单脉冲落在 40ms 样点且峰值为 0.8', () => {
  const src = generateSource('impulse', SR);
  assert.equal(src.length, 14400);
  assert.equal(src[Math.round(0.04 * SR)], P);
  assert.equal(firstNonZero(src), Math.round(0.04 * SR));
  assert.equal(computeStats(src, SR).peak, P);
});

test('合成源：双脉冲位于 40ms 与 120ms', () => {
  const src = generateSource('double', SR);
  assert.equal(src[Math.round(0.04 * SR)], P);
  assert.equal(src[Math.round(0.12 * SR)], P);
  let nonzero = 0;
  for (const v of src) if (v !== 0) nonzero++;
  assert.equal(nonzero, 2);
});

test('合成源：扫频长度正确且幅度被包络限制在峰值内', () => {
  const src = generateSource('chirp', SR);
  assert.equal(src.length, 14400);
  assert.ok(computeStats(src, SR).peak <= SOURCE_PEAK + 1e-6);
  assert.ok(firstNonZero(src) >= Math.round(0.03 * SR) - 1);
  // 扫频结束后尾部为静音
  for (let i = Math.round(0.23 * SR); i < src.length; i++) assert.equal(src[i], 0);
});

test('50ms 延时在 48kHz 下精确落到第 2400 样点', () => {
  assert.equal(DELAY_50MS, 2400);
  const src = generateSource('impulse', SR);
  const ch = makeChannel({ delaySamples: DELAY_50MS });
  const contrib = channelContribution(src, ch);
  // 反射源起点落在 2400；脉冲本身在源内 1920 处，故混合时间轴上位于 4320
  assert.equal(arrivalSample(ch), 2400);
  assert.equal(firstNonZero(contrib), 2400 + 1920);
  assert.equal(contrib[2400 + 1920], P);
});

test('反相同幅两路在同一时刻完全抵消为 0（需求第 5 条）', () => {
  const src = generateSource('impulse', SR);
  const main: ChannelConfig = { enabled: false, delaySamples: 0, gain: 1, invert: false };
  const r1 = makeChannel({ delaySamples: DELAY_50MS, gain: 1, invert: false });
  const r2 = makeChannel({ delaySamples: DELAY_50MS, gain: 1, invert: true });
  const mix = mixAll(src, [main, r1, r2]);
  assert.equal(computeStats(mix, SR).peak, 0);
  assert.ok(mix.every((v) => v === 0));
});

test('同相同幅两路在同一时刻互相加强为两倍', () => {
  const src = generateSource('impulse', SR);
  const main: ChannelConfig = { enabled: false, delaySamples: 0, gain: 1, invert: false };
  const r1 = makeChannel({ delaySamples: DELAY_50MS, gain: 1, invert: false });
  const r2 = makeChannel({ delaySamples: DELAY_50MS, gain: 1, invert: false });
  const mix = mixAll(src, [main, r1, r2]);
  assert.equal(computeStats(mix, SR).peak, P * 2);
  assert.equal(mix[2400 + 1920], P * 2);
});

test('主声 + 单反射：两个脉冲分别出现在 0 和 2400 之后', () => {
  const src = generateSource('impulse', SR);
  const main = makeChannel({ delaySamples: 0 });
  const r1 = makeChannel({ delaySamples: DELAY_50MS });
  const mix = mixAll(src, [main, r1]);
  assert.equal(mix[1920], P);
  assert.equal(mix[2400 + 1920], P);
});

test('窗口截取：尾部补静音，绝不回绕拼入下一段', () => {
  const src = generateSource('double', SR); // 脉冲在 1920、5760
  // 窗口起点 5000、长 4000：覆盖第二个脉冲，尾部越界
  const win = sliceWindow(src, 5000, 4000);
  assert.equal(win.length, 4000);
  assert.equal(win[5760 - 5000], P);
  for (let i = src.length - 5000; i < 4000; i++) assert.equal(win[i], 0);
  // 起点之前的第一个脉冲（全局 1920）不得出现；窗口内除 760 处的第二个脉冲外全为 0
  for (let i = 0; i < 4000; i++) if (i !== 760) assert.equal(win[i], 0);
});

test('窗口起点为负时前补静音', () => {
  const src = generateSource('impulse', SR);
  const win = sliceWindow(src, -100, 2200);
  assert.equal(win.length, 2200);
  for (let i = 0; i < 100; i++) assert.equal(win[i], 0);
  assert.equal(win[100 + 1920], P);
});

test('峰值限制把超限信号整体压到 0.99 以内', () => {
  const src = generateSource('impulse', SR);
  const main = makeChannel({});
  const r1 = makeChannel({ delaySamples: 100 });
  const r2 = makeChannel({ delaySamples: 100 });
  const mix = mixAll(src, [main, r1, r2]);
  assert.ok(computeStats(mix, SR).peak > 1);
  const limited = applyPeakLimit(mix);
  assert.ok(limited.clippedBefore);
  assert.ok(computeStats(limited.data, SR).peak <= 0.99 + 1e-6);
});

test('响度保留把混音 RMS 归一到干声参考响度', () => {
  const src = generateSource('chirp', SR);
  const refRms = computeStats(src, SR).rms;
  const main = makeChannel({});
  const r1 = makeChannel({ delaySamples: 2400, gain: 0.5 });
  const mix = mixAll(src, [main, r1]);
  const result = applyLoudnessNormalize(mix, refRms);
  const got = computeStats(result.data, SR).rms;
  assert.ok(Math.abs(got - refRms) < 1e-6, `应归一到干声 RMS=${refRms}，实际 ${got}`);
});

test('响度保留无干声参考时回退到固定目标 0.2', () => {
  const src = generateSource('chirp', SR);
  const result = applyLoudnessNormalize(src, 0);
  assert.ok(Math.abs(computeStats(result.data, SR).rms - LOUDNESS_TARGET_RMS) < 1e-6);
});

test('任意增益下反相同幅两路都严格抵消为 0', () => {
  const src = generateSource('chirp', SR);
  const mainOff: ChannelConfig = { enabled: false, delaySamples: 0, gain: 1, invert: false };
  for (const g of [0.7, 0.3, 0.1, 1.5, 1.234567]) {
    const mix = mixAll(src, [
      mainOff,
      makeChannel({ delaySamples: 2400, gain: g, invert: false }),
      makeChannel({ delaySamples: 2400, gain: g, invert: true }),
    ]);
    assert.ok(mix.every((v) => v === 0), `增益 ${g} 下未严格抵消`);
  }
});

test('applyPreview 关闭模式原样返回（拷贝）', () => {
  const src = generateSource('impulse', SR);
  const r = applyPreview(src, 'off', 0.1);
  assert.equal(r.gainApplied, 1);
  assert.deepEqual(Array.from(r.data), Array.from(src));
  assert.notEqual(r.data, src);
});

test('线性重采样保持时长与峰值位置', () => {
  const src = generateSource('impulse', 48000);
  const to441 = linearResample(src, 48000, 44100);
  assert.equal(to441.length, Math.round((14400 * 44100) / 48000));
  const expectedPulse = Math.round((1920 * 44100) / 48000);
  assert.equal(computeStats(to441, 44100).peakSample, expectedPulse);
});
