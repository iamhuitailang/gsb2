import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav, decodeWav } from '../src/wav.ts';
import { computeStats } from '../src/dsp.ts';

test('float32 WAV 导出后回读：采样率、长度、样点一致', () => {
  const data = new Float32Array([0, 0.25, -0.5, 0.99, -0.125, 0]);
  const buf = encodeWav(data, 48000, 'float32');
  const back = decodeWav(buf);
  assert.equal(back.format, 'float32');
  assert.equal(back.sampleRate, 48000);
  assert.equal(back.channels, 1);
  assert.equal(back.bitsPerSample, 32);
  assert.equal(back.data.length, data.length);
  for (let i = 0; i < data.length; i++) {
    assert.ok(Math.abs(back.data[i] - data[i]) < 1e-7, `样点 ${i} 不一致`);
  }
});

test('pcm16 WAV 回读误差在一个量化阶以内', () => {
  const data = new Float32Array([0.8, -0.8, 0.123, -0.456, 1, -1]);
  const buf = encodeWav(data, 44100, 'pcm16');
  const back = decodeWav(buf);
  assert.equal(back.format, 'pcm16');
  assert.equal(back.sampleRate, 44100);
  const q = 1 / 32768;
  for (let i = 0; i < data.length; i++) {
    assert.ok(Math.abs(back.data[i] - data[i]) <= q + 1e-9, `样点 ${i} 超差`);
  }
});

test('回读数据的峰值统计与导出前对得上', () => {
  const data = new Float32Array(2400);
  data[1920] = -0.7;
  data[2000] = 0.5;
  const buf = encodeWav(data, 48000, 'float32');
  const back = decodeWav(buf);
  const s1 = computeStats(data, 48000);
  const s2 = computeStats(back.data, 48000);
  assert.equal(s2.peakSample, s1.peakSample);
  assert.equal(s2.peakSigned, s1.peakSigned);
  assert.ok(Math.abs(s2.peak - s1.peak) < 1e-7);
});

test('非法文件头抛出明确错误', () => {
  const bad = new TextEncoder().encode('NOTAWAVEFILE........').buffer;
  assert.throws(() => decodeWav(bad), /RIFF/);
});

test('pcm16 对超限信号对称削波到 ±1 以内', () => {
  const data = new Float32Array([1.6, -1.6, 0.3]);
  const back = decodeWav(encodeWav(data, 48000, 'pcm16'));
  assert.ok(Math.abs(back.data[0]) <= 1 + 1e-6);
  assert.ok(Math.abs(back.data[1]) <= 1 + 1e-6);
  assert.ok(back.data[0] > 0 && back.data[1] < 0); // 符号保留
});

test('float32 对超限信号不削波（可回读 >1 的值）', () => {
  const data = new Float32Array([1.6, -1.6]);
  const back = decodeWav(encodeWav(data, 48000, 'float32'));
  assert.ok(Math.abs(back.data[0] - 1.6) < 1e-7);
  assert.ok(Math.abs(back.data[1] + 1.6) < 1e-7);
});

test('截断的 WAV 抛出友好错误而非原生 RangeError', () => {
  const full = encodeWav(new Float32Array(100).fill(0.5), 48000, 'pcm16');
  const truncated = full.slice(0, full.byteLength - 40); // 砍掉 data 尾部
  assert.throws(() => decodeWav(truncated), /截断/);
});
