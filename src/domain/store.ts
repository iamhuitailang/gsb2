import { facingRotation, solvePoseB, worldEdge } from './geometry';
import { builtinFragments } from './samples';
import type { Candidate } from './seam';
import { FragmentGroups, enumerateCandidates, seamPath } from './seam';
import type {
  ConfirmedSeam,
  FragmentSpec,
  Pose,
  SeamAnalysis,
  SideId,
} from './types';

export interface FragmentState {
  spec: FragmentSpec;
  pose: Pose;
}

export interface Trial {
  aId: string;
  bId: string;
  sideA: SideId;
  sideB: SideId;
  /** 让 B 边正对 A 边所需的 B 旋转（相对于 A 当前旋转） */
  requiredRotation: number;
  /** 依据两片当前实际摆位算出的 offset */
  actualOffset: number;
  /** 当前两片是否已经属于同一整体（回接场景） */
  sameGroup: boolean;
  /** 全部整数错位摆法 */
  candidates: Candidate[];
  /** 实际 offset 下的逐点核对 */
  analysis: SeamAnalysis;
  /** 同组回接时，两片之间已有的接缝路径 */
  path?: { fragments: string[]; seams: ConfirmedSeam[] };
  /** 同组回接时，旋转是否能对上（边是否真的面对面） */
  rotationMatches: boolean;
}

export interface AppState {
  fragments: FragmentState[];
  seams: ConfirmedSeam[];
  selectedId: string | null;
  trial: Trial | null;
  /** 确认时的提示信息（含被阻断的原因） */
  notice: string | null;
}

type Listener = (state: AppState) => void;

const INITIAL_SPACING = 26;

function scatterPoses(fragments: FragmentSpec[]): Map<string, Pose> {
  const poses = new Map<string, Pose>();
  let x = 2;
  const y = 2;
  for (const f of fragments) {
    poses.set(f.id, { originX: x, originY: y, rotation: 0 });
    x += f.width + INITIAL_SPACING;
  }
  return poses;
}

export function createStore() {
  const specs = builtinFragments();
  let state: AppState = {
    fragments: specs.map((spec) => ({ spec, pose: scatterPoses(specs).get(spec.id)! })),
    seams: [],
    selectedId: null,
    trial: null,
    notice: null,
  };
  const listeners = new Set<Listener>();
  let seamSeq = 1;

  function emit(): void {
    listeners.forEach((l) => l(state));
  }

  function get(id: string): FragmentState {
    const f = state.fragments.find((x) => x.spec.id === id);
    if (!f) throw new Error(`找不到残片 ${id}`);
    return f;
  }

  function groups(): FragmentGroups {
    return FragmentGroups.fromSeams(
      state.fragments.map((f) => f.spec),
      state.seams,
    );
  }

  function subscribe(l: Listener): () => void {
    listeners.add(l);
    l(state);
    return () => listeners.delete(l);
  }

  function getState(): AppState {
    return state;
  }

  function setNotice(msg: string | null): void {
    state = { ...state, notice: msg };
    emit();
  }

  function select(id: string | null): void {
    state = { ...state, selectedId: id };
    emit();
  }

  /** 拖动：与已确认接缝相连的整片整体一起平移，保持各自相对摆位 */
  function move(id: string, dx: number, dy: number): void {
    const g = groups();
    const root = g.find(id);
    const moving = new Set(g.members(root));
    state = {
      ...state,
      fragments: state.fragments.map((f) =>
        moving.has(f.spec.id)
          ? { ...f, pose: { ...f.pose, originX: f.pose.originX + dx, originY: f.pose.originY + dy } }
          : f,
      ),
    };
    if (state.trial && moving.has(state.trial.bId)) {
      state = { ...state, trial: buildTrial(state.trial.aId, state.trial.bId, state.trial.sideA, state.trial.sideB) };
    }
    emit();
  }

  /** 旋转：允许把残片转向（同组旋转会改变已确认接缝，故只允许单片旋转） */
  function rotate(id: string, delta: 1 | -1): void {
    if (state.seams.some((s) => s.fragmentA === id || s.fragmentB === id)) {
      setNotice(`「${get(id).spec.label}」已属于确认过的整体，不能单独转向；请先拆掉相关接缝`);
      return;
    }
    state = {
      ...state,
      fragments: state.fragments.map((f) =>
        f.spec.id === id ? { ...f, pose: { ...f.pose, rotation: (f.pose.rotation + delta + 4) % 4 } } : f,
      ),
    };
    if (state.trial && (state.trial.aId === id || state.trial.bId === id)) {
      state = { ...state, trial: buildTrial(state.trial.aId, state.trial.bId, state.trial.sideA, state.trial.sideB) };
    }
    emit();
  }

  /** 按两片当前摆位，计算 A 边头到 B 边头沿接缝方向的实际格数 offset */
  function actualOffset(aId: string, bId: string, sideA: SideId, sideB: SideId): number {
    const a = get(aId);
    const b = get(bId);
    const ea = worldEdge(sideA, a.spec.width, a.spec.height, a.pose, a.spec.edges[sideA].length);
    const eb = worldEdge(sideB, b.spec.width, b.spec.height, b.pose, b.spec.edges[sideB].length);
    const dx = eb.head.x - ea.head.x;
    const dy = eb.head.y - ea.head.y;
    // analyzeSeam 中 B 边记号 p 落到接缝坐标 p+offset，offset 即 B 头沿 B 切向的位移；
    // 面对面时两切向相反，沿 A 切向投影会得到相反数
    return Math.round(dx * eb.tangent.x + dy * eb.tangent.y);
  }

  function buildTrial(aId: string, bId: string, sideA: SideId, sideB: SideId): Trial {
    const a = get(aId);
    const b = get(bId);
    const requiredRotation = facingRotation(
      sideA,
      sideB,
      a.spec.width,
      a.spec.height,
      b.spec.width,
      b.spec.height,
      a.pose.rotation,
    );
    const g = groups();
    const sameGroup = g.sameGroup(aId, bId);
    const candidates = enumerateCandidates(
      a.spec.edges[sideA],
      b.spec.edges[sideB],
      sideA,
      sideB,
      requiredRotation,
    );
    const offset = actualOffset(aId, bId, sideA, sideB);
    const base = candidates.find((c) => c.offset === offset);
    const analysis =
      base ?? {
        ...candidates[0],
        offset,
        points: [],
        alignedCount: 0,
        contradictionCount: 0,
        unknownCount: 0,
        uncoveredA: a.spec.edges[sideA].length,
        uncoveredB: b.spec.edges[sideB].length,
        viable: false,
        hasAlignment: false,
      };
    const path = sameGroup ? seamPath(state.seams, aId, bId) : undefined;
    const eb = worldEdge(sideB, b.spec.width, b.spec.height, b.pose, b.spec.edges[sideB].length);
    const ea = worldEdge(sideA, a.spec.width, a.spec.height, a.pose, a.spec.edges[sideA].length);
    const rotationMatches =
      eb.normal.x === -ea.normal.x &&
      eb.normal.y === -ea.normal.y &&
      eb.tangent.x === -ea.tangent.x &&
      eb.tangent.y === -ea.tangent.y;
    return {
      aId,
      bId,
      sideA,
      sideB,
      requiredRotation,
      actualOffset: offset,
      sameGroup,
      candidates,
      analysis,
      path,
      rotationMatches,
    };
  }

  /** 开始试接：选择两片和各自的边 */
  function startTrial(aId: string, bId: string, sideA: SideId, sideB: SideId): void {
    if (aId === bId) {
      setNotice('请选择两片不同的残片');
      return;
    }
    state = { ...state, trial: buildTrial(aId, bId, sideA, sideB), notice: null };
    emit();
  }

  function clearTrial(): void {
    state = { ...state, trial: null };
    emit();
  }

  /** 采用某个候选摆法：把 B 旋转并平移到贴合位置（同组整体无法重摆，只做预演） */
  function applyCandidate(candidate: Candidate): void {
    const t = state.trial;
    if (!t) return;
    if (t.sameGroup) {
      setNotice('两片已属于同一整体，摆位被已确认接缝锁定；候选摆法仅供查看，不能直接套用');
      return;
    }
    const a = get(t.aId);
    const poseB = solvePoseB(
      a.pose,
      a.spec.width,
      a.spec.height,
      t.sideA,
      get(t.bId).spec.width,
      get(t.bId).spec.height,
      t.sideB,
      candidate.rotationB - a.pose.rotation,
      candidate.offset,
    );
    state = {
      ...state,
      fragments: state.fragments.map((f) => (f.spec.id === t.bId ? { ...f, pose: poseB } : f)),
      trial: buildTrial(t.aId, t.bId, t.sideA, t.sideB),
      notice: null,
    };
    emit();
  }

  /** 确认当前试接为一条接缝 */
  function confirmSeam(): void {
    const t = state.trial;
    if (!t) return;
    if (!t.rotationMatches) {
      setNotice('接缝被阻断：两片的边没有面对面（朝向不一致），请先把残片转向');
      return;
    }
    if (t.sameGroup) {
      const pathText = t.path
        ? `已有路径：${t.path.fragments.map((id) => get(id).spec.label).join(' → ')}（${t.path.seams.length} 条已确认接缝）`
        : '';
      const viable = t.candidates.filter((c) => c.viable && c.hasAlignment);
      const nearest = viable.sort((x, y) => Math.abs(x.offset - t.actualOffset) - Math.abs(y.offset - t.actualOffset))[0];
      const gap = nearest ? Math.abs(nearest.offset - t.actualOffset) : null;
      setNotice(
        `回接被阻断：两片已经通过 ${t.path?.seams.length ?? 0} 条接缝连成整体，` +
          `当前边头错开 ${t.actualOffset} 格、${t.analysis.contradictionCount} 处间距矛盾。` +
          (gap !== null ? `最近的无矛盾摆法还差 ${gap} 格。` : '不存在无矛盾的摆法。') +
          pathText,
      );
      return;
    }
    if (!t.analysis.viable) {
      setNotice(`不能确认：接缝上有 ${t.analysis.contradictionCount} 处间距矛盾，请换一个摆法`);
      return;
    }
    if (!t.analysis.hasAlignment) {
      setNotice('不能确认：没有任何记号真正对齐（全是未知/悬空），无法证明这两段能接在一起');
      return;
    }
    const seam: ConfirmedSeam = {
      id: `seam-${seamSeq++}`,
      fragmentA: t.aId,
      fragmentB: t.bId,
      sideA: t.sideA,
      sideB: t.sideB,
      offset: t.actualOffset,
      rotationB: t.requiredRotation,
      alignedCount: t.analysis.alignedCount,
    };
    state = { ...state, seams: [...state.seams, seam], trial: null, notice: `已确认接缝：${get(t.aId).spec.label} ↔ ${get(t.bId).spec.label}` };
    emit();
  }

  /** 拆掉一条接缝；同整体上的其他接缝原样保留 */
  function removeSeam(seamId: string): void {
    const seam = state.seams.find((s) => s.id === seamId);
    if (!seam) return;
    state = {
      ...state,
      seams: state.seams.filter((s) => s.id !== seamId),
      trial: null,
      notice: `已拆除接缝 ${get(seam.fragmentA).spec.label} ↔ ${get(seam.fragmentB).spec.label}，其他已确认接缝未改动`,
    };
    emit();
  }

  /**
   * 载入固定样例：甲-乙、乙-丙两条接缝各自记号全对齐，直接确认；
   * 随后打开甲 E → 丙 W 的回接试接，末端差两格。
   * 摆位全部由 solvePoseB 从接缝参数推导，保证已确认接缝在几何上真实贴合。
   */
  function loadPreset(): void {
    const fresh = builtinFragments();
    const spec = Object.fromEntries(fresh.map((f) => [f.id, f]));
    const jiaPose: Pose = { originX: 6, originY: 10, rotation: 0 };
    // seam1：乙 W 贴甲 E，错位 -1 格
    const yiPose = solvePoseB(
      jiaPose,
      spec.jia.width,
      spec.jia.height,
      'E',
      spec.yi.width,
      spec.yi.height,
      'W',
      0,
      -1,
    );
    // seam2：丙 N 贴乙 S，错位 0 格（乙 S [0,2] 与丙 N [0,2] 全对齐）
    const bingPose = solvePoseB(
      yiPose,
      spec.yi.width,
      spec.yi.height,
      'S',
      spec.bing.width,
      spec.bing.height,
      'N',
      0,
      0,
    );
    const poseMap: Record<string, Pose> = {
      jia: jiaPose,
      yi: yiPose,
      bing: bingPose,
      ding: { originX: 4, originY: 30, rotation: 0 },
      wu: { originX: 18, originY: 30, rotation: 0 },
    };
    seamSeq = 3;
    state = {
      fragments: fresh.map((f) => ({ spec: f, pose: poseMap[f.id] })),
      seams: [
        {
          id: 'seam-1',
          fragmentA: 'jia',
          fragmentB: 'yi',
          sideA: 'E',
          sideB: 'W',
          offset: -1,
          rotationB: 0,
          alignedCount: 1,
        },
        {
          id: 'seam-2',
          fragmentA: 'yi',
          fragmentB: 'bing',
          sideA: 'S',
          sideB: 'N',
          offset: 0,
          rotationB: 0,
          alignedCount: 2,
        },
      ],
      selectedId: null,
      trial: null,
      notice: null,
    };
    state = { ...state, trial: buildTrial('jia', 'bing', 'E', 'W') };
    emit();
  }

  function reset(): void {
    const fresh = builtinFragments();
    seamSeq = 1;
    state = {
      fragments: fresh.map((spec) => ({ spec, pose: scatterPoses(fresh).get(spec.id)! })),
      seams: [],
      selectedId: null,
      trial: null,
      notice: null,
    };
    emit();
  }

  return {
    subscribe,
    getState,
    select,
    move,
    rotate,
    startTrial,
    clearTrial,
    applyCandidate,
    confirmSeam,
    removeSeam,
    loadPreset,
    reset,
    setNotice,
  };
}

export type Store = ReturnType<typeof createStore>;
