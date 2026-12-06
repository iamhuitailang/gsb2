/* 剖面核对页主控制器：SVG 渲染 + 三模式编辑 + 探测 + 持久化 */
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 880;
  const H = 680;
  const M = { top: 30, right: 24, bottom: 44, left: 48 };
  const PW = W - M.left - M.right;
  const PH = H - M.top - M.bottom;
  const COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];
  const RAW_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100'];

  const svg = document.getElementById('plot');
  const $ = (id) => document.getElementById(id);

  let model = Store.load() || Store.sampleWedge();
  // 可选启动参数：?sample=cross 打开相交示例，?theme=dark 直接深色
  const bootParams = new URLSearchParams(location.search);
  if (bootParams.get('sample') === 'cross') model = Store.sampleCross();
  if (bootParams.get('theme') === 'dark') document.body.dataset.theme = 'dark';
  let mode = 'probe';
  let selected = { type: null, boundaryId: null, index: null };
  let drag = null; // {kind: 'vertex'|'gapStart'|'gapEnd'|'newGap'|'probe', ...}

  // ---------- 坐标换算 ----------
  const toX = (mx) => M.left + mx * (PW / 10);
  const toY = (my) => M.top + my * (PH / 10);
  const toModelX = (px) => Geo.clamp(((px - M.left) / PW) * 10, 0, 10);
  const toModelY = (py) => Geo.clamp(((py - M.top) / PH) * 10, 0, 10);
  const snapVal = (v) => ($('snap').checked ? Math.round(v * 4) / 4 : Math.round(v * 100) / 100);
  const eventPoint = (ev) => {
    const r = svg.getBoundingClientRect();
    return { px: ((ev.clientX - r.left) / r.width) * W, py: ((ev.clientY - r.top) / r.height) * H };
  };

  const boundaryById = (id) => model.boundaries.find((b) => b.id === id);
  const layerColorIndex = () => {
    // 颜色跟随层编号：同编号永远同色，编号删了不重排已有层
    const map = new Map();
    let n = 0;
    for (const l of model.layers) {
      if (!map.has(l.label)) map.set(l.label, n++);
    }
    return map;
  };

  function el(name, attrs = {}, parent) {
    const node = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  // ---------- 渲染 ----------
  function render() {
    svg.innerHTML =
      '<defs>' +
      '<pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">' +
      '<rect width="7" height="7" class="hatch-bg"/>' +
      '<line x1="0" y1="0" x2="0" y2="7" class="hatch-line"/></pattern>' +
      '</defs>';
    drawGrid();
    const scans = Geo.scanModel(model);
    const colorMap = layerColorIndex();
    drawLayerFills(scans, colorMap);
    drawBoundaries(scans);
    drawEvents(scans);
    drawProbe();
    renderSidebar(scans, colorMap);
    Store.save(model);
    setSaveStatus('已自动保存 ' + new Date().toLocaleTimeString());
  }

  function drawGrid() {
    const g = el('g', {}, svg);
    for (let i = 0; i <= 10; i++) {
      el('line', { x1: toX(i), y1: M.top, x2: toX(i), y2: M.top + PH, class: 'grid-line' }, g);
      el('line', { x1: M.left, y1: toY(i), x2: M.left + PW, y2: toY(i), class: 'grid-line' }, g);
      el('text', { x: toX(i), y: M.top + PH + 18, 'text-anchor': 'middle', class: 'tick-label', text: String(i) }, g);
      el('text', { x: M.left - 10, y: toY(i) + 3.5, 'text-anchor': 'end', class: 'tick-label', text: String(i) }, g);
    }
    el('line', { x1: M.left, y1: M.top, x2: M.left, y2: M.top + PH, class: 'axis-line' }, g);
    el('line', { x1: M.left, y1: M.top + PH, x2: M.left + PW, y2: M.top + PH, class: 'axis-line' }, g);
    el('text', { x: M.left + PW, y: M.top + PH + 34, 'text-anchor': 'end', class: 'tick-label', text: 'x（格）' }, g);
    el('text', { x: M.left - 34, y: M.top - 12, class: 'tick-label', text: 'y（深度）' }, g);
  }

  function boundaryPath(b, drawGaps) {
    // drawGaps=false 只画有据段（缺口断开）；true 画虚线全貌
    let d = '';
    const pts = b.vertices.map((v) => ({ ...v, p: toX(v.x), q: toY(v.y) }));
    if (drawGaps) {
      pts.forEach((v, i) => (d += (i ? 'L' : 'M') + v.p.toFixed(1) + ' ' + v.q.toFixed(1)));
      return d;
    }
    let pen = false;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const c = pts[i + 1];
      const cuts = [a.x, c.x];
      for (const gap of b.gaps || []) {
        if (gap.x0 > a.x && gap.x0 < c.x) cuts.push(gap.x0);
        if (gap.x1 > a.x && gap.x1 < c.x) cuts.push(gap.x1);
      }
      cuts.sort((p, q) => p - q);
      for (let k = 0; k < cuts.length - 1; k++) {
        const x0 = cuts[k];
        const x1 = cuts[k + 1];
        const mid = (x0 + x1) / 2;
        if (Geo.inGap(b, mid)) continue; // 未见段不画实线
        const y0 = Geo.yAt(b, x0).y;
        const y1 = Geo.yAt(b, x1).y;
        d += (pen ? 'L' : 'M') + toX(x0).toFixed(1) + ' ' + toY(y0).toFixed(1);
        d += 'L' + toX(x1).toFixed(1) + ' ' + toY(y1).toFixed(1);
        pen = true;
      }
    }
    return d;
  }

  function drawLayerFills(scans, colorMap) {
    const g = el('g', {}, svg);
    for (const layer of model.layers) {
      const u = boundaryById(layer.upperId);
      const d = boundaryById(layer.lowerId);
      const scan = scans.get(layer.id);
      if (!scan || !scan.domain) continue;
      const color = COLORS[colorMap.get(layer.label) % COLORS.length];
      const allSpans = [
        ...scan.observedSpans.map((s) => ({ ...s, kind: 'observed' })),
        ...scan.unknownSpans.map((s) => ({ ...s, kind: 'unknown' }))
      ].sort((a, b) => a.x0 - b.x0);
      for (const span of allSpans) {
        const path = fillPath(u, d, span.x0, span.x1);
        if (!path) continue;
        if (span.kind === 'observed') {
          el('path', {
            d: path, class: 'layer-fill observed',
            style: `fill:${color}; fill-opacity:var(--fill-alpha)`
          }, g);
        } else {
          el('path', { d: path, class: 'layer-fill unknown', fill: 'url(#hatch)' }, g);
        }
      }
    }
  }

  function fillPath(u, d, x0, x1) {
    const N = 24;
    const top = [];
    const bottom = [];
    for (let i = 0; i <= N; i++) {
      const x = x0 + ((x1 - x0) * i) / N;
      const uy = Geo.yAt(u, x);
      const dy = Geo.yAt(d, x);
      if (!uy || !dy) return null;
      top.push([toX(x), toY(uy.y)]);
      bottom.push([toX(x), toY(dy.y)]);
    }
    let p = 'M' + top.map((t) => t[0].toFixed(1) + ' ' + t[1].toFixed(1)).join('L');
    p += 'L' + bottom.reverse().map((t) => t[0].toFixed(1) + ' ' + t[1].toFixed(1)).join('L') + 'Z';
    return p;
  }

  function drawBoundaries() {
    const g = el('g', {}, svg);
    for (const b of model.boundaries) {
      const isSel = selected.boundaryId === b.id;
      // 未见段虚线（全貌参考）
      if ((b.gaps || []).length) {
        el('path', { d: boundaryPath(b, true), class: 'boundary-line unknown' + (isSel ? ' selected' : '') }, g);
      }
      // 有据段实线
      el('path', {
        d: boundaryPath(b, false),
        class: 'boundary-line observed' + (isSel && !(b.gaps || []).length ? ' selected' : '')
      }, g);
      // 加宽热区
      el('path', { d: boundaryPath(b, true), class: 'hit-line', 'data-boundary': b.id }, g);

      b.gaps.forEach((gap, gi) => {
        for (const [which, gx] of [['x0', gap.x0], ['x1', gap.x1]]) {
          const pt = Geo.yAt(b, gx);
          el('circle', {
            cx: toX(gx), cy: toY(gx) && toY(pt.y), r: mode === 'gap' ? 6 : 4.5,
            class: 'gap-end' + (isSel ? ' selected' : ''),
            'data-boundary': b.id, 'data-gap-index': gi, 'data-gap-which': which
          }, g);
        }
      });

      if (mode === 'edit') {
        b.vertices.forEach((v, i) => {
          const picked = selected.type === 'vertex' && selected.boundaryId === b.id && selected.index === i;
          el('circle', {
            cx: toX(v.x), cy: toY(v.y), r: picked ? 6.5 : 5,
            class: 'vertex' + (picked ? ' selected' : ''),
            'data-boundary': b.id, 'data-vertex': i
          }, g);
        });
      }
    }
  }

  function drawEvents(scans) {
    const g = el('g', {}, svg);
    const labels = [];
    for (const layer of model.layers) {
      const scan = scans.get(layer.id);
      if (!scan) continue;
      for (const c of scan.cross) {
        el('rect', {
          x: toX(c.x) - 6, y: toY(c.y) - 6, width: 12, height: 12,
          transform: `rotate(45 ${toX(c.x)} ${toY(c.y)})`,
          class: 'event-cross', 'data-jump-x': c.x
        }, g);
        labels.push({
          x: toX(c.x) + 9, y: toY(c.y) - 7, cls: 'event-label',
          text: '相交 ' + Geo.fmt(c.x) + ',' + Geo.fmt(c.y), jump: c.x
        });
      }
      for (const p of scan.pinch) {
        el('circle', { cx: toX(p.x), cy: toY(p.y), r: 5.5, class: 'event-pinch', 'data-jump-x': p.x }, g);
        labels.push({
          x: toX(p.x) + 8, y: toY(p.y) + 14, cls: 'event-label pinch',
          text: '尖灭 ' + Geo.fmt(p.x), jump: p.x
        });
      }
    }
    // 确定性防重叠：按 x 排序后，第 n 个标签向下错 n 行，不依赖字体度量
    labels.sort((a, b) => a.x - b.x);
    const baseY = labels.map((lb) => lb.y);
    labels.forEach((lb, i) => {
      lb.y = baseY[i] + i * 16;
      el('text', { x: lb.x, y: lb.y, class: lb.cls, 'data-jump-x': lb.jump, text: lb.text }, g);
    });
  }

  function drawProbe() {
    const x = toX(model.probeX);
    const g = el('g', { class: mode === 'probe' ? 'probe-cursor' : '' }, svg);
    el('line', { x1: x, y1: M.top - 8, x2: x, y2: M.top + PH, class: 'probe-line' }, g);
    el('circle', { cx: x, cy: M.top - 8, r: 5, class: 'probe-head' }, g);
    el('text', { x: x + 7, y: M.top - 10, class: 'probe-label', text: 'x=' + Geo.fmt(model.probeX) }, g);
  }

  // ---------- 侧栏 ----------
  const STATUS_TEXT = {
    normal: ['有据', 'normal'], pinch: ['相接·尖灭', 'pinch'], cross: ['相交矛盾', 'cross'],
    inverted: ['上下颠倒', 'inverted'], unknown: ['未知', 'unknown'],
    ended: ['已结束', 'ended'], 'not-started': ['未进入', 'not-started']
  };

  function renderSidebar(scans, colorMap) {
    $('probe-range').value = model.probeX;
    $('probe-num').value = Geo.fmt(model.probeX);
    const rows = Geo.layerRowsAt(model, model.probeX, scans);
    const warnRows = rows.filter((r) => r.note && (r.status === 'normal' || r.status === 'pinch'));
    $('probe-tbody').innerHTML = rows
      .map((r, i) => {
        const [txt, cls] = STATUS_TEXT[r.status];
        const thick =
          r.thickness === null
            ? '<span class="unknown-text">未知</span>'
            : r.status === 'cross' || r.status === 'inverted'
              ? `<span class="cross-text">${Geo.fmt(r.thickness)}</span>`
              : Geo.fmt(r.thickness);
        const yy = (v) => (v === null ? '—' : Geo.fmt(v));
        const title = r.note ? `title="${r.note}"` : '';
        return `<tr ${title}><td>${i + 1}</td><td>${escapeHtml(r.label)}</td>
          <td class="num">${yy(r.uy)}</td><td class="num">${yy(r.dy)}</td>
          <td class="num">${thick}</td>
          <td><span class="badge ${cls}"><span class="dot"></span>${txt}</span></td></tr>`;
      })
      .join('');

    // 附近矛盾警示（观察位置与相交点相距半格以内）
    const warn = $('probe-warn');
    if (warnRows.length) {
      warn.hidden = false;
      warn.textContent = warnRows.map((r) => `⚠ ${r.label} 层：${r.note}`).join('\n');
    } else if (warn) {
      warn.hidden = true;
      warn.textContent = '';
    }

    // 事件汇总（同一缺口可能同时属于上下两层，按边界去重）
    const items = [];
    const gapSeen = new Set();
    for (const layer of model.layers) {
      const scan = scans.get(layer.id);
      if (!scan) continue;
      for (const c of scan.cross)
        items.push({ cls: 'cross', name: `${layer.label} 层边线相交`, coord: `x=${Geo.fmt(c.x)}, y=${Geo.fmt(c.y)}`, x: c.x });
      for (const p of scan.pinch)
        items.push({ cls: 'pinch', name: `${layer.label} 层尖灭（相接）`, coord: `x=${Geo.fmt(p.x)}, y=${Geo.fmt(p.y)}`, x: p.x });
      for (const side of ['lowerId', 'upperId']) {
        const b = boundaryById(layer[side]);
        for (const gap of b.gaps || []) {
          const key = b.id + ':' + gap.x0 + ':' + gap.x1;
          if (gapSeen.has(key)) continue;
          gapSeen.add(key);
          items.push({ cls: 'gap', name: `${layer.label} 层${side === 'lowerId' ? '下' : '上'}界未见段`, coord: `x=${Geo.fmt(gap.x0)}→${Geo.fmt(gap.x1)}`, x: (gap.x0 + gap.x1) / 2 });
        }
      }
    }
    items.sort((a, b) => a.x - b.x);
    $('events').innerHTML = items.length
      ? items
          .map(
            (it) =>
              `<button class="event-item ${it.cls}" data-jump-x="${it.x}">
                 <span>${escapeHtml(it.name)}</span><span class="event-coord">${escapeHtml(it.coord)}</span></button>`
          )
          .join('')
      : '<p class="event-empty">当前没有尖灭、未见段或相交事件。</p>';

    // 层编号编辑
    $('layer-editor').innerHTML = model.layers
      .map((l) => {
        const ci = colorMap.get(l.label) % COLORS.length;
        return `<div class="layer-line">
          <span class="layer-color" style="background:${RAW_COLORS[ci]}"></span>
          <input value="${escapeHtml(l.label)}" data-layer="${l.id}" aria-label="层 ${l.id} 编号" />
          <span class="event-coord">${l.upperId}/${l.lowerId}</span></div>`;
      })
      .join('');

    // 缺口清单（可删）——用 DOM 构建，避免把数据拼进 HTML 属性
    const gapList = $('gap-list');
    gapList.innerHTML = '';
    for (const b of model.boundaries) {
      for (const gap of b.gaps || []) {
        const chip = document.createElement('div');
        chip.className = 'gap-chip';
        const txt = document.createElement('span');
        txt.textContent = `${b.id}：未见 x=${Geo.fmt(gap.x0)}→${Geo.fmt(gap.x1)}`;
        const btn = document.createElement('button');
        btn.textContent = '删除';
        btn.dataset.delGapBid = b.id;
        btn.dataset.delGapX0 = String(gap.x0);
        chip.append(txt, btn);
        gapList.appendChild(chip);
      }
    }

    renderLegend(colorMap);
  }

  function renderLegend(colorMap) {
    const items = [];
    for (const [label, idx] of colorMap) {
      items.push(
        `<span class="item"><span class="swatch" style="background:${RAW_COLORS[idx % 4]}"></span>${escapeHtml(label)} 层</span>`
      );
    }
    items.push('<span class="item"><span class="swatch line"></span>有据边界</span>');
    items.push('<span class="item"><span class="swatch line dash"></span>未见边界</span>');
    items.push('<span class="item"><span class="diamond pinch"></span>尖灭/相接</span>');
    items.push('<span class="item"><span class="diamond"></span>相交矛盾</span>');
    $('legend').innerHTML = items.join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function setSaveStatus(t) {
    const n = $('save-status');
    n.textContent = t;
    clearTimeout(setSaveStatus._t);
    setSaveStatus._t = setTimeout(() => (n.textContent = ''), 2500);
  }

  // ---------- 指针交互 ----------
  svg.addEventListener('pointerdown', (ev) => {
    try {
      svg.setPointerCapture(ev.pointerId);
    } catch {
      /* 合成事件/无活动指针时捕获不可用，不影响后续处理 */
    }
    const { px, py } = eventPoint(ev);
    const mx = toModelX(px);
    const my = toModelY(py);
    const t = ev.target;

    if (mode === 'probe') {
      drag = { kind: 'probe' };
      setProbe(mx);
      return;
    }

    if (mode === 'edit') {
      const vi = t.getAttribute && t.getAttribute('data-vertex');
      const bid = t.getAttribute && t.getAttribute('data-boundary');
      if (vi !== null && bid) {
        const b = boundaryById(bid);
        selected = { type: 'vertex', boundaryId: bid, index: Number(vi) };
        drag = { kind: 'vertex', boundaryId: bid, index: Number(vi), moved: false };
        render();
        return;
      }
      if (bid) {
        selected = { type: 'boundary', boundaryId: bid, index: null };
        render();
      }
    }

    if (mode === 'gap') {
      const which = t.getAttribute && t.getAttribute('data-gap-which');
      const gi = t.getAttribute && t.getAttribute('data-gap-index');
      const bid = t.getAttribute && t.getAttribute('data-boundary');
      if (which && bid) {
        const b = boundaryById(bid);
        selected = { type: 'gap', boundaryId: bid, index: Number(gi) };
        drag = { kind: 'gapEdge', boundaryId: bid, gapIndex: Number(gi), which };
        return;
      }
      // 空白处拖出一个新缺口：记录起点所在边界（最近热区）
      const near = nearestBoundary(px, py);
      if (near) {
        selected = { type: 'gap', boundaryId: near.id, index: null };
        drag = { kind: 'newGap', boundaryId: near.id, x0: mx };
      }
    }
  });

  svg.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const { px } = eventPoint(ev);
    const mx = snapVal(toModelX(px));
    if (drag.kind === 'probe') {
      setProbe(mx);
    } else if (drag.kind === 'vertex') {
      moveVertex(drag, ev, mx);
    } else if (drag.kind === 'gapEdge') {
      moveGapEdge(drag, mx);
    } else if (drag.kind === 'newGap') {
      drag.x1 = mx;
    }
  });

  svg.addEventListener('pointerup', () => {
    if (!drag) return;
    if (drag.kind === 'newGap' && drag.x1 !== undefined) {
      commitGap(drag.boundaryId, drag.x0, drag.x1);
    }
    drag = null;
    render();
  });

  svg.addEventListener('dblclick', (ev) => {
    if (mode !== 'edit') return;
    const t = ev.target;
    const vi = t.getAttribute && t.getAttribute('data-vertex');
    const bid = t.getAttribute && t.getAttribute('data-boundary');
    const { px, py } = eventPoint(ev);
    if (vi !== null && bid) {
      deleteVertex(bid, Number(vi));
      return;
    }
    if (bid) {
      const b = boundaryById(bid);
      const mx = snapVal(toModelX(px));
      const my = snapVal(toModelY(py));
      if (mx <= b.vertices[0].x || mx >= b.vertices[b.vertices.length - 1].x) {
        setSaveStatus('端点之外不能加顶点，请直接拖动端点');
        return;
      }
      b.vertices.push({ x: mx, y: my });
      b.vertices.sort((a, c) => a.x - c.x);
      selected = { type: 'boundary', boundaryId: bid, index: null };
      render();
    }
  });

  function moveVertex(d, ev, mx) {
    const b = boundaryById(d.boundaryId);
    const v = b.vertices[d.index];
    const { py } = eventPoint(ev);
    const my = snapVal(toModelY(py));
    d.moved = true;
    v.y = Geo.clamp(my, 0, 10);
    // x 拖动受相邻顶点夹住；首尾顶点只能沿边移动
    const prev = b.vertices[d.index - 1];
    const next = b.vertices[d.index + 1];
    let nx = Geo.clamp(mx, prev ? prev.x + 0.05 : 0, next ? next.x - 0.05 : 10);
    v.x = Math.round(nx * 100) / 100;
    render();
  }

  function moveGapEdge(d, mx) {
    const b = boundaryById(d.boundaryId);
    const gap = b.gaps[d.gapIndex];
    if (!gap) return;
    const v = snapVal(mx);
    if (d.which === 'x0') gap.x0 = Geo.clamp(v, b.vertices[0].x + 0.05, gap.x1 - 0.1);
    else gap.x1 = Geo.clamp(v, gap.x0 + 0.1, b.vertices[b.vertices.length - 1].x - 0.05);
    render();
  }

  function commitGap(boundaryId, a, c) {
    const b = boundaryById(boundaryId);
    let x0 = Math.min(a, c);
    let x1 = Math.max(a, c);
    x0 = Geo.clamp(snapVal(x0), b.vertices[0].x + 0.05, b.vertices[b.vertices.length - 1].x - 0.05);
    x1 = Geo.clamp(snapVal(x1), b.vertices[0].x + 0.05, b.vertices[b.vertices.length - 1].x - 0.05);
    if (x1 - x0 < 0.2) {
      setSaveStatus('未见段太短（至少 0.2 格），未创建');
      return;
    }
    b.gaps = b.gaps || [];
    // 与已有缺口合并，绝不覆盖未知段
    const merged = [];
    for (const g of b.gaps) {
      if (g.x1 < x0 || g.x0 > x1) merged.push(g);
      else { x0 = Math.min(x0, g.x0); x1 = Math.max(x1, g.x1); }
    }
    merged.push({ x0, x1 });
    merged.sort((p, q) => p.x0 - q.x0);
    b.gaps = merged;
  }

  function deleteVertex(bid, index) {
    const b = boundaryById(bid);
    if (b.vertices.length <= 2) {
      setSaveStatus('每条边界至少保留两个顶点');
      return;
    }
    b.vertices.splice(index, 1);
    selected = { type: 'boundary', boundaryId: bid, index: null };
    render();
  }

  function nearestBoundary(px, py) {
    let best = null;
    let bestD = 26; // 像素热区
    for (const b of model.boundaries) {
      for (let i = 0; i < b.vertices.length - 1; i++) {
        const a = b.vertices[i];
        const c = b.vertices[i + 1];
        const d = distToSegment(px, py, toX(a.x), toY(a.y), toX(c.x), toY(c.y));
        if (d < bestD) { bestD = d; best = b; }
      }
    }
    return best;
  }

  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const L2 = dx * dx + dy * dy;
    const t = L2 ? Geo.clamp(((px - ax) * dx + (py - ay) * dy) / L2, 0, 1) : 0;
    const qx = ax + t * dx;
    const qy = ay + t * dy;
    return Math.hypot(px - qx, py - qy);
  }

  function setProbe(x) {
    model.probeX = Math.round(Geo.clamp(x, 0, 10) * 100) / 100;
    render();
  }

  // ---------- 侧栏事件委托 ----------
  document.addEventListener('click', (ev) => {
    const jump = ev.target.closest('[data-jump-x]');
    if (jump) {
      setProbe(Number(jump.getAttribute('data-jump-x')));
      return;
    }
    const delGap = ev.target.closest('[data-del-gap-bid]');
    if (delGap) {
      const bid = delGap.dataset.delGapBid;
      const x0 = Number(delGap.dataset.delGapX0);
      const b = boundaryById(bid);
      if (b) b.gaps = (b.gaps || []).filter((g) => Math.abs(g.x0 - x0) > 1e-9);
      render();
    }
  });

  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'probe-range') setProbe(Number(ev.target.value));
    if (ev.target.id === 'probe-num') {
      const v = Number(ev.target.value);
      if (v >= 0 && v <= 10) setProbe(v);
    }
    if (ev.target.dataset && ev.target.dataset.layer) {
      const layer = model.layers.find((l) => l.id === ev.target.dataset.layer);
      if (layer && ev.target.value.trim()) layer.label = ev.target.value.trim();
      Store.save(model);
      // 只刷新依赖颜色/编号的部分，不重建输入框，避免抢焦点
      const scans = Geo.scanModel(model);
      renderSidebar(scans, layerColorIndex());
    }
  });

  document.addEventListener('change', (ev) => {
    if (ev.target.id === 'snap') render();
    if (ev.target.id === 'import-file') {
      const file = ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = Store.validate(JSON.parse(reader.result));
          model = parsed;
          selected = { type: null, boundaryId: null, index: null };
          render();
          setSaveStatus('导入成功，三态与观察位置已恢复');
        } catch (e) {
          alert('导入失败：' + e.message);
        }
      };
      reader.readAsText(file);
      ev.target.value = '';
    }
  });

  // ---------- 工具按钮 ----------
  const HINTS = {
    probe: '在图上单击或横向拖动橙色观察线，右侧读取该位置从顶到底每一层的厚度。',
    edit: '拖动顶点改形；双击边线加顶点，双击顶点删顶点；端点只能沿边界移动。',
    gap: '在边线上横向拖出一段“未见”缺口；拖动缺口两端调整；缺口数据独立，拖顶点不会补线。'
  };
  document.querySelectorAll('.tool').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
    btn.addEventListener('click', () => {
      mode = btn.dataset.mode;
      document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b === btn));
      $('mode-hint').textContent = HINTS[mode];
      selected = { type: null, boundaryId: null, index: null };
      render();
    });
  });
  $('mode-hint').textContent = HINTS[mode];
  // 启动参数 ?mode=edit|gap 在 HINTS 定义之后应用，避免 const 暂时性死区
  const bootMode = bootParams.get('mode');
  if (bootMode === 'edit' || bootMode === 'gap') {
    document.querySelector(`.tool[data-mode="${bootMode}"]`).click();
  }

  $('add-boundary').addEventListener('click', () => {
    const n = model.boundaries.length;
    const id = 'b' + n;
    const y = Geo.clamp(2 + n * 1.6, 0.5, 9.5);
    model.boundaries.push({ id, vertices: [{ x: 0, y }, { x: 10, y }], gaps: [] });
    const last = model.layers[model.layers.length - 1];
    model.layers.push({
      id: 'L' + model.layers.length,
      upperId: last ? last.lowerId : model.boundaries[n - 1].id,
      lowerId: id,
      label: '层' + (model.layers.length + 1)
    });
    render();
  });

  $('del-boundary').addEventListener('click', () => {
    if (model.boundaries.length <= 2) {
      setSaveStatus('至少保留两条边界（一层）');
      return;
    }
    const removed = model.boundaries.pop();
    model.layers = model.layers.filter((l) => l.upperId !== removed.id && l.lowerId !== removed.id);
    render();
  });

  $('sample-wedge').addEventListener('click', () => { model = Store.sampleWedge(); render(); });
  $('sample-cross').addEventListener('click', () => { model = Store.sampleCross(); render(); });

  $('export-btn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(model, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'section-check-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('import-btn').addEventListener('click', () => $('import-file').click());

  $('theme-btn').addEventListener('click', () => {
    document.body.dataset.theme = document.body.dataset.theme === 'light' ? 'dark' : 'light';
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.target.tagName === 'INPUT') return;
    const map = { '1': 'probe', '2': 'edit', '3': 'gap' };
    if (map[ev.key]) document.querySelector(`.tool[data-mode="${map[ev.key]}"]`).click();
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && selected.type === 'vertex') {
      deleteVertex(selected.boundaryId, selected.index);
    }
  });

  render();
})();
