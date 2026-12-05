/**
 * 界面主逻辑：纯渲染 + 事件委托，所有乐理计算都在 lib/ 内完成并经过测试。
 */

import { BUILTIN_SCORES } from './lib/scores';
import {
  KEY_CENTERS,
  formatJianpu,
  keyRootOffset,
  midiToPitchName,
  prefersFlat,
} from './lib/theory';
import {
  boundaryTies,
  cloneScore,
  collectTies,
  midiAt,
  scoreLength,
  zoneAt,
  type Score,
} from './lib/model';
import {
  checkRanges,
  keyShiftSemitones,
  shiftOctave,
  slideBoundary,
  transposeZone,
  type NoteChange,
  type RangeViolation,
  type TieChange,
  type TiePolicy,
  type TransposeMode,
} from './lib/engine';
import { playSequence, playTieCheck, playTone } from './lib/audio';
import {
  downloadText,
  exportJson,
  renderBundleText,
  renderScoreText,
  type ExportBundle,
} from './lib/export';

interface AppState {
  original: Score;
  working: Score;
  mode: TransposeMode;
  tiePolicy: TiePolicy;
  targetKey: string;
  selectedZone: number;
  /** 最近一次移调的逐音变化（用于高亮与对照表） */
  lastChanges: NoteChange[];
  lastTieChanges: TieChange[];
  /** 最近一次操作受影响的连接位置（from->to 字符串集合） */
  hitTies: Set<string>;
  violations: RangeViolation[];
  /** 滑边界后需要提示的连接说明 */
  boundaryNotice: string[];
}

const keyOf = (score: Score, p: number) => zoneAt(score, p).key;
const tieKey = (voiceId: string, from: number, to: number) => `${voiceId}:${from}->${to}`;

const state: AppState = {
  original: cloneScore(BUILTIN_SCORES[0]),
  working: cloneScore(BUILTIN_SCORES[0]),
  mode: 'keep-pitch',
  tiePolicy: 'connect',
  targetKey: 'G',
  selectedZone: 1,
  lastChanges: [],
  lastTieChanges: [],
  hitTies: new Set(),
  violations: [],
  boundaryNotice: [],
};

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`缺少节点 #${id}`);
  return node;
}

// ---------- 渲染：控制条 ----------

function renderControls(): void {
  const score = state.working;
  el('panel-controls').innerHTML = `
    <h2>① 选谱与移调设置</h2>
    <div class="controls">
      <div class="field">
        <label>内置谱面</label>
        <select data-action="load-score">
          ${BUILTIN_SCORES.map((s, i) =>
            `<option value="${i}" ${s.title === state.original.title ? 'selected' : ''}>${s.title}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>要移调的区（其它区保持原状）</label>
        <select data-action="pick-zone">
          ${score.zones
            .map((z, i) => `<option value="${i}" ${i === state.selectedZone ? 'selected' : ''}>区${i + 1}：位置 ${z.start + 1}-${z.end}（1=${z.key}）</option>`)
            .join('')}
        </select>
      </div>
      <div class="field">
        <label>目标调中心</label>
        <select data-action="pick-target">
          ${KEY_CENTERS.map((k) => `<option value="${k}" ${k === state.targetKey ? 'selected' : ''}>1=${k}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>移调方式</label>
        <div class="radio-group">
          <label><input type="radio" name="mode" value="keep-pitch" ${state.mode === 'keep-pitch' ? 'checked' : ''}> 保留听到的音高</label>
          <label><input type="radio" name="mode" value="keep-degree" ${state.mode === 'keep-degree' ? 'checked' : ''}> 音级随调走</label>
        </div>
      </div>
      <div class="field">
        <label>跨界延音</label>
        <div class="radio-group">
          <label><input type="radio" name="tie" value="connect" ${state.tiePolicy === 'connect' ? 'checked' : ''}> 保持连贯</label>
          <label><input type="radio" name="tie" value="break" ${state.tiePolicy === 'break' ? 'checked' : ''}> 断开</label>
        </div>
      </div>
      <button data-action="apply-transpose">执行移调</button>
      <button class="secondary" data-action="reset">恢复原谱</button>
    </div>
    <p class="score-meta" id="shift-hint"></p>
  `;
}

function renderShiftHint(): void {
  const zone = state.working.zones[state.selectedZone];
  const shift = keyShiftSemitones(zone.key, state.targetKey);
  const sign = shift > 0 ? `+${shift}` : `${shift}`;
  el('shift-hint').textContent =
    shift === 0
      ? `区${state.selectedZone + 1} 已是 1=${state.targetKey}，执行后只重新检查音域。`
      : `参考音：1=${zone.key}（主音 ${midiToPitchName(60 + keyRootOffset(zone.key))}）→ ` +
        `1=${state.targetKey}（主音 ${midiToPitchName(60 + keyRootOffset(state.targetKey))}），` +
        `音级随调走时整体平移 ${sign} 个半音；保留音高模式则实际音高不变、只改简谱拼写。`;
}

// ---------- 渲染：谱面 ----------

function renderScore(): void {
  const score = state.working;
  const length = scoreLength(score);
  const violationSet = new Map(state.violations.map((v) => [`${v.voiceId}:${v.position}`, v]));
  const changeMap = new Map(state.lastChanges.map((c) => [`${c.voiceId}:${c.position}`, c]));

  const zoneBand = `
    <tr class="zone-band">
      <th>调中心分区</th>
      ${score.zones
        .map((z, zi) =>
          `<td class="${zi % 2 === 0 ? 'zone-c' : 'zone-alt'}" colspan="${z.end - z.start}">
             1=${z.key}${z.marker ? `<span class="zone-marker">${z.marker}</span>` : '<span class="zone-marker">起始调</span>'}
           </td>`)
        .join('')}
    </tr>`;

  const head = `
    <thead>
      ${zoneBand}
      <tr><th>位置 / 声部</th>${Array.from({ length }, (_, p) => `<th>${p + 1}</th>`).join('')}</tr>
    </thead>`;

  const rows = score.voices
    .map((voice) => {
      const cells = Array.from({ length }, (_, p) => {
        const note = score.notes[voice.id][p];
        const midi = midiAt(score, voice.id, p);
        const key = keyOf(score, p);
        const v = violationSet.get(`${voice.id}:${p}`);
        const c = changeMap.get(`${voice.id}:${p}`);
        const tieHit = note.tieToNext && state.hitTies.has(tieKey(voice.id, p, p + 1));
        const cls = [
          v ? 'cell-out' : '',
          c ? 'cell-changed' : '',
          tieHit ? 'cell-tie-hit' : '',
        ].join(' ').trim();
        const tie = note.tieToNext ? '<span class="tie-mark">⌒</span>' : '';
        const pitchLabel = v
          ? `${midiToPitchName(midi, prefersFlat(key))} ⚠超${v.semitonesOver}半音`
          : midiToPitchName(midi, prefersFlat(key));
        return `<td class="${cls}">
          ${tie}
          <div class="jianpu">${formatJianpu(note.degree, note.octave, note.accidental)}</div>
          <span class="pitch">${pitchLabel}</span>
          <div>
            <button class="small secondary" data-action="play-note" data-voice="${voice.id}" data-pos="${p}">听</button>
            <button class="small secondary" data-action="oct-up" data-voice="${voice.id}" data-pos="${p}" title="单独升高八度">↑8</button>
            <button class="small secondary" data-action="oct-down" data-voice="${voice.id}" data-pos="${p}" title="单独降低八度">↓8</button>
          </div>
        </td>`;
      }).join('');
      return `<tr><th>${voice.name}<br><span class="pitch">${rangeText(voice.range.min)}~${rangeText(voice.range.max)}</span></th>${cells}</tr>`;
    })
    .join('');

  el('panel-score').innerHTML = `
    <h2>② 谱面对照（简谱 + 实际音高）</h2>
    <p class="score-meta">${score.description}</p>
    <div class="score-wrap">
      <table class="score">${head}<tbody>${rows}</tbody></table>
    </div>
    <div class="legend">
      <span class="lg-changed">本次移调改动的位置</span>
      <span class="lg-out">超出声部音域（标半音差）</span>
      <span class="lg-tie">受影响的延音连接</span>
    </div>
    <h3>整行试听与跨界延音</h3>
    <div id="tie-buttons"></div>
  `;
  renderTieButtons();
}

function rangeText(midi: number | null): string {
  return midi === null ? '不限' : midiToPitchName(midi);
}

function renderTieButtons(): void {
  const score = state.working;
  const ties = collectTies(score);
  const box = el('tie-buttons');
  if (ties.length === 0) {
    box.innerHTML = '<p class="empty">本谱没有延音连接。</p>';
    return;
  }
  box.innerHTML = ties
    .map((t) => {
      const voice = score.voices.find((v) => v.id === t.voiceId)!;
      const fromMidi = midiAt(score, t.voiceId, t.from);
      const toMidi = midiAt(score, t.voiceId, t.to);
      const status = t.crossesBoundary
        ? t.samePitch
          ? '跨界·同音连贯'
          : '跨界·两端错位'
        : '区内连接';
      const cls = t.crossesBoundary && !t.samePitch ? 'warn' : '';
      return `<div style="margin:4px 0">
        <button class="small secondary" data-action="play-tie" data-voice="${t.voiceId}" data-from="${t.from}" data-to="${t.to}">
          核对 ${voice.name} 位置${t.from + 1}→${t.to + 1}
        </button>
        <span class="pitch" style="color:${cls === 'warn' ? 'var(--warn)' : 'var(--muted)'}">
          ${status}：${midiToPitchName(fromMidi)} / ${midiToPitchName(toMidi)}
        </span>
      </div>`;
    })
    .join('');
}

// ---------- 渲染：变化对照 ----------

function renderChanges(): void {
  const box = el('panel-changes');
  const notes = state.lastChanges;
  if (notes.length === 0 && state.lastTieChanges.length === 0) {
    box.innerHTML = `<h2>③ 修改前后参考音</h2><p class="empty">还没有执行移调。选好区与目标调后点“执行移调”，这里会列出每个音改前/改后的简谱与实际音高。</p>`;
    return;
  }
  const rows = notes
    .map((c) => {
      const voice = state.working.voices.find((v) => v.id === c.voiceId)!;
      const reason = c.reason === 'transpose' ? '移调' : '延音对齐';
      return `<li class="${c.before.midi === c.after.midi ? '' : 'good'}">
        <span class="tag ${c.reason}">${reason}</span>
        ${voice.name} · 位置${c.position + 1}：
        ${formatJianpu(c.before.degree, c.before.octave, c.before.accidental)}（${c.before.pitchName}）
        →
        <strong>${formatJianpu(c.after.degree, c.after.octave, c.after.accidental)}</strong>（${c.after.pitchName}）
        ${c.before.midi === c.after.midi ? '｜实际音高不变' : `｜音高差 ${c.after.midi - c.before.midi} 半音`}
      </li>`;
    })
    .join('');
  const ties = state.lastTieChanges
    .map((t) => `<li class="info"><span class="tag ${t.action}">${tieActionLabel(t.action)}</span>${t.detail}</li>`)
    .join('');
  box.innerHTML = `
    <h2>③ 修改前后参考音（未选区不在列表中）</h2>
    <ul class="report">${rows}${ties}</ul>`;
}

function tieActionLabel(action: TieChange['action']): string {
  return action === 'broken' ? '已断开' : action === 'kept' ? '保持连贯' : '重新对齐';
}

// ---------- 渲染：音域 ----------

function renderViolations(): void {
  const box = el('panel-range');
  const score = state.working;
  const rows = state.violations
    .map(
      (v) => `<li class="warn">
        ${v.voiceName} · 位置${v.position + 1} 的 ${v.pitchName}
        ${v.bound === 'max' ? '高于' : '低于'}音域${v.bound === 'max' ? '上界' : '下界'} ${v.limitName}，
        <strong>相差 ${v.semitonesOver} 个半音</strong>
        <button class="small secondary" data-action="play-note" data-voice="${v.voiceId}" data-pos="${v.position}">听这个音</button>
      </li>`,
    )
    .join('');
  const rangeEditors = score.voices
    .map(
      (v) => `<div class="range-row">
        <strong style="min-width:64px">${v.name}</strong>
        下限 <input type="number" data-action="range-min" data-voice="${v.id}" value="${v.range.min ?? ''}" placeholder="不限">
        上限 <input type="number" data-action="range-max" data-voice="${v.id}" value="${v.range.max ?? ''}" placeholder="不限">
        <span class="pitch">（MIDI 数值，如 60=C4）</span>
      </div>`,
    )
    .join('');
  box.innerHTML = `
    <h2>④ 声部音域与出界检查</h2>
    ${rangeEditors}
    <h3>出界音（转调后自动重算）</h3>
    ${state.violations.length ? `<ul class="report">${rows}</ul>` : '<p class="empty">当前所有音都在各声部音域内。</p>'}
  `;
}

// ---------- 渲染：边界滑动 ----------

function renderBoundary(): void {
  const score = state.working;
  const sliders = score.zones
    .slice(1)
    .map((z, zi) => {
      const idx = zi + 1;
      const prev = score.zones[idx - 1];
      return `<div class="range-row">
        <strong style="min-width:150px">区${idx + 1}（1=${z.key}）起始边界</strong>
        <input type="range" min="${prev.start + 1}" max="${z.end - 1}" value="${z.start}"
          data-action="slide-boundary" data-zone="${idx}">
        <span class="pitch" id="boundary-label-${idx}">当前分界在位置 ${z.start} 与 ${z.start + 1} 之间</span>
      </div>`;
    })
    .join('');
  const notices = state.boundaryNotice.map((t) => `<li class="info">${t}</li>`).join('');
  el('panel-boundary').innerHTML = `
    <h2>⑤ 滑动换调边界</h2>
    <p class="score-meta">滑动只改变“由哪个调中心解释记号”，简谱记号本身不动；松开后会提示受影响的延音连接。</p>
    ${sliders}
    <ul class="report">${notices || '<li class="empty">尚未滑动边界。</li>'}</ul>
  `;
}

// ---------- 渲染：同名异音示例 ----------

function renderExamples(): void {
  const score = state.original;
  const ties = boundaryTies(score);
  // 同名异音：找两个位置音级相同但 MIDI 不同的例子
  const examples: { positions: [number, number]; degree: number }[] = [];
  const line = score.notes[score.voices[0].id];
  for (let i = 0; i < line.length; i++) {
    for (let j = i + 1; j < line.length; j++) {
      if (
        line[i].degree === line[j].degree &&
        line[i].octave === line[j].octave &&
        line[i].accidental === line[j].accidental &&
        midiAt(score, score.voices[0].id, i) !== midiAt(score, score.voices[0].id, j) &&
        zoneAt(score, i).key !== zoneAt(score, j).key
      ) {
        examples.push({ positions: [i, j], degree: line[i].degree });
      }
    }
  }
  const picked = examples.slice(0, 2);
  const voiceId = score.voices[0].id;
  const html = picked
    .map((e) => {
      const [a, b] = e.positions;
      return `<li>
        简谱音级都是 <strong>${e.degree}</strong>：
        位置${a + 1}（1=${zoneAt(score, a).key}，记号 ${formatJianpu(line[a].degree, line[a].octave, line[a].accidental)}）实际唱 ${midiToPitchName(midiAt(score, voiceId, a))}，
        位置${b + 1}（1=${zoneAt(score, b).key}，记号 ${formatJianpu(line[b].degree, line[b].octave, line[b].accidental)}）实际唱 ${midiToPitchName(midiAt(score, voiceId, b))}
        <button class="small secondary" data-action="play-pair" data-a="${a}" data-b="${b}">对比试听</button>
      </li>`;
    })
    .join('');
  const tieHtml = ties
    .map(
      (t) => `<li>
        ${score.voices.find((v) => v.id === t.voiceId)!.name} 位置${t.from + 1}→${t.to + 1} 跨界延音：
        ${midiToPitchName(midiAt(score, t.voiceId, t.from))} 连到 ${midiToPitchName(midiAt(score, t.voiceId, t.to))}
        （${t.samePitch ? '同音高，拼写随调改变' : '两端音高不同'}）
        <button class="small secondary" data-action="play-tie" data-voice="${t.voiceId}" data-from="${t.from}" data-to="${t.to}">核对</button>
      </li>`,
    )
    .join('');
  el('panel-examples').innerHTML = `
    <h2>⑥ 同名异音与跨界延音示例（取自原谱）</h2>
    <h3>看起来同一音级、实际音高不同</h3>
    <ul class="report">${html || '<li class="empty">本谱未出现该情况。</li>'}</ul>
    <h3>跨界延音</h3>
    <ul class="report">${tieHtml || '<li class="empty">本谱没有跨界延音。</li>'}</ul>
  `;
}

function renderAll(): void {
  renderControls();
  renderShiftHint();
  renderScore();
  renderChanges();
  renderViolations();
  renderBoundary();
  renderExamples();
}

// ---------- 操作 ----------

function applyTranspose(): void {
  const result = transposeZone(
    state.working,
    state.selectedZone,
    state.targetKey,
    state.mode,
    state.tiePolicy,
  );
  state.working = result.score;
  state.lastChanges = result.changes;
  state.lastTieChanges = result.tieChanges;
  state.violations = result.violations;
  state.hitTies = new Set(result.tieChanges.map((t) => tieKey(t.voiceId, t.from, t.to)));
  state.boundaryNotice = [];
  renderAll();
}

function resetScore(): void {
  state.working = cloneScore(state.original);
  state.lastChanges = [];
  state.lastTieChanges = [];
  state.hitTies = new Set();
  state.violations = checkRanges(state.working);
  state.boundaryNotice = [];
  renderAll();
}

function loadScore(index: number): void {
  state.original = cloneScore(BUILTIN_SCORES[index]);
  state.working = cloneScore(state.original);
  state.selectedZone = Math.min(state.selectedZone, state.working.zones.length - 1);
  state.targetKey = state.working.zones[state.selectedZone].key === 'C'
    ? 'G'
    : state.working.zones[state.selectedZone].key;
  state.lastChanges = [];
  state.lastTieChanges = [];
  state.hitTies = new Set();
  state.violations = checkRanges(state.working);
  state.boundaryNotice = [];
  renderAll();
}

function moveOctave(voiceId: string, pos: number, dir: 1 | -1): void {
  const result = shiftOctave(state.working, voiceId, [pos], dir);
  state.working = result.score;
  state.violations = checkRanges(state.working);
  state.hitTies = new Set(result.affectedTies.map((t) => tieKey(t.voiceId, t.from, t.to)));
  if (result.affectedTies.length) {
    state.boundaryNotice = result.affectedTies.map(
      (t) => `八度移动影响了连接 位置${t.from + 1}→${t.to + 1}：` +
        `${t.samePitch ? '两端仍同音' : '两端已错开，可用“核对”试听'}（${t.crossesBoundary ? '跨界' : '区内'}）`,
    );
  }
  renderAll();
}

function doSlideBoundary(zoneIdx: number, newStart: number, live = false): void {
  const result = slideBoundary(state.working, zoneIdx, newStart);
  state.working = result.score;
  state.violations = checkRanges(state.working);
  state.hitTies = new Set(result.affectedTies.map((t) => tieKey(t.voiceId, t.from, t.to)));
  state.boundaryNotice = result.affectedTies.map((t) => {
    const head = `连接 位置${t.from + 1}→${t.to + 1}（${t.crossesBoundary ? '现在跨界' : '现在同在一个区内'}）：`;
    return head + (t.samePitch ? '两端实际音高仍一致' : `两端音高变为 ${midiToPitchName(midiAt(state.working, t.voiceId, t.from))} 与 ${midiToPitchName(midiAt(state.working, t.voiceId, t.to))}`);
  });
  if (result.repitched.length) {
    state.boundaryNotice.unshift(
      `位置 ${result.repitched.map((r) => r.position + 1).join('、')} 换了调中心解释，实际音高已变化（简谱记号未动）。`,
    );
  }
  // 拖动中只刷新提示文字，避免替换滑块节点导致拖拽中断；松手（change）才全量重绘
  const label = document.getElementById(`boundary-label-${zoneIdx}`);
  if (label) label.textContent = `当前分界在位置 ${newStart} 与 ${newStart + 1} 之间`;
  if (!live) renderAll();
}

function setRange(voiceId: string, bound: 'min' | 'max', raw: string): void {
  const voice = state.working.voices.find((v) => v.id === voiceId)!;
  const value = raw.trim() === '' ? null : Number(raw);
  voice.range[bound] = Number.isFinite(value) ? value : null;
  state.violations = checkRanges(state.working);
  renderAll();
}

function doExport(kind: 'json' | 'text'): void {
  const bundle: ExportBundle = {
    exportedAt: new Date().toISOString(),
    original: state.original,
    transposed: state.lastChanges.length ? state.working : null,
    violations: state.violations,
    tieChanges: state.lastTieChanges,
  };
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  if (kind === 'json') {
    downloadText(`jianpu-${stamp}.json`, exportJson(bundle));
  } else {
    downloadText(`jianpu-${stamp}.txt`, renderBundleText(bundle), 'text/plain');
  }
}

// ---------- 事件委托 ----------

function onClick(e: MouseEvent): void {
  const target = (e.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
  if (!target) return;
  const action = target.dataset.action!;
  const ds = target.dataset;
  switch (action) {
    case 'apply-transpose': applyTranspose(); break;
    case 'reset': resetScore(); break;
    case 'play-note': playTone(midiAt(state.working, ds.voice!, Number(ds.pos))); break;
    case 'oct-up': moveOctave(ds.voice!, Number(ds.pos), 1); break;
    case 'oct-down': moveOctave(ds.voice!, Number(ds.pos), -1); break;
    case 'play-tie':
      playTieCheck(
        midiAt(state.working, ds.voice!, Number(ds.from)),
        midiAt(state.working, ds.voice!, Number(ds.to)),
      );
      break;
    case 'play-pair': {
      const voiceId = state.working.voices[0].id;
      playSequence([midiAt(state.working, voiceId, Number(ds.a)), midiAt(state.working, voiceId, Number(ds.b))], 0.55);
      break;
    }
    case 'export-json': doExport('json'); break;
    case 'export-text': doExport('text'); break;
    case 'export-original-text':
      downloadText('jianpu-original.txt', renderScoreText(state.original), 'text/plain');
      break;
    default: break;
  }
}

function onChange(e: Event): void {
  const target = e.target as HTMLElement;
  if (!(target instanceof HTMLSelectElement) && !(target instanceof HTMLInputElement)) return;
  // 单选框没有 data-action，按 name 处理
  if (target instanceof HTMLInputElement && target.name === 'mode') {
    state.mode = target.value as TransposeMode;
    return;
  }
  if (target instanceof HTMLInputElement && target.name === 'tie') {
    state.tiePolicy = target.value as TiePolicy;
    return;
  }
  const action = target.dataset.action;
  if (!action) return;
  switch (action) {
    case 'load-score': loadScore(Number((target as HTMLSelectElement).value)); break;
    case 'pick-zone':
      state.selectedZone = Number((target as HTMLSelectElement).value);
      renderShiftHint();
      break;
    case 'pick-target':
      state.targetKey = (target as HTMLSelectElement).value;
      renderShiftHint();
      break;
    case 'range-min': setRange(target.dataset.voice!, 'min', (target as HTMLInputElement).value); break;
    case 'range-max': setRange(target.dataset.voice!, 'max', (target as HTMLInputElement).value); break;
    case 'slide-boundary':
      // 松手时全量重绘一次（拖动过程由 input 事件做轻量更新）
      doSlideBoundary(Number(target.dataset.zone), Number((target as HTMLInputElement).value));
      break;
    default: break;
  }
}
export function start(): void {
  el('app').innerHTML = `
    <header class="app-header">
      <h1>简谱移调对照台 <span style="font-size:12px;color:var(--muted)">本地运行 · 数据不出浏览器</span></h1>
      <p>分区设调中心 → 选段移调（保留音高 / 音级随调）→ 核对跨界延音 → 检查音域 → 导出排练稿</p>
    </header>
    <main>
      <section class="panel" id="panel-controls"></section>
      <section class="panel" id="panel-score"></section>
      <div class="two-col">
        <section class="panel" id="panel-changes"></section>
        <section class="panel" id="panel-range"></section>
      </div>
      <section class="panel" id="panel-boundary"></section>
      <section class="panel" id="panel-examples"></section>
      <section class="panel">
        <h2>⑦ 导出排练稿</h2>
        <div class="controls">
          <button data-action="export-text">导出原谱+移调谱（文本 .txt）</button>
          <button class="secondary" data-action="export-json">导出结构化数据（.json）</button>
          <button class="secondary" data-action="export-original-text">只导出原谱文本</button>
        </div>
      </section>
    </main>
  `;
  state.violations = checkRanges(state.working);
  document.addEventListener('click', onClick);
  document.addEventListener('change', onChange);
  document.addEventListener('input', (e) => {
    // 拖动过程中做轻量更新，不替换滑块节点；普通输入框的提交走 change
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.dataset.action === 'slide-boundary') {
      doSlideBoundary(Number(t.dataset.zone), Number(t.value), true);
    }
  });
  renderAll();
}
