/*
 * 乐谱翻页展开逻辑
 * 输入: 乐谱(页->小节范围) + 演奏标记(反复/返始/跳过)
 * 输出: 展开后的小节访问序列 visits, 以及按页分组的翻页事件 events
 * 校验失败时返回 errors, 调用方应保留上一份可用展开结果
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ScoreLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_VISITS = 5000; // 防无限循环

  function pageOfMeasure(score, m) {
    for (const p of score.pages) {
      if (m >= p.from && m <= p.to) return p;
    }
    return null;
  }

  function describe(d) {
    if (d.type === 'repeat') return `反复段 第${d.from}–${d.to}小节 ×${d.times}`;
    if (d.type === 'dacapo') return `返始 在第${d.at}小节后回到第${d.to}小节`;
    if (d.type === 'skip') return `跳过 第${d.from}–${d.to}小节`;
    return JSON.stringify(d);
  }

  // 校验标记; 返回错误字符串数组(每条指明具体指令)
  function validate(score, directives) {
    const errors = [];
    const total = score.totalMeasures;
    const repeats = directives.filter(d => d.type === 'repeat');

    for (const d of directives) {
      const name = describe(d);
      const inRange = v => Number.isInteger(v) && v >= 1 && v <= total;
      if (d.type === 'repeat') {
        if (!inRange(d.from) || !inRange(d.to)) {
          errors.push(`「${name}」: 小节超出范围, 全曲共 ${total} 小节`);
        } else if (d.from > d.to) {
          errors.push(`「${name}」: 起点第${d.from}小节在终点第${d.to}小节之后`);
        }
        if (!Number.isInteger(d.times) || d.times < 2) {
          errors.push(`「${name}」: 次数须为 ≥2 的整数`);
        }
      } else if (d.type === 'dacapo') {
        if (!inRange(d.at)) {
          errors.push(`「${name}」: 执行位置第${d.at}小节不存在, 全曲共 ${total} 小节`);
        }
        if (!inRange(d.to)) {
          errors.push(`「${name}」: 目标第${d.to}小节不存在, 全曲共 ${total} 小节`);
        }
      } else if (d.type === 'skip') {
        if (!inRange(d.from) || !inRange(d.to)) {
          errors.push(`「${name}」: 小节超出范围, 全曲共 ${total} 小节`);
        } else if (d.from > d.to) {
          errors.push(`「${name}」: 起点第${d.from}小节在终点第${d.to}小节之后`);
        }
      } else {
        errors.push(`未知标记类型: ${d.type}`);
      }
    }

    // 反复段互相穿插: a.from < b.from <= a.to < b.to
    for (let i = 0; i < repeats.length; i++) {
      for (let j = i + 1; j < repeats.length; j++) {
        const a = repeats[i], b = repeats[j];
        const interleave =
          (a.from < b.from && b.from <= a.to && a.to < b.to) ||
          (b.from < a.from && a.from <= b.to && b.to < a.to);
        if (interleave) {
          errors.push(
            `反复段互相穿插: 「${describe(a)}」与「${describe(b)}」的范围交叉, 无法确定演奏顺序`
          );
        }
      }
    }
    return errors;
  }

  // 展开为小节访问序列; 校验失败时 { visits: null, errors }
  function expand(score, directives) {
    const errors = validate(score, directives);
    if (errors.length) return { visits: null, errors };

    const total = score.totalMeasures;
    const repeats = directives.filter(d => d.type === 'repeat');
    const dacapos = directives.filter(d => d.type === 'dacapo');
    const skips = directives.filter(d => d.type === 'skip');

    const visits = [];
    const playCount = new Map();  // repeat id -> 已回跳次数
    const dcFired = new Set();    // 返始只触发一次
    let m = 1;

    while (m <= total) {
      // 跳过段: 到达起点即跳到终点之后, 起点小节本身不演奏
      const sk = skips.find(s => s.from === m);
      if (sk) { m = sk.to + 1; continue; }

      if (visits.length >= MAX_VISITS) {
        return { visits: null, errors: [`展开超过 ${MAX_VISITS} 小节, 反复/返始可能构成无限循环, 请检查标记`] };
      }
      visits.push(m);

      // 返始: 到达执行小节, 回到目标小节(只触发一次), 并重置所有反复计数
      const dc = dacapos.find(d => d.at === m && !dcFired.has(d.id));
      if (dc) {
        dcFired.add(dc.id);
        playCount.clear();
        m = dc.to;
        continue;
      }

      // 反复段: 到达终点且还有剩余次数则回到起点, 并重置其内部嵌套反复的计数
      const r = repeats.find(r => r.to === m);
      if (r) {
        const used = playCount.get(r.id) || 0;
        if (used < r.times - 1) {
          playCount.set(r.id, used + 1);
          for (const inner of repeats) {
            if (inner !== r && inner.from >= r.from && inner.to <= r.to) {
              playCount.delete(inner.id);
            }
          }
          m = r.from;
          continue;
        }
      }
      m++;
    }
    return { visits, errors: [] };
  }

  // 把小节序列按页分组成翻页事件; 同一页每次出现计一个 occurrence
  function buildEvents(score, visits) {
    const events = [];
    const pageOcc = new Map();
    visits.forEach((m, idx) => {
      const p = pageOfMeasure(score, m);
      const last = events[events.length - 1];
      if (last && last.page === p.no) {
        last.to = m;
        last.endVisit = idx;
      } else {
        const occ = (pageOcc.get(p.no) || 0) + 1;
        pageOcc.set(p.no, occ);
        events.push({ page: p.no, from: m, to: m, occ, startVisit: idx, endVisit: idx });
      }
      events[events.length - 1].endVisit = idx;
    });
    return events;
  }

  // 翻页提示: 与上一事件相比页码不是 +1 时给出说明
  function turnHint(score, events, i) {
    if (i === 0) return '';
    const prev = events[i - 1], cur = events[i];
    if (cur.page === prev.page + 1) return '';
    if (cur.page <= prev.page) return `↩ 回跳到第${cur.page}页(反复/返始)`;
    const skipped = [];
    for (let pn = prev.page + 1; pn < cur.page; pn++) skipped.push(pn);
    return `⤼ 跳过第${skipped.join('、')}页`;
  }

  // 导出排练提示单文本
  function buildCueSheet(score, directives, visits, events) {
    const lines = [];
    lines.push(`排练提示单 — ${score.title}`);
    lines.push(`印刷 ${score.pages.length} 页 / ${score.totalMeasures} 小节; 展开后 ${visits.length} 小节, 翻页 ${events.length} 次`);
    lines.push('');
    lines.push('演奏标记:');
    if (!directives.length) lines.push('  (无)');
    directives.forEach(d => lines.push(`  · ${describe(d)}`));
    lines.push('');
    lines.push('实际翻页顺序:');
    events.forEach((e, i) => {
      const occ = events.filter(x => x.page === e.page).length > 1 ? `(第${e.occ}次)` : '';
      const hint = turnHint(score, events, i);
      lines.push(`  ${String(i + 1).padStart(2)}. 第${e.page}页${occ}  小节${e.from}–${e.to}${hint ? '   ' + hint : ''}`);
    });
    return lines.join('\n');
  }

  return { pageOfMeasure, describe, validate, expand, buildEvents, turnHint, buildCueSheet };
});
