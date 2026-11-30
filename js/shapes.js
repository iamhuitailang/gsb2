/*
 * shapes.js —— 符号嘴型定义
 *
 * 二维纸片小人的嘴用四个连续参数描述，便于在相邻嘴型间做平滑过渡：
 *   open  张嘴程度 0..1（0 = 闭嘴）
 *   width 横向宽度 0..1（咧嘴越大越宽）
 *   round 拢圆程度 0..1（圆唇元音）
 *   bite  咬唇程度 0..1（f / v 类唇齿音）
 *
 * 7 种符号嘴型 A–G 只是这些参数的预设档位。
 */
(function () {
  const LS = (globalThis.LS = globalThis.LS || {});

  const VISEMES = {
    A: { key: "A", label: "闭嘴", open: 0.0, width: 0.55, round: 0.0, bite: 0.0, color: "#9e978a" },
    B: { key: "B", label: "微开", open: 0.18, width: 0.5, round: 0.0, bite: 0.0, color: "#7aa6c2" },
    C: { key: "C", label: "中开", open: 0.42, width: 0.45, round: 0.0, bite: 0.0, color: "#5b8def" },
    D: { key: "D", label: "大开", open: 0.78, width: 0.42, round: 0.0, bite: 0.0, color: "#8a5fd1" },
    E: { key: "E", label: "咧嘴", open: 0.22, width: 0.85, round: 0.0, bite: 0.0, color: "#3f9d6b" },
    F: { key: "F", label: "拢圆", open: 0.45, width: 0.2, round: 0.85, bite: 0.0, color: "#d98a2b" },
    G: { key: "G", label: "咬唇", open: 0.08, width: 0.5, round: 0.0, bite: 0.7, color: "#c2452d" },
  };

  // 常见别名，方便导入外部清单时容错
  const ALIASES = {
    a: "A", b: "B", c: "C", d: "D", e: "E", f: "F", g: "G",
    closed: "A", close: "A", sil: "A", silence: "A", x: "A",
    slight: "B", small: "B",
    mid: "C", medium: "C",
    wide: "D", open: "D", big: "D",
    smile: "E", grin: "E", ee: "E",
    round: "F", oo: "F", kiss: "F",
    bite: "G", lipbite: "G", fv: "G",
  };

  const KEYS = Object.keys(VISEMES);

  function normalizeViseme(input) {
    if (input == null) return null;
    const s = String(input).trim().toLowerCase();
    if (VISEMES[s.toUpperCase()]) return s.toUpperCase();
    return ALIASES[s] || null;
  }

  function mouthParams(key) {
    const v = VISEMES[key] || VISEMES.A;
    return { open: v.open, width: v.width, round: v.round, bite: v.bite };
  }

  function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  // 缓动：过渡起止更柔和，避免嘴型切换时的机械感
  function easeInOutQuad(t) {
    t = clamp01(t);
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  function lerpMouth(p, q, t) {
    return {
      open: lerp(p.open, q.open, t),
      width: lerp(p.width, q.width, t),
      round: lerp(p.round, q.round, t),
      bite: lerp(p.bite, q.bite, t),
    };
  }

  // 给定两个嘴型与已缓动的混合比，得到当前嘴部参数
  function blendMouth(keyA, keyB, easedT) {
    return lerpMouth(mouthParams(keyA), mouthParams(keyB), clamp01(easedT));
  }

  LS.shapes = { VISEMES, KEYS, normalizeViseme, mouthParams, lerp, clamp01, easeInOutQuad, lerpMouth, blendMouth };
})();
