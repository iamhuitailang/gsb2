/* 内置三份检测表样例：普通纸 / 织物 / 透明膜。
 * 透明膜样例包含两层规则联动：电晕处理 → 电晕值 → 高附着要求 → 附着力等级。 */
const BUILTIN_SAMPLES = (() => {
  const paper = {
    id: 'paper',
    name: '普通纸印刷质检表',
    fields: [
      { key: 'grammage', label: '纸张克重', type: 'number', unit: 'g/m²', requiredMode: 'always' },
      { key: 'whiteness', label: '白度', type: 'number', unit: '%', requiredMode: 'optional' },
      { key: 'deltaE', label: '印刷色差 ΔE', type: 'number', requiredMode: 'always' },
      { key: 'surface', label: '表面处理', type: 'select', options: ['无', '覆膜', '上光'], requiredMode: 'always' },
      { key: 'lamType', label: '覆膜类型', type: 'select', options: ['亮膜', '哑膜'], visibleWhen: 'p_lam', requiredMode: 'condition', requiredWhen: 'p_lam' },
      { key: 'passed', label: '是否合格', type: 'boolean', requiredMode: 'always' },
    ],
    conditions: [
      { id: 'p_lam', name: '覆膜工艺', combinator: 'all', clauses: [
        { kind: 'field', field: 'surface', op: 'eq', value: '覆膜' },
      ] },
    ],
  };

  const fabric = {
    id: 'fabric',
    name: '织物印刷质检表',
    fields: [
      { key: 'composition', label: '织物成分', type: 'text', requiredMode: 'always' },
      { key: 'density', label: '纱支密度', type: 'text', requiredMode: 'optional' },
      { key: 'colorfast', label: '色牢度等级', type: 'select', options: ['1', '2', '3', '4', '5'], requiredMode: 'always' },
      { key: 'washTest', label: '水洗测试', type: 'boolean', requiredMode: 'optional' },
      { key: 'washDelta', label: '水洗后色差', type: 'number', visibleWhen: 'f_wash', requiredMode: 'condition', requiredWhen: 'f_wash' },
      { key: 'washNote', label: '水洗备注', type: 'text', visibleWhen: 'f_washany', requiredMode: 'optional' },
    ],
    conditions: [
      { id: 'f_wash', name: '需水洗检测', combinator: 'all', clauses: [
        { kind: 'field', field: 'washTest', op: 'truthy' },
      ] },
      { id: 'f_washany', name: '水洗或低色牢', combinator: 'any', clauses: [
        { kind: 'condition', ref: 'f_wash' },
        { kind: 'field', field: 'colorfast', op: 'lte', value: '2' },
      ] },
    ],
  };

  const film = {
    id: 'film',
    name: '透明膜印刷质检表',
    fields: [
      { key: 'material', label: '膜材质', type: 'select', options: ['PET', 'PE', 'PP'], requiredMode: 'always' },
      { key: 'thickness', label: '厚度', type: 'number', unit: 'mm', requiredMode: 'optional' },
      { key: 'transparency', label: '透明度', type: 'number', unit: '%', requiredMode: 'always' },
      { key: 'surface', label: '基材表面处理', type: 'select', options: ['无', '电晕', '涂布'], requiredMode: 'always' },
      { key: 'corona', label: '电晕值', type: 'number', unit: 'mN/m', visibleWhen: 'm_corona', requiredMode: 'condition', requiredWhen: 'm_corona' },
      { key: 'adhesion', label: '附着力等级', type: 'select', options: ['优', '良', '差'], visibleWhen: 'm_highadh', requiredMode: 'condition', requiredWhen: 'm_highadh' },
      { key: 'remark', label: '备注', type: 'text', requiredMode: 'optional' },
    ],
    conditions: [
      { id: 'm_corona', name: '电晕处理', combinator: 'all', clauses: [
        { kind: 'field', field: 'surface', op: 'eq', value: '电晕' },
      ] },
      // 第二层：引用「电晕处理」的结果，再叠加电晕值阈值
      { id: 'm_highadh', name: '高附着要求', combinator: 'all', clauses: [
        { kind: 'condition', ref: 'm_corona' },
        { kind: 'field', field: 'corona', op: 'gte', value: 38 },
      ] },
    ],
  };

  return { paper, fabric, film };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = BUILTIN_SAMPLES;
