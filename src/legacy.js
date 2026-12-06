/* 旧版布局预设导入：兼容 v0 风格的布局描述，尽量恢复可识别材料，
   无法识别的材料以名称列表形式返回给调用方提示用户。 */
window.Legacy = (function () {
  /* 旧版材料标识 -> 新材料 id 的别名表 */
  const MATERIAL_ALIASES = {
    prd: "mat-prd",
    req: "mat-prd",
    "需求文档": "mat-prd",
    tech: "mat-tech",
    arch: "mat-tech",
    "技术方案": "mat-tech",
    qa: "mat-qa",
    test: "mat-qa",
    "测试方案": "mat-qa",
    sec: "mat-sec",
    security: "mat-sec",
    "安全清单": "mat-sec",
    ops: "mat-ops",
    deploy: "mat-ops",
    "运维方案": "mat-ops"
  };

  function resolveMaterial(ref) {
    if (!ref) return { ok: false, name: "(空引用)" };
    const id = typeof ref === "string" ? ref : ref.id || ref.key || ref.materialId;
    const name = typeof ref === "object" ? ref.name || ref.title || id : id;
    if (MATERIAL_MAP[id]) return { ok: true, id };
    const aliased = MATERIAL_ALIASES[id];
    if (aliased && MATERIAL_MAP[aliased]) return { ok: true, id: aliased };
    return { ok: false, name: name || id };
  }

  function leafFromLegacy(item) {
    const resolved = resolveMaterial(item.doc || item.material || item);
    if (!resolved.ok) return { leaf: null, missing: resolved.name };
    const leaf = Tree.createLeaf(resolved.id);
    const pos = item.position || item.scroll || {};
    leaf.scrollTop = Number(pos.scrollTop) || 0;
    leaf.sectionId = pos.sectionId || item.section || null;
    return { leaf, missing: null };
  }

  /* 递归把旧版节点转为新树。旧版结构形如：
     { type: "split", dir: "horizontal"|"vertical", ratio, parts: [ ... ] } */
  function convertNode(node, missing) {
    if (!node || typeof node !== "object") return null;
    const kind = node.type || node.kind;
    if (kind === "split" || Array.isArray(node.parts || node.children)) {
      const rawParts = node.parts || node.children || [];
      const converted = rawParts.map(p => convertNode(p, missing)).filter(Boolean);
      if (converted.length === 1) return converted[0];
      if (converted.length === 0) return null;
      const dir = node.dir || node.direction || "horizontal";
      const direction = dir === "vertical" || dir === "col" ? "col" : "row";
      const split = Tree.createSplit(direction, converted.slice(0, 2));
      if (converted.length > 2) {
        // 旧版允许多分，超出部分继续向右嵌套
        let cur = split;
        for (let i = 2; i < converted.length; i++) {
          const next = Tree.createSplit(direction, [cur, converted[i]]);
          cur = next;
        }
        return cur;
      }
      split.ratio = typeof node.ratio === "number" ? node.ratio : 0.5;
      return split;
    }
    // leaf
    const { leaf, missing: missingName } = leafFromLegacy(node);
    if (!leaf) {
      missing.push(missingName);
      return null;
    }
    return leaf;
  }

  /* 入口：解析预设 JSON 对象，返回 { root, missing } */
  function importPreset(preset) {
    const missing = [];
    let layout = preset.layout || preset.tree || preset;
    let root = convertNode(layout, missing);
    if (!root) {
      // 兜底：旧版可能只是一个平铺窗格数组
      const panes = preset.panes || preset.docs || [];
      const leaves = panes
        .map(p => leafFromLegacy(p))
        .filter(r => {
          if (!r.leaf) missing.push(r.missing);
          return r.leaf;
        })
        .map(r => r.leaf);
      if (leaves.length === 0) return { root: null, missing };
      root = leaves.length === 1 ? leaves[0] : Tree.createSplit("row", leaves.slice(0, 2));
      if (leaves.length > 2) {
        let cur = root;
        for (let i = 2; i < leaves.length; i++) {
          cur = Tree.createSplit("row", [cur, leaves[i]]);
        }
        root = cur;
      }
    }
    return { root, missing };
  }

  /* 供「导入」按钮读取文件后的字符串解析 */
  function parsePresetText(text) {
    const data = JSON.parse(text);
    return importPreset(data);
  }

  return { importPreset, parsePresetText, MATERIAL_ALIASES };
})();
