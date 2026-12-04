/** 三通道颜色，取值 0..255（这里代表颜料在 RGB 三个通道上的反射量） */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** 一种可更换的颜料 */
export interface Pigment {
  id: string;
  name: string;
  /** 颜料自身的三通道色值 */
  color: RGB;
  /** 仓库中可用的最大剂量（离散档：0..maxDose） */
  maxDose: number;
  /** 可用库存份数；实际取用剂量不能超过它 */
  stock: number;
  /** 临时锁定：锁定后该颜料不可参与任何配方（等价于本次不可用） */
  locked: boolean;
  /**
   * 固定已有用料。null 表示不固定、由搜索决定；
   * 数字表示该颜料在每份配方中必须取这个剂量。
   */
  fixedDose: number | null;
}

/** 一份具体配方：每种颜料取多少份（0 表示不用） */
export type Recipe = Record<string, number>;

/** 一只调色盘 */
export interface Palette {
  id: string;
  title: string;
  pigments: Pigment[];
  /** 要匹配的目标颜色集合 */
  targets: TargetColor[];
}

export interface TargetColor {
  id: string;
  name: string;
  color: RGB;
}

/** 一份候选配方及其评估结果 */
export interface RecipeCandidate {
  recipe: Recipe;
  /** 加权平均得到的实际色值（可能带小数） */
  mixed: RGB;
  /** 与目标的三通道差（实际 - 目标） */
  channelDelta: RGB;
  /** 三通道欧氏距离，即与目标的总色差 */
  distance: number;
  /** 总剂量 */
  totalDose: number;
  /** 每种颜料是否在库存内（锁定颜料超量也视为不可行） */
  feasible: boolean;
  /** 不可行原因，按颜料 id 给出，便于展开时展示 */
  shortfalls: Record<string, { needed: number; available: number }>;
  /** 配方的归一化配比签名：等比缩放的配方签名相同 */
  ratioKey: string;
}

export interface TargetResult {
  target: TargetColor;
  /** 容差内的全部候选（含库存不足的），按色差升序 */
  candidates: RecipeCandidate[];
  /** 不同配比类别数（等比缩放只算一类） */
  distinctRatioCount: number;
  /** 容差内是否存在当前库存可配成的配方 */
  hasFeasible: boolean;
}
