/**
 * 分区审核核心逻辑：纯函数，不碰 DOM，浏览器与 Node 测试共用。
 * 状态结构：
 * {
 *   zones, materials,
 *   memberships: { [zoneId]: materialId[] },
 *   records:     { [`${zoneId}__${materialId}`]: { status, annotation, updatedAt } },
 *   suspended:   挂起的旧批注列表,
 *   panes:       左右两栏的视图状态
 * }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ZRCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STATUSES = ['unreviewed', 'pending', 'needs_changes', 'approved', 'rejected'];

  const STATUS_META = {
    unreviewed: { label: '未审核', tone: 'muted' },
    pending: { label: '待审核', tone: 'info' },
    needs_changes: { label: '需修改', tone: 'warn' },
    approved: { label: '已通过', tone: 'ok' },
    rejected: { label: '已驳回', tone: 'bad' },
  };

  // 兼容旧进度文件里可能出现的中文状态名
  const STATUS_ALIASES = {
    未审核: 'unreviewed',
    待审核: 'pending',
    待复核: 'pending',
    需修改: 'needs_changes',
    退回修改: 'needs_changes',
    已通过: 'approved',
    通过: 'approved',
    已驳回: 'rejected',
    驳回: 'rejected',
  };

  const SUSPEND_REASONS = {
    zone_not_found: '旧进度中的分区在当前展览中找不到',
    material_not_found: '材料编号 / 名称无法定位',
    not_in_zone: '该材料当前已不在此分区中',
    bad_status: '审核状态值无法识别',
  };

  function recKey(zoneId, materialId) {
    return zoneId + '__' + materialId;
  }

  function parseRecKey(key) {
    const i = key.indexOf('__');
    return { zoneId: key.slice(0, i), materialId: key.slice(i + 2) };
  }

  function normalizeStatus(raw) {
    if (raw == null) return null;
    const v = String(raw).trim();
    if (STATUSES.includes(v)) return v;
    return STATUS_ALIASES[v] || null;
  }

  function getRecord(state, zoneId, materialId) {
    return state.records[recKey(zoneId, materialId)] || { status: 'unreviewed', annotation: '', updatedAt: null };
  }

  function isMember(state, zoneId, materialId) {
    return (state.memberships[zoneId] || []).includes(materialId);
  }

  function findZone(state, ref) {
    if (!ref) return null;
    const v = String(ref).trim();
    return state.zones.find((z) => z.id === v) || state.zones.find((z) => z.name === v) || null;
  }

  function findMaterial(state, ref) {
    if (!ref) return null;
    const v = String(ref).trim();
    return (
      state.materials.find((m) => m.id === v) ||
      state.materials.find((m) => (m.code || '') === v) ||
      state.materials.find((m) => m.title === v) ||
      null
    );
  }

  function createInitialState(seed) {
    return {
      schemaVersion: 1,
      zones: structuredClone(seed.zones),
      materials: structuredClone(seed.materials),
      memberships: structuredClone(seed.memberships),
      records: structuredClone(seed.records),
      suspended: [],
      importSeq: 0,
      panes: structuredClone(seed.defaultPanes()),
    };
  }

  // ---------- 视图筛选 ----------

  /** 计算某一栏当前可见的材料行（只包含该分区在展材料） */
  function visibleRows(state, pane) {
    const ids = state.memberships[pane.zoneId] || [];
    const q = (pane.filter.q || '').trim().toLowerCase();
    return ids
      .map((materialId) => {
        const material = state.materials.find((m) => m.id === materialId);
        const rec = getRecord(state, pane.zoneId, materialId);
        return { material, materialId, status: rec.status, annotation: rec.annotation, updatedAt: rec.updatedAt };
      })
      .filter((row) => (pane.filter.status === 'all' ? true : row.status === pane.filter.status))
      .filter((row) => {
        if (!q) return true;
        return (
          row.materialId.toLowerCase().includes(q) ||
          (row.material.title || '').toLowerCase().includes(q) ||
          (row.material.type || '').toLowerCase().includes(q)
        );
      });
  }

  /** 当前选中材料是否还在可见列表中；不在则给出应回退到的选中项 */
  function reconcileSelection(state, pane) {
    const rows = visibleRows(state, pane);
    if (rows.some((r) => r.materialId === pane.selectedMaterialId)) {
      return { selectedMaterialId: pane.selectedMaterialId, rows };
    }
    return { selectedMaterialId: rows.length ? rows[0].materialId : null, rows };
  }

  // ---------- 单条编辑 / 分区成员管理 ----------

  function updateRecord(state, zoneId, materialId, patch, now) {
    const next = structuredClone(state);
    const key = recKey(zoneId, materialId);
    const prev = next.records[key] || { status: 'unreviewed', annotation: '', updatedAt: null };
    next.records[key] = {
      status: patch.status != null ? patch.status : prev.status,
      annotation: patch.annotation != null ? patch.annotation : prev.annotation,
      updatedAt: now,
    };
    return next;
  }

  /** 把材料移出分区：记录保留（重新加入时仍可见），但审核计划里会被判为失效项 */
  function removeMembership(state, zoneId, materialId) {
    const next = structuredClone(state);
    next.memberships[zoneId] = (next.memberships[zoneId] || []).filter((id) => id !== materialId);
    next.panes.forEach((p) => {
      p.checked = (p.checked || []).filter((k) => k !== recKey(zoneId, materialId));
      if (p.zoneId === zoneId && p.selectedMaterialId === materialId) p.selectedMaterialId = null;
    });
    return next;
  }

  // ---------- 批量确认 ----------

  /**
   * 汇总勾选的 key，区分合法项与失效项，不做任何修改。
   * 合法项按分区分组，并标明状态是否真的会变化。
   */
  function buildBatchPlan(state, keys) {
    const groups = new Map();
    const invalid = [];
    for (const key of keys) {
      const { zoneId, materialId } = parseRecKey(key);
      const zone = state.zones.find((z) => z.id === zoneId);
      const material = state.materials.find((m) => m.id === materialId);
      if (!zone || !material || !isMember(state, zoneId, materialId)) {
        invalid.push({
          key,
          zoneId,
          zoneName: zone ? zone.name : zoneId,
          materialId,
          materialTitle: material ? material.title : materialId,
          reason: 'removed',
          reasonText: '材料已被移出该分区',
        });
        continue;
      }
      const rec = getRecord(state, zoneId, materialId);
      if (!groups.has(zoneId)) {
        groups.set(zoneId, { zoneId, zoneName: zone.name, items: [] });
      }
      groups.get(zoneId).items.push({
        key,
        materialId,
        materialTitle: material.title,
        currentStatus: rec.status,
        willChange: rec.status !== 'approved',
      });
    }
    const validGroups = [...groups.values()].map((g) => ({
      ...g,
      items: g.items.sort((a, b) => a.materialId.localeCompare(b.materialId)),
    }));
    const validItems = validGroups.flatMap((g) => g.items);
    return {
      validGroups,
      invalid,
      counts: {
        total: keys.length,
        valid: validItems.length,
        changing: validItems.filter((i) => i.willChange).length,
        unchanged: validItems.filter((i) => !i.willChange).length,
        invalid: invalid.length,
      },
    };
  }

  /** 按计划执行：只动合法项，失效项原样保留在提示列表中 */
  function applyBatchPlan(state, plan, now) {
    let next = structuredClone(state);
    const updated = [];
    for (const group of plan.validGroups) {
      for (const item of group.items) {
        const key = recKey(group.zoneId, item.materialId);
        const prev = next.records[key] || { status: 'unreviewed', annotation: '', updatedAt: null };
        next.records[key] = { status: 'approved', annotation: prev.annotation, updatedAt: now };
        updated.push(key);
      }
    }
    return { state: next, updated };
  }

  // ---------- 旧进度导入 ----------

  /**
   * 把各种形态的导入文件归一成条目数组：
   * - 当前导出格式 { schemaVersion, zones: [{ zoneId, items: [...] }] }
   * - 旧格式数组 [{ zoneName/zoneId, materialCode/materialId/title, status, annotation }]
   * - 裸 zones 包装
   */
  function parseImportPayload(raw) {
    let payload = raw;
    if (typeof raw === 'string') {
      try {
        payload = JSON.parse(raw);
      } catch (e) {
        throw new Error('文件不是合法的 JSON：' + e.message);
      }
    }
    const entries = [];
    const pushItem = (zoneRef, item, index) => {
      entries.push({
        index,
        zoneRef: zoneRef != null ? zoneRef : item.zoneId ?? item.zoneName ?? item.zone,
        materialRef: item.materialId ?? item.code ?? item.materialCode ?? item.title ?? item.material,
        status: item.status,
        annotation: item.annotation ?? item.comment ?? item.note,
      });
    };
    if (Array.isArray(payload)) {
      payload.forEach((item, i) => pushItem(item.zoneId ?? item.zoneName ?? item.zone, item, i));
    } else if (payload && Array.isArray(payload.zones)) {
      let i = 0;
      for (const z of payload.zones) {
        const zoneRef = z.zoneId ?? z.id ?? z.name ?? z.zoneName;
        for (const item of z.items || z.materials || []) pushItem(zoneRef, item, i++);
      }
    } else {
      throw new Error('未识别的进度文件结构：需要 zones 数组或条目数组');
    }
    if (!entries.length) throw new Error('文件中没有可导入的审核条目');
    return entries;
  }

  /** 逐条匹配：能定位且仍在分区 → applied；否则挂起并给出原因 */
  function resolveImportEntry(state, entry) {
    const zone = findZone(state, entry.zoneRef);
    if (!zone) return { outcome: 'suspended', reason: 'zone_not_found', reasonText: SUSPEND_REASONS.zone_not_found };
    const material = findMaterial(state, entry.materialRef);
    if (!material) return { outcome: 'suspended', reason: 'material_not_found', reasonText: SUSPEND_REASONS.material_not_found, zoneId: zone.id, zoneName: zone.name };
    if (!isMember(state, zone.id, material.id)) {
      return { outcome: 'suspended', reason: 'not_in_zone', reasonText: SUSPEND_REASONS.not_in_zone, zoneId: zone.id, zoneName: zone.name, materialId: material.id, materialTitle: material.title };
    }
    const status = normalizeStatus(entry.status);
    if (!status) {
      return { outcome: 'suspended', reason: 'bad_status', reasonText: SUSPEND_REASONS.bad_status, zoneId: zone.id, zoneName: zone.name, materialId: material.id, materialTitle: material.title };
    }
    return { outcome: 'applied', zoneId: zone.id, zoneName: zone.name, materialId: material.id, materialTitle: material.title, status, annotation: entry.annotation ?? null };
  }

  function buildImportPreview(state, entries) {
    const results = entries.map((entry) => ({ entry, ...resolveImportEntry(state, entry) }));
    return {
      results,
      appliedCount: results.filter((r) => r.outcome === 'applied').length,
      suspendedCount: results.filter((r) => r.outcome === 'suspended').length,
    };
  }

  /** 落盘导入结果：applied 写入记录，suspended 进入挂起队列 */
  function applyImportResolution(state, preview, now) {
    const next = structuredClone(state);
    const suspended = [];
    for (const r of preview.results) {
      if (r.outcome === 'applied') {
        const key = recKey(r.zoneId, r.materialId);
        const prev = next.records[key] || { status: 'unreviewed', annotation: '', updatedAt: null };
        next.records[key] = {
          status: r.status,
          annotation: r.annotation == null ? prev.annotation : String(r.annotation),
          updatedAt: now,
        };
      } else {
        next.importSeq += 1;
        suspended.push({
          id: 'imp-' + next.importSeq,
          zoneRef: r.entry.zoneRef == null ? '' : String(r.entry.zoneRef),
          zoneId: r.zoneId || null,
          zoneName: r.zoneName || null,
          materialRef: r.entry.materialRef == null ? '' : String(r.entry.materialRef),
          materialId: r.materialId || null,
          materialTitle: r.materialTitle || null,
          status: r.entry.status == null ? '' : String(r.entry.status),
          annotation: r.entry.annotation == null ? '' : String(r.entry.annotation),
          reason: r.reason,
          reasonText: r.reasonText,
          createdAt: now,
        });
      }
    }
    next.suspended = [...(next.suspended || []), ...suspended];
    return { state: next, suspended };
  }

  /** 用户在挂起面板手工指定分区/材料后重新挂载；仍不合法时返回错误 */
  function resolveSuspended(state, suspendedId, picks, now) {
    const item = state.suspended.find((s) => s.id === suspendedId);
    if (!item) return { error: '挂起条目不存在' };
    const zone = state.zones.find((z) => z.id === picks.zoneId);
    if (!zone) return { error: '请选择有效的分区' };
    const material = state.materials.find((m) => m.id === picks.materialId);
    if (!material) return { error: '请选择有效的材料' };
    if (!isMember(state, zone.id, material.id)) {
      return { error: '该材料当前不在所选分区中，无法挂载' };
    }
    const status = normalizeStatus(item.status);
    if (!status) return { error: '原状态值无法识别，请先修正来源文件' };
    let next = updateRecord(state, zone.id, material.id, { status, annotation: item.annotation }, now);
    next.suspended = next.suspended.filter((s) => s.id !== suspendedId);
    return { state: next, zoneId: zone.id, materialId: material.id };
  }

  function discardSuspended(state, suspendedId) {
    const next = structuredClone(state);
    next.suspended = next.suspended.filter((s) => s.id !== suspendedId);
    return next;
  }

  function discardAllSuspended(state) {
    const next = structuredClone(state);
    next.suspended = [];
    return next;
  }

  // ---------- 导出：按实际分区列出 ----------

  function buildExport(state, now) {
    return {
      schemaVersion: 1,
      exportedAt: now,
      zones: state.zones.map((zone) => ({
        zoneId: zone.id,
        name: zone.name,
        items: (state.memberships[zone.id] || []).map((materialId) => {
          const material = state.materials.find((m) => m.id === materialId);
          const rec = getRecord(state, zone.id, materialId);
          return {
            materialId,
            code: material.code,
            title: material.title,
            status: rec.status,
            statusLabel: STATUS_META[rec.status].label,
            annotation: rec.annotation,
            updatedAt: rec.updatedAt,
          };
        }),
      })),
    };
  }

  return {
    STATUSES,
    STATUS_META,
    SUSPEND_REASONS,
    recKey,
    parseRecKey,
    normalizeStatus,
    getRecord,
    isMember,
    findZone,
    findMaterial,
    createInitialState,
    visibleRows,
    reconcileSelection,
    updateRecord,
    removeMembership,
    buildBatchPlan,
    applyBatchPlan,
    parseImportPayload,
    resolveImportEntry,
    buildImportPreview,
    applyImportResolution,
    resolveSuspended,
    discardSuspended,
    discardAllSuspended,
    buildExport,
  };
});
