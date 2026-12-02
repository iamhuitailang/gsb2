/*
 * data.js — 固定常量与文案（无 DOM、无逻辑）
 * 浏览器挂 window.AB_DATA；Node 下 module.exports，供 core.js / test 复用。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AB_DATA = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 本机持久化键与数据版本
  const STORAGE_KEY = 'ab-cue-listening-test-v1';
  const SCHEMA_VERSION = 1;

  // 固定 8 轮演示：种子写死，任何人、任何时间跑出的轮次计划都完全一致。
  // buildPlan 用该种子洗一副「4 个 A + 4 个 B」的平衡牌堆。
  const FIXED_DEMO_SEED = 20261203;
  const DEMO_ROUNDS = 8;

  // 自定义测试只允许偶数轮：约定 A、B 当 X 的数量严格相等。
  const ROUND_OPTIONS = [8, 10, 12, 16];
  const DEFAULT_ROUNDS = 8;

  const CLIPS = ['A', 'B', 'X'];

  // 答卷/轮次状态
  const SHEET_STATE = {
    ACTIVE: 'active',       // 进行中（还有未处理轮次，且未放弃/锁定）
    FINISHED: 'finished',   // 全部轮次都已答复或跳过，等待复核锁定
    ABANDONED: 'abandoned',// 听者主动中途放弃，已留标记、不可续填
    LOCKED: 'locked'        // 复核人已锁定整张答卷，真实答案揭晓、内容只读
  };

  const ROUND_STATUS = {
    PENDING: 'pending',     // 未答（也未主动跳过）
    ANSWERED: 'answered',  // 已记录判断
    SKIPPED: 'skipped'    // 主动跳过
  };

  const REVIEW_FILTERS = [
    { id: 'all', label: '全部' },
    { id: ROUND_STATUS.ANSWERED, label: '完成' },
    { id: ROUND_STATUS.PENDING, label: '未答' },
    { id: ROUND_STATUS.SKIPPED, label: '主动跳过' }
  ];

  /*
   * A / B 两套提示音的合成定义。
   * 每一轮会先用轮次种子生成同一个动机（音高/节奏），再分别套用两套音色参数：
   *   A = 清亮金属铃（正弦 + 非谐和泛音、极快起音、长余音）
   *   B = 柔和暖音（三角波 + 低通滤波、慢起音、轻微颤音）
   * X 播放时按该轮计划里的 xSide 选择同一套参数，因此 X 与它的来源参考音
   * 由完全相同的纯函数生成，听感严格对应。
   */
  const VERSIONS = {
    A: {
      id: 'A',
      name: 'A 版 · 清亮金属铃',
      tagline: '明亮、带金属泛音的铃声',
      revealDesc:
        'A 版用正弦基频叠加 2.01 / 2.76 / 4.01 倍频的金属泛音，起音只有几毫秒，' +
        '余音自然衰减约 1 秒，整体听感清亮、有颗粒感。',
      color: '#0d9488',
      soft: '#ccfbf1',
      timbre: {
        kind: 'bell',
        attack: 0.004,
        peak: 0.17,
        tail: 1.05,
        partials: [
          { ratio: 1.0, type: 'sine', gain: 1.0 },
          { ratio: 2.005, type: 'sine', gain: 0.30 },
          { ratio: 2.756, type: 'sine', gain: 0.13 },
          { ratio: 4.012, type: 'sine', gain: 0.05 }
        ],
        filter: null,
        vibrato: null
      }
    },
    B: {
      id: 'B',
      name: 'B 版 · 柔和暖音',
      tagline: '偏暗、圆润的三角波暖音',
      revealDesc:
        'B 版以三角波为主体，经过 1700Hz 低通滤掉尖锐高次谐波，起音放缓到约 35 毫秒，' +
        '并带 5.3Hz 的轻微颤音，余音圆润，整体听感柔和、偏暖。',
      color: '#7c3aed',
      soft: '#ede9fe',
      timbre: {
        kind: 'warm',
        attack: 0.035,
        peak: 0.21,
        tail: 0.62,
        oscType: 'triangle',
        partials: null,
        detune: { ratio: 1.004, type: 'sine', gain: 0.42 },
        filter: { type: 'lowpass', freq: 1700, q: 0.6 },
        vibrato: { rate: 5.3, depthHz: 3.0, delay: 0.15 }
      }
    }
  };

  const COPY = {
    appTitle: 'A/B 提示音试听台',
    appSubtitle: '两套程序合成的小提示音 · 逐轮盲听匹配 · 顺序与判断全程留痕',
    protocolHint: '每轮先听 A、B 两个参考音，再听未知音 X；X 与 A 或 B 同源，但揭晓前界面不显示来源。'
  };

  return {
    STORAGE_KEY,
    SCHEMA_VERSION,
    FIXED_DEMO_SEED,
    DEMO_ROUNDS,
    ROUND_OPTIONS,
    DEFAULT_ROUNDS,
    CLIPS,
    SHEET_STATE,
    ROUND_STATUS,
    REVIEW_FILTERS,
    VERSIONS,
    COPY
  };
});
