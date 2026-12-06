// 单位系统：模型内部坐标固定为 mm，所有显示/标注/导出都经同一套换算
// 对应需求 5：单位切换后长度、面积标注与导出使用同一单位

export const UNITS = {
  mm: { label: '毫米 mm', lengthFactor: 1, areaFactor: 1, precision: 2 },
  cm: { label: '厘米 cm', lengthFactor: 0.1, areaFactor: 0.01, precision: 3 },
  m: { label: '米 m', lengthFactor: 0.001, areaFactor: 1e-6, precision: 5 },
  in: { label: '英寸 in', lengthFactor: 1 / 25.4, areaFactor: 1 / (25.4 * 25.4), precision: 4 },
};

export const DEFAULT_UNIT = 'mm';

export function convertLength(valueMm, unit) {
  return valueMm * UNITS[unit].lengthFactor;
}

export function convertArea(valueMm2, unit) {
  return valueMm2 * UNITS[unit].areaFactor;
}

export function formatLength(valueMm, unit) {
  if (valueMm === null || valueMm === undefined) return '—';
  return convertLength(valueMm, unit).toFixed(UNITS[unit].precision);
}

export function formatArea(valueMm2, unit) {
  if (valueMm2 === null || valueMm2 === undefined) return '—';
  return convertArea(valueMm2, unit).toFixed(UNITS[unit].precision);
}

export function unitLabel(unit) {
  return UNITS[unit].label;
}

// 面积单位的文字标注（长度单位平方）
export function areaUnitText(unit) {
  return unit + '²';
}
