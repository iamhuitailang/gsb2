/** 领域模型：纸样、文本段、裁线组、格子与碎片。 */
import { Pt, Seg } from '../geometry/primitives';

export type ReadingEnd = 'start' | 'end';

export interface PaperSpec {
  width: number;
  height: number;
  /** 格子边长（像素单位，与纸样同坐标系）。 */
  cellSize: number;
}

export interface TextSegment {
  id: string;
  /** 文本，每个字符占一个格子。 */
  text: string;
  /** 首格左上角坐标，横写时从左向右排列。 */
  origin: Pt;
  /** 每格边长；缺省用纸样 cellSize。 */
  cellSize?: number;
  /**
   * 阅读端：start = 从段首读（左→右），end = 从段尾读（右→左）。
   * 碎片编号与接续检查都按该方向排序。
   */
  readingEnd: ReadingEnd;
}

export interface CutGroup {
  id: string;
  label: string;
  segments: Seg[];
}

export interface CellInfo {
  segmentId: string;
  /** 段内序号，0 起，按书写方向（左→右）。 */
  index: number;
  char: string;
  /** 格矩形左上角。 */
  x: number;
  y: number;
  size: number;
  /** 与裁线相碰（含贴着）→ 存疑。 */
  doubtful: boolean;
}

export interface FragmentContent {
  segmentId: string;
  /** 该片在该段中的顺序号，1 起，按段的阅读端排。 */
  ordinal: number;
  /** 该段在此片中的格子，按阅读顺序。 */
  cells: CellInfo[];
}

export interface Transform {
  dx: number;
  dy: number;
  flipH: boolean;
  flipV: boolean;
}

export interface Fragment {
  id: string;
  /** 原纸坐标下的多边形（逆时针）。 */
  polygon: Pt[];
  /** 多边形质心，用于身份匹配与变换基准。 */
  centroid: Pt;
  /** 该片包含的格子签名（segmentId:index），重裁后用于继承身份。 */
  cellSignature: string[];
  contents: FragmentContent[];
  transform: Transform;
}

export interface SequenceIssue {
  level: 'error' | 'warn';
  kind: 'duplicate' | 'gap' | 'order' | 'empty';
  segmentId: string;
  message: string;
  /** 关联的接续条目下标。 */
  entryIndices: number[];
}

export interface SequenceEntry {
  fragmentId: string;
  segmentId: string;
  ordinal: number;
}

export interface PaperDocument {
  paper: PaperSpec;
  segments: TextSegment[];
  cutGroups: CutGroup[];
  fragments: Fragment[];
  /** 手工接续顺序。 */
  sequence: SequenceEntry[];
}

export const identityTransform = (): Transform => ({ dx: 0, dy: 0, flipH: false, flipV: false });

export const cellKey = (segmentId: string, index: number): string => `${segmentId}:${index}`;
