/**
 * 主页面：把每个内置例子渲染成一张可交互的图（SVG）+ 读数面板。
 * 交互：点电阻块 = 拔/插；点夹子 = 选两个测试点。
 */
namespace Main {
  const SVGNS = 'http://www.w3.org/2000/svg';

  function el(tag: string, attrs: Record<string, string | number>): SVGElement {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, String(attrs[k]));
    return e;
  }

  interface ExampleState {
    def: Examples.ExampleDef;
    plugged: Record<string, boolean>;
    selected: string[]; // 测试点节点名，最多 2 个
    svg: SVGSVGElement;
    panel: HTMLElement;
  }

  const BLOCK_W = 70, BLOCK_H = 26;

  function renderExample(state: ExampleState): void {
    const { def } = state;
    const svg = state.svg;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.setAttribute('viewBox', `0 0 ${def.width} ${def.height}`);

    // 导线
    for (const w of def.wires) {
      const pts = w.path.map(p => p.join(',')).join(' ');
      svg.appendChild(el('polyline', {
        points: pts, fill: 'none', stroke: '#444', 'stroke-width': 2,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    }

    // 交叉不相连：跨桥（先擦掉竖线一小段，再画拱）
    for (const h of def.hops) {
      svg.appendChild(el('line', {
        x1: h.x, y1: h.y - 9, x2: h.x, y2: h.y + 9,
        stroke: '#fff', 'stroke-width': 5,
      }));
      svg.appendChild(el('path', {
        d: `M ${h.x} ${h.y - 8} A 8 8 0 0 1 ${h.x} ${h.y + 8}`,
        fill: 'none', stroke: '#444', 'stroke-width': 2,
      }));
    }

    // 交叉/T 型相连：实心点
    for (const d of def.dots) {
      svg.appendChild(el('circle', { cx: d.x, cy: d.y, r: 4, fill: '#444' }));
    }

    // 电阻块（可拔插）
    for (const r of def.resistors) {
      const on = state.plugged[r.id] !== false;
      const g = el('g', { cursor: 'pointer' });
      g.appendChild(el('title', {}));
      (g.firstChild as SVGElement).textContent = on ? '点击拔出' : '点击插回';

      const w = r.vertical ? BLOCK_H : BLOCK_W;
      const h = r.vertical ? BLOCK_W : BLOCK_H;
      const x0 = r.x - w / 2, y0 = r.y - h / 2;

      if (!on) {
        // 插座虚线框（原位）
        g.appendChild(el('rect', {
          x: x0, y: y0, width: w, height: h, rx: 4,
          fill: 'none', stroke: '#bbb', 'stroke-dasharray': '4 3',
        }));
      }
      const lift = on ? 0 : -14;
      const block = el('g', { transform: `translate(0 ${lift})` });
      block.appendChild(el('rect', {
        x: x0, y: y0, width: w, height: h, rx: 4,
        fill: on ? '#fff4d6' : '#f5f5f5',
        stroke: on ? '#8a6d1a' : '#aaa',
        'stroke-width': 1.5,
        'stroke-dasharray': on ? 'none' : '5 3',
        opacity: on ? 1 : 0.75,
      }));
      const t1 = el('text', {
        x: r.x, y: r.y - 1, 'text-anchor': 'middle',
        'font-size': 11, fill: on ? '#333' : '#999',
      });
      t1.textContent = r.id;
      const t2 = el('text', {
        x: r.x, y: r.y + 11, 'text-anchor': 'middle',
        'font-size': 11, 'font-weight': 'bold', fill: on ? '#333' : '#999',
      });
      t2.textContent = `${r.ohms} Ω`;
      block.appendChild(t1);
      block.appendChild(t2);
      g.appendChild(block);
      g.addEventListener('click', () => {
        state.plugged[r.id] = !on;
        update(state);
      });
      svg.appendChild(g);
    }

    // 测试夹子
    for (const c of def.clips) {
      const selIdx = state.selected.indexOf(c.node);
      const g = el('g', { cursor: 'pointer' });
      const fill = selIdx === 0 ? '#d32f2f' : selIdx === 1 ? '#1a1a1a' : '#fff';
      g.appendChild(el('circle', {
        cx: c.x, cy: c.y, r: 8,
        fill, stroke: '#333', 'stroke-width': 1.5,
      }));
      if (selIdx >= 0) {
        const tag = el('text', {
          x: c.x, y: c.y + 3.5, 'text-anchor': 'middle',
          'font-size': 9, fill: '#fff', 'font-weight': 'bold',
        });
        tag.textContent = selIdx === 0 ? '红' : '黑';
        g.appendChild(tag);
      }
      const label = el('text', {
        x: c.x + 12, y: c.y - 8, 'font-size': 13,
        'font-weight': 'bold', fill: '#1565c0',
      });
      label.textContent = c.label;
      g.appendChild(label);
      g.addEventListener('click', () => {
        const i = state.selected.indexOf(c.node);
        if (i >= 0) state.selected.splice(i, 1);
        else {
          state.selected.push(c.node);
          if (state.selected.length > 2) state.selected.shift();
        }
        update(state);
      });
      svg.appendChild(g);
    }
  }

  function clipLabel(def: Examples.ExampleDef, node: string): string {
    const c = def.clips.find(k => k.node === node);
    return c ? c.label : node;
  }

  function renderPanel(state: ExampleState): void {
    const { def } = state;
    const panel = state.panel;
    panel.innerHTML = '';

    const cond = document.createElement('div');
    cond.className = 'cond';
    cond.textContent = `统一测试条件：${Circuit.TEST_VOLTS} V 直流 · 电流单位 mA · 电阻单位 Ω`;
    panel.appendChild(cond);

    const selLine = document.createElement('div');
    selLine.className = 'sel-line';
    if (state.selected.length < 2) {
      selLine.textContent = state.selected.length === 0
        ? '请依次点击两个夹子作为测试点（红表笔、黑表笔）'
        : `红表笔已接 ${clipLabel(def, state.selected[0])}，请再选一个夹子`;
      panel.appendChild(selLine);
      return;
    }
    const [p1, p2] = state.selected;
    selLine.textContent = `测试点：${clipLabel(def, p1)} ↔ ${clipLabel(def, p2)}（换方向读数不变）`;
    panel.appendChild(selLine);

    const m = Circuit.measure(Examples.toNet(def, state.plugged), p1, p2);

    const res = document.createElement('div');
    res.className = 'result ' + m.kind;
    if (m.kind === 'ok') {
      res.textContent = `等效电阻 R = ${m.ohms.toFixed(2)} Ω`;
    } else if (m.kind === 'open') {
      res.textContent = '等效电阻 R = ∞（开路：两点间没有通路）';
    } else {
      res.textContent = '等效电阻 R = 0 Ω（两点被导线直接相连，无法施加测试电压）';
    }
    panel.appendChild(res);

    // 支路读数表
    const table = document.createElement('table');
    table.className = 'branches';
    table.innerHTML = '<tr><th>支路</th><th>阻值</th><th>状态</th><th>电流读数</th></tr>';
    for (const b of m.branches) {
      const tr = document.createElement('tr');
      const cur = !b.plugged ? '—'
        : m.kind !== 'ok' ? '—'
        : (b.currentMA ?? 0).toFixed(2) + ' mA';
      const status = b.plugged ? '已插入' : '已拔出';
      tr.innerHTML =
        `<td>${b.label}</td><td>${b.ohms} Ω</td>` +
        `<td class="${b.plugged ? 'on' : 'off'}">${status}</td><td class="cur">${cur}</td>`;
      if (b.plugged && m.kind === 'ok' && Math.abs(b.currentMA ?? 0) < 0.005) {
        tr.className = 'zero';
        tr.title = '该支路无读数';
      }
      table.appendChild(tr);
    }
    panel.appendChild(table);
  }

  function update(state: ExampleState): void {
    renderExample(state);
    renderPanel(state);
  }

  export function boot(): void {
    const root = document.getElementById('app');
    if (!root) return;
    for (const def of Examples.ALL) {
      const section = document.createElement('section');
      section.className = 'example';

      const h = document.createElement('h2');
      h.textContent = def.title;
      section.appendChild(h);

      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = def.note;
      section.appendChild(note);

      const body = document.createElement('div');
      body.className = 'body';

      const svg = document.createElementNS(SVGNS, 'svg') as SVGSVGElement;
      svg.setAttribute('width', String(def.width));
      svg.setAttribute('height', String(def.height));
      body.appendChild(svg);

      const side = document.createElement('div');
      side.className = 'side';

      const panel = document.createElement('div');
      panel.className = 'panel';
      side.appendChild(panel);

      const reset = document.createElement('button');
      reset.textContent = '全部插回 / 重选测试点';
      reset.addEventListener('click', () => {
        state.plugged = {};
        state.selected = [];
        update(state);
      });
      side.appendChild(reset);

      body.appendChild(side);
      section.appendChild(body);
      root.appendChild(section);

      const state: ExampleState = { def, plugged: {}, selected: [], svg, panel };
      update(state);
    }
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => Main.boot());
  } else {
    Main.boot();
  }
}
