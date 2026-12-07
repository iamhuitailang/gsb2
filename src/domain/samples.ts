import type { EdgeSpec, FragmentSpec } from './types';

function edge(length: number, marks: number[], gaps: { from: number; to: number }[] = []): EdgeSpec {
  const sortedMarks = [...new Set(marks)].sort((a, b) => a - b);
  for (const m of sortedMarks) {
    if (!Number.isInteger(m) || m < 0 || m >= length) {
      throw new Error(`记号位置 ${m} 超出边长 ${length}`);
    }
    if (gaps.some((g) => m >= g.from && m < g.to)) {
      throw new Error(`记号位置 ${m} 落在缺口内，缺口意味着该处记号无法辨识，不能同时声明记号`);
    }
  }
  for (const g of gaps) {
    if (g.from < 0 || g.to > length || g.from >= g.to) {
      throw new Error(`缺口区间 [${g.from}, ${g.to}) 非法`);
    }
  }
  return { length, marks: sortedMarks, gaps: gaps.map((g) => ({ ...g })) };
}

/**
 * 五张内置残片。
 *
 * 固定样例（甲/乙/丙）：
 *  - 甲 E 与 乙 W 单独试接：边头错位 -1 格时记号对齐、无矛盾
 *  - 乙 S 与 丙 N 单独试接：错位 0 格时记号 [0,2] 全对齐
 *  - 两段都确认后，丙 W 回接甲 E：几何上边头错开 2 格（闭合 offset=-2），出现间距矛盾，
 *    而唯一带记号对齐的无矛盾摆法在 offset=0，末端差正好两格
 * 丁/戊：丁 E 与 戊 W 存在重复记号，能在多个错位上接，且戊带记号缺口。
 */
export function builtinFragments(): FragmentSpec[] {
  const jia: FragmentSpec = {
    id: 'jia',
    label: '甲',
    width: 8,
    height: 4,
    edges: {
      N: edge(8, [2, 6]),
      // 记号 0：与乙 W 在错位 -1 时对齐，也用于与丙 W 的闭合核对（d=0）
      E: edge(4, [0]),
      S: edge(8, [4]),
      W: edge(4, [1]),
    },
  };
  const yi: FragmentSpec = {
    id: 'yi',
    label: '乙',
    width: 3,
    height: 6,
    edges: {
      N: edge(3, [1]),
      E: edge(6, [0, 2]),
      S: edge(3, [0, 2]),
      // 记号 1 与甲 E 记号 0 在错位 d=-1 时对齐（接缝坐标 1-1=0）
      W: edge(6, [1]),
    },
  };
  const bing: FragmentSpec = {
    id: 'bing',
    label: '丙',
    width: 10,
    height: 3,
    edges: {
      N: edge(10, [0, 2]),
      E: edge(3, [1]),
      S: edge(10, [3, 5]),
      // 边头记号与甲 E 记号在 d=0 对齐；缺口 [2,3) 等把其余错位的“假对齐”变未知，
      // 带对齐的无矛盾摆法只剩 d=0，而样例几何闭合在 d=-2，残差正好两格
      W: edge(3, [0]),
    },
  };
  const ding: FragmentSpec = {
    id: 'ding',
    label: '丁',
    width: 5,
    height: 4,
    edges: {
      N: edge(5, [2]),
      E: edge(4, [1, 3]),
      S: edge(5, [1, 4]),
      W: edge(4, [2], [{ from: 0, to: 1 }]),
    },
  };
  const wu: FragmentSpec = {
    id: 'wu',
    label: '戊',
    width: 5,
    height: 4,
    edges: {
      N: edge(5, [0, 3]),
      E: edge(4, [0, 2], [{ from: 3, to: 4 }]),
      S: edge(5, [2]),
      // 边头第一格缺口：记号缺失，只能当未知
      W: edge(4, [1, 3], [{ from: 0, to: 1 }]),
    },
  };
  return [jia, yi, bing, ding, wu];
}
