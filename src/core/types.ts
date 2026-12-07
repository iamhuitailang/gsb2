/**
 * 领域模型：纸偶提线走位图
 *
 * 编号不变性约定（全局最重要的规则）：
 * - string.number 是绳自身的属性，创建时分配，永不随杆位、挂点、视角变化而改变。
 * - 所有元素（挂点、杆位、环、绳）都用稳定 id 关联；任何渲染/命中测试都先拿 id，
 *   再由 id 反查编号，绝不由屏幕上的相邻顺序反推编号。
 *
 * 坐标系约定：
 * - 所有几何数据只存「后台视角」坐标：x 向右 = 提线人的左手方向；y 向下。
 * - 前台（观众视角）= 关于纵轴镜像：front.x = -back.x，front.y = back.y。
 *   因此后台左边的杆位，在前台必然出现在观众右侧 —— 编号仍是同一个。
 */

export type ViewSide = 'back' | 'front';

/** 挂点：纸偶身上的固定位置（左手、右手、膝部等） */
export interface Attachment {
  id: string;
  label: string;
  /** 肢体分组，用于渲染小偶图形 */
  part: 'head' | 'body' | 'arm' | 'leg';
  /** 观众视角的左右（镜像后不变的语义），left = 观众左手侧 */
  audienceSide: 'left' | 'right' | 'center';
  /** 后台视角坐标（单位 cm，仅作图与测距用） */
  x: number;
  y: number;
}

/** 提线杆上的绳位，按 index 从提线人左手到右手排列 */
export interface BarSlot {
  id: string;
  /** 固定的物理排列序号（0 起），与绳号无关；换绳不改 index */
  index: number;
  x: number;
  y: number;
}

/** 转向环：绳身上的实体节点。绳经过环 ≠ 两根绳交叉 */
export interface GuideRing {
  id: string;
  x: number;
  y: number;
}

/**
 * 绳（线）。一根绳 = 一个稳定编号 + 一条从杆位到挂点的路径。
 * route 中的 ringId 表示该绳在对应位置绕过转向环；交叉不在数据里建模，
 * 交叉由 geometry.findCrossings 从几何上计算，保证交叉不会被当成连接。
 */
export interface StringDef {
  id: string;
  /** 绳号：创建时分配，全局唯一，永不重排、永不随视角变化 */
  number: number;
  fromSlotId: string;
  toAttachmentId: string;
  /** 路径节点：空数组 = 直线；引用环时必须是 guideRings 中存在的 id */
  route: { ringId: string }[];
  active: boolean;
}

/**
 * 换线残影：绳改接到新挂点后，旧挂点上保留的可读提示。
 * 残影只做提示，不参与任何动作引用与命中测试。
 */
export interface ReassignGhost {
  id: string;
  stringId: string;
  stringNumber: number;
  oldAttachmentId: string;
  newAttachmentId: string;
  note: string;
}

/** 固定时刻的线长调整：某动作在 t 秒时，每根绳应有的线长（cm） */
export interface Keyframe {
  t: number;
  /** stringId -> 线长 cm（绝对长度，不用差值，避免换线后累计误差） */
  lengths: Record<string, number>;
}

/** 一套动作（走位） */
export interface ActDef {
  id: string;
  name: string;
  description: string;
  keyframes: Keyframe[];
}

/** 完整图纸数据 */
export interface BoardData {
  puppetName: string;
  attachments: Attachment[];
  barSlots: BarSlot[];
  guideRings: GuideRing[];
  strings: StringDef[];
  ghosts: ReassignGhost[];
  acts: ActDef[];
}

/** 视角参数：平移（屏幕像素）+ 等比缩放，两个视角各自独立但变换形式一致 */
export interface ViewTransform {
  scale: number;
  tx: number;
  ty: number;
}

/** 几何点 */
export interface Pt {
  x: number;
  y: number;
}

/** 一次交叉（仅几何关系，两根绳并未连接） */
export interface Crossing {
  stringA: string;
  stringB: string;
  at: Pt;
}
