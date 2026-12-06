/*
 * 两张内置四键码表。
 * entries: { code: 数字串, chars: 候选字数组 }
 * 同码多候选直接放在 chars 里；短码与长码开头相同由引擎的前缀树处理。
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else global.KbTables = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const TABLES = [
    {
      id: 'jia',
      name: '甲表',
      entries: [
        { code: '1', chars: ['东'] },
        { code: '11', chars: ['冻', '栋'] },
        { code: '12', chars: ['冬', '咚'] },
        { code: '123', chars: ['懂'] },
        { code: '2', chars: ['北'] },
        { code: '21', chars: ['背'] },
        { code: '3', chars: ['南'] },
        { code: '34', chars: ['楠'] },
        { code: '4', chars: ['西'] },
        { code: '43', chars: ['夕'] },
        { code: '432', chars: ['汐'] }
      ]
    },
    {
      id: 'yi',
      name: '乙表',
      entries: [
        { code: '1', chars: ['春'] },
        { code: '12', chars: ['夏'] },
        { code: '123', chars: ['秋', '楸'] },
        { code: '2', chars: ['冬'] },
        { code: '3', chars: ['山'] },
        { code: '31', chars: ['杉'] },
        { code: '4', chars: ['海'] },
        { code: '41', chars: ['嗨'] }
      ]
    }
  ];

  return { TABLES };
});
