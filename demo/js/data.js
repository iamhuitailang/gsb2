/*
 * data.js —— 固定规则生成的设备 / 分项数据
 *
 * 全部数据由种子决定：同一种子 + 同一设备数，刷新后生成结果完全一致。
 * 每条设备、每个分项都有稳定身份 id，与它在数组中的位置无关，
 * 排序和筛选后仍可用 id 找回原记录。
 */
(function () {
  'use strict';

  const STATUS_LIST = [
    { key: 'normal', label: '正常' },
    { key: 'warning', label: '关注' },
    { key: 'fault', label: '异常' },
    { key: 'pending', label: '待检' },
  ];

  const REGIONS = ['东区', '西区', '南区', '北区', '中区'];

  const CHECK_TEMPLATES = [
    '油位检查', '绝缘电阻', '接线端子紧固', '冷却风扇运转',
    '压力表示值', '密封圈老化', '接地连续性', '运行噪声记录',
    '滤芯压差', '振动值测量', '温升记录', '控制回路校验',
  ];

  /** mulberry32：可种子化的伪随机数发生器 */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pad(n, width) {
    return String(n).padStart(width, '0');
  }

  /**
   * 生成数据集
   * @param {number} deviceCount 设备数
   * @param {number} seed 随机种子
   * @returns {{devices: Array, items: Array, rankOf: Map<string, number>, count: number}}
   */
  function generate(deviceCount, seed) {
    const rand = mulberry32(seed);
    const devices = [];
    const items = [];
    // rankOf：记录在“原始全集顺序”中的全局序号，记录被移走时用它找最近邻
    const rankOf = new Map();
    let rank = 0;

    for (let i = 0; i < deviceCount; i++) {
      const id = 'D-' + pad(i + 1, 4);
      const region = REGIONS[Math.floor(rand() * REGIONS.length)];
      const status = STATUS_LIST[Math.floor(rand() * STATUS_LIST.length)].key;
      const device = {
        kind: 'device',
        id,
        name: region + '机组 ' + id,
        status,
        items: [],
      };

      rankOf.set(id, rank++);
      const itemCount = 4 + Math.floor(rand() * 9); // 4~12 个分项
      for (let j = 0; j < itemCount; j++) {
        const itemId = id + '-C' + pad(j + 1, 2);
        const tpl = CHECK_TEMPLATES[Math.floor(rand() * CHECK_TEMPLATES.length)];
        const item = {
          kind: 'item',
          id: itemId,
          deviceId: id,
          name: tpl + '（' + pad(j + 1, 2) + '）',
          status: STATUS_LIST[Math.floor(rand() * STATUS_LIST.length)].key,
          note: '',
        };
        device.items.push(item);
        items.push(item);
        rankOf.set(itemId, rank++);
      }
      devices.push(device);
    }

    return { devices, items, rankOf, count: rank };
  }

  window.DemoData = { generate, STATUS_LIST, CHECK_TEMPLATES };
})();
