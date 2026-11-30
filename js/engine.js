/*
 * engine.js —— 纯逻辑层（无 DOM 依赖，可在 Node 测试中直接 require）
 *
 * 时间模型约定：
 *   全部渲染、播放、导出都只从「同一当前时间 t」出发查询 shapeAt()，
 *   不保留任何播放历史状态，因此拖动 / 变速 / 跳帧结果完全确定。
 */
(function () {
  const LS = (globalThis.LS = globalThis.LS || {});
  const { normalizeViseme, mouthParams, easeInOutQuad, blendMouth, clamp01 } = LS.shapes;

  let uidCounter = 0;
  function uid() {
    uidCounter += 1;
    return "c" + Date.now().toString(36) + "_" + uidCounter + "_" + Math.random().toString(36).slice(2, 6);
  }

  /* ---------------- 时间码 ---------------- */

  function formatTimecode(sec, showMs = true) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.round((sec - Math.floor(sec)) * 1000);
    const pad = (n, w = 2) => String(n).padStart(w, "0");
    let out = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    if (showMs) out += "." + pad(ms, 3);
    return out;
  }

  // 支持 12.345 / 1:23.4 / 1:23:45,678（逗号毫秒）/ 纯秒
  function parseTimecode(str) {
    if (typeof str === "number") return Number.isFinite(str) ? Math.max(0, str) : null;
    if (str == null) return null;
    const s = String(str).trim().replace(",", ".");
    if (!s) return null;
    const parts = s.split(":").map((p) => p.trim());
    if (parts.some((p) => p === "" || !/^\d+(\.\d+)?$/.test(p))) return null;
    let sec = 0;
    for (const p of parts) sec = sec * 60 + parseFloat(p);
    return Number.isFinite(sec) ? sec : null;
  }

  /* ---------------- 重叠规则 ----------------
   * later     后者覆盖：前一个嘴型在重叠开始处被裁短
   * earlier   前者优先：后一个嘴型的起点被推到前一个结束处
   * split     中点平分：重叠区间的中点作为两者的新边界
   * 纯函数：不修改入参，返回新数组，尽量保留原 id。
   */
  function normalizeCues(cues, rule = "later") {
    const arr = cues
      .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
      .map((c) => ({ ...c }))
      .sort((a, b) => a.start - b.start || a.end - b.end);

    const out = [];
    for (const c of arr) {
      if (out.length === 0) {
        out.push(c);
        continue;
      }
      const p = out[out.length - 1];
      if (c.start >= p.end) {
        out.push(c);
        continue;
      }
      const ovStart = Math.max(p.start, c.start);
      const ovEnd = Math.min(p.end, c.end);
      if (rule === "earlier") {
        c.start = p.end;
        if (c.end > c.start) out.push(c);
      } else if (rule === "split") {
        // 重叠区间的中点作为两者新边界（被完全包住时，前段尾部不再恢复）
        const mid = (ovStart + ovEnd) / 2;
        p.end = mid;
        c.start = mid;
        if (c.end > c.start) out.push(c);
      } else {
        // later（默认）
        p.end = Math.min(p.end, c.start);
        out.push(c);
      }
    }
    return out.filter((c) => Number.isFinite(c.start) && c.end > c.start).sort((a, b) => a.start - b.start);
  }

  // 检测原始清单中的重叠对（供告警与时间轴阴影使用）
  function findOverlaps(cues) {
    const sorted = [...cues].filter((c) => c.end > c.start).sort((a, b) => a.start - b.start);
    const overlaps = [];
    const bad = new Set();
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1];
      const b = sorted[i];
      if (b.start < a.end) {
        overlaps.push({ a: a.id, b: b.id, start: b.start, end: Math.min(a.end, b.end) });
        bad.add(a.id);
        bad.add(b.id);
      }
    }
    return { overlaps, ids: bad };
  }

  /* ---------------- 时间分段（含过渡与空白闭嘴） ---------------- */

  // 在已归一化的 cue 之间插入空白 gap 段（嘴型 A），并标注每段的过渡区
  function buildSegments(normalized, opts = {}) {
    const defaultTransition = Number.isFinite(opts.defaultTransition) ? opts.defaultTransition : 0.08;
    const endTime = Number.isFinite(opts.endTime) ? opts.endTime : null;
    const segs = [];
    let cursor = 0;

    const pushGap = (g0, g1) => {
      if (g1 <= g0) return;
      segs.push({
        start: g0, end: g1, viseme: "A", kind: "gap", cueId: null,
        transitionStart: g0,
        transitionEnd: g0 + Math.min(defaultTransition, (g1 - g0) / 2),
        fromViseme: segs.length ? segs[segs.length - 1].viseme : "A",
      });
    };

    for (const c of normalized) {
      if (c.start > cursor) pushGap(cursor, c.start);
      const dur = c.end - c.start;
      const trans = Math.min(
        Number.isFinite(c.transition) && c.transition >= 0 ? c.transition : defaultTransition,
        dur / 2
      );
      segs.push({
        start: c.start,
        end: c.end,
        viseme: c.viseme,
        kind: "cue",
        cueId: c.id,
        transitionStart: c.start,
        transitionEnd: c.start + trans,
        fromViseme: segs.length ? segs[segs.length - 1].viseme : "A",
      });
      cursor = c.end;
    }
    if (endTime != null && endTime > cursor) pushGap(cursor, endTime);
    return segs;
  }

  // 二分定位 t 所在段
  function locateSegment(segs, t) {
    let lo = 0, hi = segs.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].start <= t) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  /* 查询 t 时刻的嘴：只依赖时间，不依赖播放历史。
   * 返回 { viseme, params, kind, cueId, inTransition } */
  function shapeAt(segs, t) {
    const closed = { viseme: "A", params: mouthParams("A"), kind: "gap", cueId: null, inTransition: false };
    if (!segs.length || t < 0) return closed;
    const idx = locateSegment(segs, t);
    if (idx < 0) return closed;
    const seg = segs[idx];
    if (t >= seg.end) return closed;
    if (seg.transitionEnd > seg.transitionStart && t < seg.transitionEnd) {
      const p = clamp01((t - seg.transitionStart) / (seg.transitionEnd - seg.transitionStart));
      return {
        viseme: seg.viseme,
        params: blendMouth(seg.fromViseme, seg.viseme, easeInOutQuad(p)),
        kind: seg.kind,
        cueId: seg.cueId,
        inTransition: true,
      };
    }
    return {
      viseme: seg.viseme,
      params: mouthParams(seg.viseme),
      kind: seg.kind,
      cueId: seg.cueId,
      inTransition: false,
    };
  }

  /* ---------------- 逐帧清单 ---------------- */

  function buildFrames(segs, fps, duration) {
    fps = Math.max(1, Number(fps) || 24);
    const count = Math.max(0, Math.round(duration * fps));
    const frames = new Array(count);
    for (let i = 0; i < count; i++) {
      const t = i / fps;
      const s = shapeAt(segs, t);
      frames[i] = {
        frame: i,
        time: Number(t.toFixed(6)),
        timecode: formatTimecode(t),
        viseme: s.viseme,
        kind: s.kind,
        cueId: s.cueId,
        inTransition: s.inTransition,
        mouth: s.params,
      };
    }
    return frames;
  }

  /* ---------------- 清单解析（JSON / CSV） ---------------- */

  const FIELD_MAP = {
    start: ["start", "begin", "from", "t0", "in"],
    end: ["end", "to", "t1", "out"],
    viseme: ["viseme", "shape", "mouth", "symbol", "v"],
    transition: ["transition", "fade", "ease", "crossfade"],
  };

  function pickField(obj, field) {
    for (const k of FIELD_MAP[field]) {
      if (obj[k] !== undefined) return obj[k];
    }
    return undefined;
  }

  function makeCue(start, end, visemeRaw, transition) {
    const viseme = normalizeViseme(visemeRaw);
    return {
      id: uid(),
      start,
      end,
      viseme: viseme || "A",
      transition: Number.isFinite(transition) ? transition : undefined,
      _badViseme: viseme ? null : String(visemeRaw),
    };
  }

  function parseCueText(text) {
    const errors = [];
    const cues = [];
    const trimmed = String(text).trim();
    if (!trimmed) return { cues, errors };

    if (trimmed[0] === "{" || trimmed[0] === "[") {
      let data;
      try {
        data = JSON.parse(trimmed);
      } catch (e) {
        return { cues, errors: ["JSON 解析失败：" + e.message] };
      }
      const list = Array.isArray(data) ? data : data.cues || data.clips || [];
      if (!Array.isArray(list)) return { cues, errors: ["JSON 中未找到嘴型数组（cues / clips）"] };
      list.forEach((item, i) => {
        const start = parseTimecode(pickField(item, "start"));
        let end = parseTimecode(pickField(item, "end"));
        const durRaw = item.duration ?? item.len ?? item.dur;
        const dur = parseTimecode(durRaw);
        if (end == null && start != null && dur != null) end = start + dur;
        const vRaw = pickField(item, "viseme");
        if (start == null || end == null) {
          errors.push(`第 ${i + 1} 条缺少有效起止时间，已跳过`);
          return;
        }
        if (end <= start) errors.push(`第 ${i + 1} 条结束早于开始（${formatTimecode(start)}），已跳过`);
        const cue = makeCue(start, end, vRaw, parseTimecode(pickField(item, "transition")));
        if (cue._badViseme) errors.push(`第 ${i + 1} 条嘴型符号「${cue._badViseme}」无法识别，已按 A 处理`);
        delete cue._badViseme;
        cues.push(cue);
      });
      return { cues, errors };
    }

    // CSV / TSV / 分号分隔
    const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l[0] !== "#");
    let colStart = 0, colEnd = 1, colViseme = 2, colTrans = -1, firstData = 0;
    const headerCells = splitLine(lines[0]);
    const headerLower = headerCells.map((h) => h.toLowerCase());
    const findCol = (names) => headerLower.findIndex((h) => names.includes(h));
    if (findCol(["start", "begin", "from", "t0", "in"]) >= 0) {
      colStart = findCol(FIELD_MAP.start);
      colEnd = findCol(FIELD_MAP.end);
      colViseme = findCol(FIELD_MAP.viseme);
      colTrans = findCol(FIELD_MAP.transition);
      firstData = 1;
    }
    for (let i = firstData; i < lines.length; i++) {
      const cells = splitLine(lines[i]);
      const start = parseTimecode(cells[colStart]);
      const end = parseTimecode(cells[colEnd]);
      const vRaw = cells[colViseme];
      const trans = colTrans >= 0 ? parseTimecode(cells[colTrans]) : null;
      if (start == null || end == null) {
        errors.push(`第 ${i + 1} 行时间无效，已跳过`);
        continue;
      }
      if (end <= start) {
        errors.push(`第 ${i + 1} 行结束早于开始，已跳过`);
        continue;
      }
      const cue = makeCue(start, end, vRaw, trans);
      if (cue._badViseme) errors.push(`第 ${i + 1} 行嘴型符号「${cue._badViseme}」无法识别，已按 A 处理`);
      delete cue._badViseme;
      cues.push(cue);
    }
    return { cues, errors };
  }

  function splitLine(line) {
    if (line.includes("\t")) return line.split("\t").map((s) => s.trim());
    if (line.includes(";")) return line.split(";").map((s) => s.trim());
    // 简易 CSV，支持引号
    const out = [];
    let cur = "", inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (ch === "," && !inQ) {
        out.push(cur.trim()); cur = "";
      } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  /* ---------------- 告警 ---------------- */

  function computeWarnings(cues, primaryDuration, altDuration, minVisible) {
    const warnings = [];
    const { overlaps, ids: overlapIds } = findOverlaps(cues);
    for (const ov of overlaps) {
      warnings.push({
        level: "warn", type: "overlap", cueId: ov.b, start: ov.start, end: ov.end,
        message: `重叠区间 ${formatTimecode(ov.start)} – ${formatTimecode(ov.end)}，按所选规则自动裁决`,
      });
    }
    for (const c of cues) {
      const dur = c.end - c.start;
      if (Number.isFinite(primaryDuration) && c.end > primaryDuration + 1e-6) {
        warnings.push({
          level: "bad", type: "over", cueId: c.id, start: c.start, end: c.end,
          message: `嘴型 ${c.viseme} 结束于 ${formatTimecode(c.end)}，超出主录音时长 ${formatTimecode(primaryDuration)}`,
        });
      }
      if (dur < minVisible) {
        warnings.push({
          level: "warn", type: "short", cueId: c.id, start: c.start, end: c.end,
          message: `嘴型 ${c.viseme} 仅 ${(dur * 1000).toFixed(0)}ms，短于 ${(minVisible * 1000).toFixed(0)}ms 可能看不见`,
        });
      }
      if (Number.isFinite(altDuration) && c.end > altDuration + 1e-6) {
        warnings.push({
          level: "bad", type: "altOver", cueId: c.id, start: c.start, end: c.end,
          message: `嘴型 ${c.viseme} 超出对照录音时长 ${formatTimecode(altDuration)}`,
        });
      }
    }
    if (Number.isFinite(altDuration) && Number.isFinite(primaryDuration)) {
      const diff = altDuration - primaryDuration;
      warnings.push({
        level: Math.abs(diff) < 0.01 ? "ok" : "warn",
        type: "length",
        message: Math.abs(diff) < 0.01
          ? `两段录音等长（${formatTimecode(primaryDuration)}），安排可直接套用对照`
          : `主录音 ${formatTimecode(primaryDuration)} / 对照 ${formatTimecode(altDuration)}，相差 ${formatTimecode(Math.abs(diff))}`,
      });
    }
    return warnings.sort((a, b) => (a.start ?? -1) - (b.start ?? -1));
  }

  LS.engine = {
    uid, formatTimecode, parseTimecode,
    normalizeCues, findOverlaps, buildSegments, shapeAt, buildFrames,
    parseCueText, computeWarnings, locateSegment,
  };
})();
