/*!
 * 桌面玩具铁道 · 交会模拟引擎（纯逻辑，零依赖）
 * 同时可在浏览器（window.TrackEngine）与 Node（module.exports）中使用。
 *
 * 模型约定：
 *  - 线路由若干“区段”(section) 组成，区段是占用与计步的最小单位；
 *  - 两个道岔 S1/S2 各有两种进路：main=正线，siding=会车支线；
 *  - 每列车用 cells（按 车尾→车头 顺序排列的区段 id）表示，长度即 cells.length；
 *    长度 1 的车额外用 face 记录车头朝向的下一个区段；
 *  - 每一轮(step)所有车按该轮指令 go(前进)/back(临时倒退)/hold(原地停) 结算一次；
 *  - 道岔扳动受保护区段联锁：protection 中任一区段被任何车的头/尾占用即拒绝。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TrackEngine = factory();
  }
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var FORMAT = 'toy-railway-timeline';
  var VERSION = 1;

  // 固定优先顺序：同一轮竞争同一空段时，编号靠前的车先行。
  var PRIORITY = ['A', 'B'];

  var TRAIN_META = {
    A: { id: 'A', name: '1号车', short: 'A', color: '#e03131', soft: '#ffe3e3' },
    B: { id: 'B', name: '2号车', short: 'B', color: '#1c6dd0', soft: '#e7f1ff' }
  };

  // 区段定义。几何路径在 app.js 的 GEOM 中，这里只放逻辑信息。
  var SECTIONS = {
    W:  { id: 'W',  name: '西弯段',       code: 'W',  group: 'loop' },
    N1: { id: 'N1', name: '北直西段',     code: 'N1', group: 'loop' },
    N2: { id: 'N2', name: '北直东段',     code: 'N2', group: 'loop' },
    E:  { id: 'E',  name: '东弯段',       code: 'E',  group: 'loop' },
    M1: { id: 'M1', name: '南正线西段',   code: 'M1', group: 'main' },
    M2: { id: 'M2', name: '南正线东段',   code: 'M2', group: 'main' },
    Y1: { id: 'Y1', name: '会车支线西段', code: 'Y1', group: 'siding' },
    Y2: { id: 'Y2', name: '会车支线东段', code: 'Y2', group: 'siding' }
  };
  var SECTION_IDS = ['W', 'N1', 'N2', 'E', 'M1', 'M2', 'Y1', 'Y2'];

  // 不经过道岔的固定区段间接缝。
  var FIXED_EDGES = [
    ['W', 'N1'], ['N1', 'N2'], ['N2', 'E'],
    ['M1', 'M2'], ['Y1', 'Y2']
  ];

  // 道岔定义：stem 为岔后直股来向，main/siding 为两根可动辙叉方向；
  // protection 为该道岔的相邻保护区段（三个与道岔直接相接的区段）。
  var SWITCHES = {
    S1: {
      id: 'S1', name: '西道岔', code: 'S1',
      stem: 'W', main: 'M1', siding: 'Y1',
      protection: ['W', 'M1', 'Y1'],
      routes: {
        main: { label: '正线', detail: '西弯 W ↔ 南正西 M1' },
        siding: { label: '会车支线', detail: '西弯 W ↔ 支西 Y1' }
      }
    },
    S2: {
      id: 'S2', name: '东道岔', code: 'S2',
      stem: 'E', main: 'M2', siding: 'Y2',
      protection: ['E', 'M2', 'Y2'],
      routes: {
        main: { label: '正线', detail: '东弯 E ↔ 南正东 M2' },
        siding: { label: '会车支线', detail: '东弯 E ↔ 支东 Y2' }
      }
    }
  };
  var SWITCH_IDS = ['S1', 'S2'];

  var COMMANDS = [
    { id: 'go', label: '前进' },
    { id: 'back', label: '临时倒退' },
    { id: 'hold', label: '原地停' }
  ];

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function trainMeta(tid) { return TRAIN_META[tid]; }

  /** 当前道岔状态下，区段 sec 实际连通的相邻区段。 */
  function neighbors(sec, sw) {
    var out = [];
    function add(x) { if (x && x !== sec && out.indexOf(x) < 0) out.push(x); }
    FIXED_EDGES.forEach(function (e) {
      if (e[0] === sec) add(e[1]);
      else if (e[1] === sec) add(e[0]);
    });
    SWITCH_IDS.forEach(function (sid) {
      var def = SWITCHES[sid];
      var state = sw[sid] === 'siding' ? 'siding' : 'main';
      var branch = state === 'siding' ? def.siding : def.main;
      if (def.stem === sec) add(branch);
      else if (branch === sec) add(def.stem);
    });
    return out;
  }

  /** 汇总一轮初的占用：section -> [{train, role}] */
  function occupancyOf(trains) {
    var occ = {};
    PRIORITY.forEach(function (tid) {
      var t = trains[tid];
      if (!t) return;
      t.cells.forEach(function (sec, i) {
        var role;
        if (t.cells.length === 1) role = 'both';
        else if (i === 0) role = 'tail';
        else if (i === t.cells.length - 1) role = 'head';
        else role = 'middle';
        if (!occ[sec]) occ[sec] = [];
        occ[sec].push({ train: tid, role: role, index: i });
      });
    });
    return occ;
  }

  function roleLabel(role) {
    return role === 'head' ? '车头' : role === 'tail' ? '车尾' : role === 'both' ? '车头/车尾' : '车身';
  }

  /** 道岔联锁检查：返回占用保护段的明细（空数组表示可扳动）。 */
  function switchBlockers(sid, frame) {
    var def = SWITCHES[sid];
    var occ = occupancyOf(frame.trains);
    var blockers = [];
    def.protection.forEach(function (sec) {
      (occ[sec] || []).forEach(function (o) {
        blockers.push({
          section: sec,
          sectionName: SECTIONS[sec].name,
          train: o.train,
          trainName: TRAIN_META[o.train].name,
          color: TRAIN_META[o.train].color,
          role: o.role,
          roleLabel: roleLabel(o.role)
        });
      });
    });
    return blockers;
  }

  /** 计算单车本轮的移动意向（不做冲突仲裁）。 */
  function planMove(train, cmd, sw) {
    if (cmd === 'hold') return { status: 'hold', target: null };
    var cells = train.cells;
    var L = cells.length;

    if (cmd === 'go') {
      var head = cells[L - 1];
      var behind = L >= 2 ? cells[L - 2] : (train.face || null);
      var cand = neighbors(head, sw).filter(function (n) { return n !== behind; });
      if (L === 1 && train.face && neighbors(head, sw).indexOf(train.face) >= 0) {
        return { status: 'ready', target: train.face };
      }
      if (cand.length === 1) return { status: 'ready', target: cand[0] };
      if (cand.length === 0) return { status: 'blocked-route', target: null, reason: '前方进路不通（道岔位置不对或已是尽头）' };
      return { status: 'ready', target: cand[0] };
    }

    if (cmd === 'back') {
      var tail = cells[0];
      var ahead = L >= 2 ? cells[1] : (train.face || null);
      var backCand = neighbors(tail, sw).filter(function (n) { return n !== ahead; });
      if (backCand.length === 1) return { status: 'ready', target: backCand[0], dir: 'back' };
      if (backCand.length === 0) return { status: 'blocked-route', target: null, reason: '后方没有可退的区段' };
      return { status: 'ready', target: backCand[0], dir: 'back' };
    }

    return { status: 'hold', target: null };
  }

  /** 执行一次平移，返回新车状态。 */
  function applyShift(train, cmd, target, sw) {
    var t = clone(train);
    var cells = t.cells;
    var L = cells.length;
    if (cmd === 'go') {
      if (L >= 2) {
        t.cells = cells.slice(1).concat([target]);
      } else {
        var old = cells[0];
        t.cells = [target];
        var cont = neighbors(target, sw).filter(function (n) { return n !== old; });
        t.face = cont.length === 1 ? cont[0] : null;
      }
    } else if (cmd === 'back') {
      if (L >= 2) {
        t.cells = [target].concat(cells.slice(0, L - 1));
      } else {
        var from = cells[0];
        t.cells = [target];
        // 单节车倒退后，车头朝向不变，即朝刚离开的区段。
        t.face = from;
      }
    }
    return t;
  }

  /**
   * 结算一轮：所有车按 action 同时提出意向，再做占用判定与同段竞争仲裁。
   * 返回 { trains, report }；不修改入参。
   */
  function advance(prevFrame, action) {
    var sw = prevFrame.sw;
    var trains = clone(prevFrame.trains);
    var occStart = occupancyOf(trains);
    var acts = {
      A: action && action.A ? action.A : 'go',
      B: action && action.B ? action.B : 'go'
    };

    var plans = {};
    PRIORITY.forEach(function (tid) {
      plans[tid] = planMove(trains[tid], acts[tid], sw);
    });

    var perTrain = {};
    var arbitrations = [];

    // 先处理“轮初已被占用”的目标。
    PRIORITY.forEach(function (tid) {
      var p = plans[tid];
      if (p.status !== 'ready') { perTrain[tid] = { cmd: acts[tid], status: p.status, target: null, reason: p.reason || null }; return; }
      var here = occStart[p.target] || [];
      if (here.length) {
        p.status = 'wait-occupied';
        p.blockers = here.map(function (o) {
          return { train: o.train, role: o.role, roleLabel: roleLabel(o.role), name: TRAIN_META[o.train].name };
        });
        perTrain[tid] = {
          cmd: acts[tid], status: 'wait-occupied', target: p.target,
          reason: '目标区段 ' + SECTIONS[p.target].name + ' 已被 ' + p.blockers.map(function (b) { return b.name + '的' + b.roleLabel; }).join('、') + ' 占用'
        };
      }
    });

    // 再处理“同一空段竞争”：按 PRIORITY 只放行一辆。
    var targetGroups = {};
    PRIORITY.forEach(function (tid) {
      var p = plans[tid];
      if (p.status === 'ready' && p.target) {
        (targetGroups[p.target] = targetGroups[p.target] || []).push(tid);
      }
    });
    Object.keys(targetGroups).forEach(function (target) {
      var ids = targetGroups[target];
      if (ids.length < 2) return;
      if (occStart[target] && occStart[target].length) return; // 已按占用处理
      var winner = ids.filter(function (id) { return PRIORITY.indexOf(id) === Math.min.apply(null, ids.map(function (x) { return PRIORITY.indexOf(x); })); })[0];
      var losers = ids.filter(function (id) { return id !== winner; });
      var arb = { section: target, sectionName: SECTIONS[target].name, winner: winner, losers: losers.slice() };
      arbitrations.push(arb);
      losers.forEach(function (tid) {
        plans[tid].status = 'wait-conflict';
        plans[tid].winner = winner;
        perTrain[tid] = {
          cmd: acts[tid], status: 'wait-conflict', target: target, winner: winner,
          reason: '与' + TRAIN_META[winner].name + '同时申请进入空区段 ' + SECTIONS[target].name +
                  '，按优先顺序 ' + TRAIN_META[winner].name + ' 先行，' + TRAIN_META[tid].name + ' 本轮等待（不移动、不改道）'
        };
      });
      perTrain[winner] = perTrain[winner] || {};
      perTrain[winner].cmd = acts[winner];
      perTrain[winner].status = 'move';
      perTrain[winner].target = target;
      perTrain[winner].arbitration = arb;
    });

    // 执行移动。
    var newTrains = clone(trains);
    PRIORITY.forEach(function (tid) {
      var p = plans[tid];
      var rec = perTrain[tid] || (perTrain[tid] = { cmd: acts[tid] });
      if (p.status === 'ready') {
        newTrains[tid] = applyShift(trains[tid], acts[tid], p.target, sw);
        rec.status = 'move';
        rec.target = p.target;
        rec.fromCells = trains[tid].cells.slice();
        rec.toCells = newTrains[tid].cells.slice();
        if (acts[tid] === 'back') rec.direction = 'back';
      } else if (rec.status === undefined || rec.status === 'move') {
        // hold 或路线不通等未被上面记录的情况
        if (acts[tid] === 'hold') rec.status = 'hold';
        else if (p.status === 'blocked-route') rec.status = 'blocked-route';
      }
      if (!rec.status) rec.status = p.status === 'hold' ? 'hold' : 'wait';
    });

    var lines = [];
    arbitrations.forEach(function (a) {
      lines.push('竞争仲裁：' + a.winner + ' 与 ' + a.losers.join('、') + ' 同轮申请进入空段「' + a.sectionName + '」，按优先顺序 ' +
        TRAIN_META[a.winner].name + ' 先行；' + a.losers.map(function (id) { return TRAIN_META[id].name; }).join('、') + ' 等待。');
    });
    PRIORITY.forEach(function (tid) {
      var r = perTrain[tid];
      var meta = TRAIN_META[tid];
      if (r.status === 'move') {
        var verb = r.cmd === 'back' ? '临时倒退进入' : '进入';
        lines.push(meta.name + '：' + (r.cmd === 'back' ? '倒退' : '前进') + '，' + verb + ' ' + SECTIONS[r.target].name + '（' + r.target + '）。');
      } else if (r.status === 'hold') {
        lines.push(meta.name + '：指令为原地停，位置不变。');
      } else if (r.status === 'wait-conflict') {
        lines.push(meta.name + '：' + r.reason + '。');
      } else if (r.status === 'wait-occupied') {
        lines.push(meta.name + '：' + r.reason + '，本轮不动。');
      } else if (r.status === 'blocked-route') {
        lines.push(meta.name + '：' + (r.reason || '前路不通') + '，本轮不动。');
      }
    });

    return { trains: newTrains, report: { perTrain: perTrain, arbitrations: arbitrations, lines: lines } };
  }

  // ---------- 文档 / 时间线 ----------

  function normalizeTrainState(t) {
    var cells = (t && t.cells || []).slice();
    if (!cells.length) throw new Error('列车缺少区段位置');
    return { cells: cells, face: t && t.face ? t.face : null };
  }

  /** 由场景配置创建一份只有第 0 轮（初始轮）的文档。 */
  function createDocument(cfg) {
    var doc = {
      format: FORMAT,
      version: VERSION,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      config: {
        priority: PRIORITY.slice(),
        switches: { S1: cfg.switches.S1 || 'main', S2: cfg.switches.S2 || 'main' },
        trainLen: { A: cfg.trainLen && cfg.trainLen.A || 2, B: cfg.trainLen && cfg.trainLen.B || 2 },
        initial: clone(cfg.initial)
      },
      pending: { A: (cfg.pending && cfg.pending.A) || 'go', B: (cfg.pending && cfg.pending.B) || 'go' },
      eventLog: cfg.eventLog ? cfg.eventLog.slice() : [],
      frames: []
    };
    var f0 = {
      round: 0,
      sw: clone(doc.config.switches),
      action: null,
      trains: {
        A: normalizeTrainState(doc.config.initial.A),
        B: normalizeTrainState(doc.config.initial.B)
      },
      report: null
    };
    // 长度与 cells 不一致时以 cells 为准（场景里显式给出）。
    doc.config.trainLen.A = f0.trains.A.cells.length;
    doc.config.trainLen.B = f0.trains.B.cells.length;
    doc.frames.push(f0);
    return doc;
  }

  /** 在时间线末尾追加一轮，返回新帧。 */
  function appendStep(doc, action) {
    var last = doc.frames[doc.frames.length - 1];
    var act = clone(action || doc.pending || { A: 'go', B: 'go' });
    var frame = {
      round: doc.frames.length,
      sw: clone(last.sw),
      action: act,
      trains: null,
      report: null
    };
    var res = advance(last, act);
    frame.trains = res.trains;
    frame.report = res.report;
    doc.frames.push(frame);
    doc.updatedAt = new Date().toISOString();
    return frame;
  }

  /**
   * 从第 0 轮重放整条时间线：每帧的 sw（该轮道岔状态）与 action（该轮指令）
   * 都是用户保存的记录，只重新计算位置与结算报告。编辑中间轮后调用。
   */
  function rebuild(doc) {
    for (var i = 1; i < doc.frames.length; i++) {
      var f = doc.frames[i];
      var prev = doc.frames[i - 1];
      if (!f.action) f.action = { A: 'go', B: 'go' };
      var res = advance(prev, f.action);
      f.trains = res.trains;
      f.report = res.report;
      f.round = i;
    }
    doc.updatedAt = new Date().toISOString();
  }

  /** 修改某一轮（frameIndex>=1）某车的指令，然后从该轮起重新计算。 */
  function setRoundCommand(doc, frameIndex, tid, cmd) {
    var f = doc.frames[frameIndex];
    if (!f) return false;
    if (!f.action) f.action = { A: 'go', B: 'go' };
    f.action[tid] = cmd;
    rebuild(doc);
    return true;
  }

  /**
   * 扳动某一轮的道岔（联锁判定用该轮占用）。
   * 成功会改写该帧 sw；若改的是历史轮，后续轮次随之重算。
   * 返回 {ok:true,from,to} 或 {ok:false,blockers:[...]}。
   */
  function toggleSwitch(doc, sid, frameIndex) {
    var f = doc.frames[frameIndex];
    if (!f || !SWITCHES[sid]) return { ok: false, blockers: [], error: '找不到道岔或轮次' };
    var blockers = switchBlockers(sid, f);
    if (blockers.length) return { ok: false, blockers: blockers };
    var from = f.sw[sid];
    var to = from === 'main' ? 'siding' : 'main';
    f.sw[sid] = to;
    if (frameIndex < doc.frames.length - 1) rebuild(doc);
    doc.updatedAt = new Date().toISOString();
    return { ok: true, sid: sid, from: from, to: to };
  }

  function serialize(doc) { return JSON.stringify(doc, null, 2); }

  /** 反序列化并做基本校验；通过后重放一次以保证派生状态一致。 */
  function deserialize(text) {
    var obj = typeof text === 'string' ? JSON.parse(text) : text;
    if (!obj || obj.format !== FORMAT || !Array.isArray(obj.frames) || !obj.frames.length) {
      throw new Error('存档格式不正确');
    }
    obj.frames.forEach(function (f, i) {
      if (typeof f.round !== 'number') f.round = i;
      if (!f.sw) f.sw = { S1: 'main', S2: 'main' };
      ['S1', 'S2'].forEach(function (s) {
        if (f.sw[s] !== 'main' && f.sw[s] !== 'siding') f.sw[s] = 'main';
      });
      if (!f.trains || !f.trains.A || !f.trains.B) throw new Error('存档缺少列车位置');
      f.trains.A = normalizeTrainState(f.trains.A);
      f.trains.B = normalizeTrainState(f.trains.B);
    });
    if (!obj.config) obj.config = {};
    if (!obj.config.initial) obj.config.initial = { A: obj.frames[0].trains.A, B: obj.frames[0].trains.B };
    if (!obj.pending) obj.pending = { A: 'go', B: 'go' };
    if (!Array.isArray(obj.eventLog)) obj.eventLog = [];
    rebuild(obj);
    return obj;
  }

  // ---------- 场景 ----------

  /** 场景一（默认）：两车同轮竞争同一个空段 W，演示固定优先顺序。 */
  function scenarioConflict() {
    return createDocument({
      switches: { S1: 'main', S2: 'main' },
      trainLen: { A: 2, B: 2 },
      initial: {
        // A：南正线西段上，头在 M1，经 S1 正线指向 W
        A: { cells: ['M2', 'M1'] },
        // B：北直西段上，头在 N1，沿固定接缝指向 W
        B: { cells: ['N2', 'N1'] }
      },
      pending: { A: 'go', B: 'go' }
    });
  }

  /** 场景二（对应要求 5）：长 2 段的 A 车过 S1 会车口，尾巴留在保护段 M1。 */
  function scenarioTailLock() {
    return createDocument({
      switches: { S1: 'main', S2: 'main' },
      trainLen: { A: 2, B: 1 },
      initial: {
        // A 沿 W→M1 方向通过西道岔：尾 N1、头 W
        A: { cells: ['N1', 'W'] },
        // B 单节停在北直东段，车头朝 E，不参与本段脚本
        B: { cells: ['N2'], face: 'E' }
      },
      pending: { A: 'go', B: 'hold' }
    });
  }

  /**
   * 场景三：预置一条完整的“两车交会”时间线（脚本由引擎自身按真实结算规则
   * 回放生成）：开场拨 S2 进支线 → A 经 S2 进入会车支线、B 走南正线，
   * 第 3 轮两车在 Y/M 两条平行线上交会，两道岔同时被头尾锁住（含被挡记录）；
   * 随后用临时倒退让出保护段，重新拨道岔、放行 B 过 S2，最后再拨 S1。
   * 每一轮的道岔状态都保存在 frame.sw 中，可浏览、可编辑中间轮指令重算。
   */
  function buildMeetTimeline() {
    var doc = createDocument({
      switches: { S1: 'main', S2: 'main' },
      trainLen: { A: 2, B: 2 },
      initial: {
        // A 在北弧向东（尾 N1、头 N2）；B 在 S1 口（尾 W、头 M1），将走南正线
        A: { cells: ['N1', 'N2'] },
        B: { cells: ['W', 'M1'] }
      },
      pending: { A: 'go', B: 'go' },
      eventLog: ['交会演示时间线：由内置脚本按真实结算规则回放生成；可在时间线里改写任意一轮指令。']
    });

    function log(s) { doc.eventLog.push(s); }
    function step(cmd, tag) {
      var f = appendStep(doc, cmd);
      log('第' + f.round + '轮推进（' + tag + '）：' + f.report.lines.join(' '));
      return f;
    }
    function toggle(sid, tag) {
      var idx = doc.frames.length - 1;
      var r = toggleSwitch(doc, sid, idx);
      if (r.ok) {
        log('第' + idx + '轮' + tag + '扳动 ' + sid + ' 成功：' +
          SWITCHES[sid].routes[r.from].label + ' → ' + SWITCHES[sid].routes[r.to].label + '（保护区全空）。');
      } else {
        log('第' + idx + '轮' + tag + '试扳 ' + sid + ' 被挡：' +
          r.blockers.map(function (b) {
            return b.section + '「' + b.sectionName + '」被' + b.trainName + '的' + b.roleLabel + '占用';
          }).join('；') + '。');
      }
      return r;
    }

    toggle('S2', '开场先把东道岔拨到会车支线');        // R0：保护区空，成功 S2=支线
    step({ A: 'go', B: 'go' }, 'A 进东弯 E，B 进南正东 M2'); // R1
    toggle('S1', '蓝车尾部仍在 M1');                   // R1：被 M1(B尾) 挡
    step({ A: 'go', B: 'hold' }, 'A 经 S2 支线进 Y2'); // R2：A=[E,Y2]
    toggle('S2', 'A、B 正压 S2 保护区');                // R2：被 E/M2/Y2 挡
    step({ A: 'go', B: 'hold' }, 'A 沿支线到 Y1');      // R3：交会定格 A=[Y2,Y1] / B=[M1,M2]
    toggle('S1', '会车中拨西道岔');                    // R3：被 M1(B尾)+Y1(A头) 挡
    toggle('S2', '会车中拨东道岔');                     // R3：被 M2(B头)+Y2(A尾) 挡
    step({ A: 'back', B: 'back' }, '两车同时临时倒退，各自退回喉口'); // R4：A=[E,Y2] B=[W,M1]
    step({ A: 'back', B: 'hold' }, 'A 再退，离开 E');  // R5：A=[N2,E]
    step({ A: 'back', B: 'hold' }, 'A 退回北弧');      // R6：A=[N1,N2]
    toggle('S2', 'S2 保护区已全空，拨回正线');          // R6：成功 S2=正线
    step({ A: 'hold', B: 'go' }, 'B 经 S1 正线进 M2'); // R7：B=[M1,M2]
    step({ A: 'hold', B: 'go' }, 'B 越过 M2 进 E');    // R8：B=[M2,E]，M1 清空
    toggle('S1', 'S1 保护区全空，拨到支线');             // R8：成功 S1=支线
    step({ A: 'back', B: 'hold' }, 'A 临时倒退到 W 侧'); // R9：A=[W,N1]

    return doc;
  }

  var SCENARIOS = {
    conflict: {
      id: 'conflict',
      title: '同段竞争 · 优先仲裁',
      requirement: '要求 3',
      desc: '两车同一轮都要进空段 W。点一次「推进一步」，看 1号车 A 按优先顺序先行，2号车 B 原地等待。',
      build: scenarioConflict,
      guide: ['advance-once']
    },
    tailLock: {
      id: 'tailLock',
      title: '长车尾巴锁道岔',
      requirement: '要求 5 / 2',
      desc: '长 2 段的 A 车通过西道岔 S1。按引导走三步并两次扳动 S1，验证“头已过、尾在保护段”时被挡，尾巴退出后可切换。',
      build: scenarioTailLock,
      guide: ['tail-lock']
    },
    meet: {
      id: 'meet',
      title: '两车交会 · 完整时间线',
      requirement: '要求 1 / 4',
      desc: '预置一条多轮交会时间线，每轮道岔状态都在。可来回查看、把任意中间一轮改成倒退或停留，后续占用自动重算；存档可导出/重开。',
      build: buildMeetTimeline,
      guide: ['meet-edit']
    }
  };

  // ---------- 内置自检（浏览器按钮与 Node 测试共用） ----------

  function assert(cond, msg) {
    if (!cond) throw new Error(msg);
  }

  function runSelfTests() {
    var results = [];
    function check(name, fn) {
      try { fn(); results.push({ ok: true, name: name }); }
      catch (e) { results.push({ ok: false, name: name, detail: e.message }); }
    }

    check('拓扑：两道岔各两态，邻接关系正确', function () {
      var main = { S1: 'main', S2: 'main' };
      assert(neighbors('W', main).sort().join(',') === 'M1,N1', 'S1正线时 W 连 N1/M1', results);
      assert(neighbors('Y1', main).join(',') === 'Y2', 'S1正线时 Y1 是支线尽头', results);
      var sid = { S1: 'siding', S2: 'siding' };
      assert(neighbors('W', sid).sort().join(',') === 'N1,Y1', 'S1支线时 W 连 N1/Y1', results);
      assert(neighbors('M1', sid).join(',') === 'M2', 'S1支线时 M1 只剩 M2', results);
      assert(neighbors('E', main).sort().join(',') === 'M2,N2', 'S2正线时 E 连 N2/M2', results);
      assert(neighbors('Y2', main).join(',') === 'Y1', 'S2正线时 Y2 是支线尽头', results);
    });

    check('要求5：长车尾部在保护段时扳 S1 被挡，再走一步释放后成功', function () {
      var doc = scenarioTailLock();
      appendStep(doc, { A: 'go', B: 'hold' }); // R1: A [W,M1]
      var f1 = doc.frames[1];
      assert(f1.trains.A.cells.join(',') === 'W,M1', 'R1 A=[W,M1]，实际 ' + f1.trains.A.cells, results);
      appendStep(doc, { A: 'go', B: 'hold' }); // R2: A [M1,M2]，尾 M1 在保护段
      var f2 = doc.frames[2];
      assert(f2.trains.A.cells.join(',') === 'M1,M2', 'R2 A=[M1,M2]，实际 ' + f2.trains.A.cells, results);
      var blocked = toggleSwitch(doc, 'S1', 2);
      assert(blocked.ok === false, 'R2 扳 S1 必须被挡', results);
      var m1 = blocked.blockers.filter(function (b) { return b.section === 'M1'; });
      assert(m1.length === 1 && m1[0].train === 'A' && m1[0].role === 'tail',
        '阻挡明细应指出 M1 被 A 车尾占用，实际 ' + JSON.stringify(blocked.blockers), results);
      assert(doc.frames[2].sw.S1 === 'main', '被挡后道岔状态不变', results);
      appendStep(doc, { A: 'go', B: 'hold' }); // R3: A [M2,E]，尾离开 M1
      var f3 = doc.frames[3];
      assert(f3.trains.A.cells.join(',') === 'M2,E', 'R3 A=[M2,E]，实际 ' + f3.trains.A.cells, results);
      var ok = toggleSwitch(doc, 'S1', 3);
      assert(ok.ok === true && ok.to === 'siding', 'R3 保护全空后 S1 应可切到支线', results);
      assert(doc.frames[3].sw.S1 === 'siding', 'R3 S1 状态已记录为支线', results);
    });

    check('要求3：同空段竞争按 A>B 只放一辆，另一辆等待不改道', function () {
      var doc = scenarioConflict();
      appendStep(doc, { A: 'go', B: 'go' });
      var f1 = doc.frames[1];
      assert(f1.trains.A.cells.join(',') === 'M1,W', 'A 应进入 W，实际 ' + f1.trains.A.cells, results);
      assert(f1.trains.B.cells.join(',') === 'N2,N1', 'B 应原地等待，实际 ' + f1.trains.B.cells, results);
      var arb = f1.report.arbitrations;
      assert(arb.length === 1 && arb[0].section === 'W' && arb[0].winner === 'A' && arb[0].losers[0] === 'B',
        '仲裁记录应为 W / A胜 / B等，实际 ' + JSON.stringify(arb), results);
      assert(f1.report.perTrain.B.status === 'wait-conflict', 'B 状态 wait-conflict', results);
      assert(doc.frames[0].sw.S1 === 'main' && doc.frames[1].sw.S1 === 'main', '竞争不改道岔', results);
      // 再走一轮：W 被 A 头占、N1 被 B 头占，两车都应被占用挡住
      appendStep(doc, { A: 'go', B: 'go' });
      var f2 = doc.frames[2];
      assert(f2.report.perTrain.A.status === 'wait-occupied', 'A 应被 N1 上的 B 头挡住', results);
      assert(f2.report.perTrain.B.status === 'wait-occupied', 'B 应被 W 上的 A 头挡住', results);
      assert(f2.trains.A.cells.join(',') === 'M1,W', 'A 位置不变', results);
      assert(f2.trains.B.cells.join(',') === 'N2,N1', 'B 位置不变', results);
    });

    check('要求4：编辑中间轮指令后从该轮重算，且各轮道岔状态保留', function () {
      var doc = scenarioConflict();
      appendStep(doc, { A: 'go', B: 'go' });
      appendStep(doc, { A: 'go', B: 'go' });
      appendStep(doc, { A: 'go', B: 'go' });
      var swSnapshot = doc.frames.map(function (f) { return f.sw.S1 + '/' + f.sw.S2; });
      // 把第 2 轮（frame index 2）A 的指令改成临时倒退
      setRoundCommand(doc, 2, 'A', 'back');
      assert(doc.frames[2].action.A === 'back', '第2轮 A 指令已改为 back', results);
      var swAfter = doc.frames.map(function (f) { return f.sw.S1 + '/' + f.sw.S2; });
      assert(swAfter.join('|') === swSnapshot.join('|'), '重算不得改变任何一轮的道岔状态', results);
      // 重算后所有帧无区段重叠、cells 长度不变
      doc.frames.forEach(function (f, i) {
        var occ = occupancyOf(f.trains);
        SECTION_IDS.forEach(function (s) {
          assert(!occ[s] || occ[s].length === 1, '第' + i + '轮区段 ' + s + ' 不应被两车同时占用', results);
        });
        assert(f.trains.A.cells.length === 2 && f.trains.B.cells.length === 2, '车长保持', results);
      });
      // 改成停留也能重算
      setRoundCommand(doc, 1, 'B', 'hold');
      assert(doc.frames[1].trains.B.cells.join(',') === 'N2,N1', '第1轮 B 停留则位置保持初始', results);
    });

    check('要求4：存档序列化/反序列化保留每一轮道岔状态与指令', function () {
      var doc = scenarioConflict();
      appendStep(doc, { A: 'go', B: 'go' });
      toggleSwitch(doc, 'S1', 1); // 竞争场景 R1 后 S1 保护？R1 A=[M1,W]：M1 是 A 尾 → 应被挡
      // 上面这次预期被挡（A 尾在 M1）；改为构造一次成功切换
      var doc2 = scenarioTailLock();
      appendStep(doc2, { A: 'go', B: 'hold' });
      appendStep(doc2, { A: 'go', B: 'hold' });
      appendStep(doc2, { A: 'go', B: 'hold' });
      toggleSwitch(doc2, 'S1', 3); // R3 后成功
      appendStep(doc2, { A: 'go', B: 'hold' }); // R4 使用 S1=siding
      var text = serialize(doc2);
      var restored = deserialize(text);
      assert(restored.frames.length === doc2.frames.length, '轮数一致', results);
      restored.frames.forEach(function (f, i) {
        assert(f.sw.S1 === doc2.frames[i].sw.S1 && f.sw.S2 === doc2.frames[i].sw.S2,
          '第' + i + '轮道岔状态保留', results);
        assert(JSON.stringify(f.action) === JSON.stringify(doc2.frames[i].action), '第' + i + '轮指令保留', results);
        assert(f.trains.A.cells.join(',') === doc2.frames[i].trains.A.cells.join(','), '第' + i + '轮 A 位置保留', results);
      });
    });

    check('联锁：保护区全空才允许切换，且阻挡明细含区段与头/尾', function () {
      var doc = createDocument({
        switches: { S1: 'main', S2: 'main' },
        trainLen: { A: 2, B: 2 },
        initial: { A: { cells: ['N1', 'N2'] }, B: { cells: ['Y1', 'Y2'] } }
      });
      // B=[Y1,Y2]：Y1 是 S1 保护（B 尾）、Y2 是 S2 保护（B 头）
      var b1 = toggleSwitch(doc, 'S1', 0);
      assert(b1.ok === false && b1.blockers.some(function (x) { return x.section === 'Y1' && x.train === 'B' && x.role === 'tail'; }),
        'S1 应被 Y1 上 B 尾阻挡', results);
      var b2 = toggleSwitch(doc, 'S2', 0);
      assert(b2.ok === false && b2.blockers.some(function (x) { return x.section === 'Y2' && x.train === 'B' && x.role === 'head'; }),
        'S2 应被 Y2 上 B 头阻挡', results);
      // 两车都停在北弧（N1/N2 不属于任何道岔保护段），两道岔都应可切
      var doc3 = createDocument({
        switches: { S1: 'main', S2: 'main' },
        trainLen: { A: 1, B: 1 },
        initial: { A: { cells: ['N1'], face: 'N2' }, B: { cells: ['N2'], face: 'E' } }
      });
      var ok1 = toggleSwitch(doc3, 'S1', 0);
      assert(ok1.ok === true, 'S1 保护区 W/M1/Y1 全空时可切', results);
      var ok2 = toggleSwitch(doc3, 'S2', 0);
      assert(ok2.ok === true, 'S2 保护区 E/M2/Y2 全空时可切', results);
    });

    check('倒退/停留语义与随机脚本不变量', function () {
      var doc = scenarioTailLock();
      appendStep(doc, { A: 'go', B: 'hold' }); // R1: A [W,M1]
      appendStep(doc, { A: 'go', B: 'hold' }); // R2: A [M1,M2]
      // 把第 2 轮 A 的指令改成临时倒退：从 R1 的 [W,M1] 倒退 → [N1,W]
      setRoundCommand(doc, 2, 'A', 'back');
      var f2 = doc.frames[2];
      assert(f2.trains.A.cells.join(',') === 'N1,W', 'A 倒退一步应回到 [N1,W]，实际 ' + f2.trains.A.cells, results);
      // 把第 1 轮 B 的指令改成停留（本来就是 hold），再验证 A 第1轮不受影响
      setRoundCommand(doc, 1, 'B', 'hold');
      assert(doc.frames[1].trains.B.cells[0] === 'N2', 'B 保持在 N2', results);
      // 随机回放 300 轮，始终满足无重叠、车长恒定、cells 相邻
      var rnd = mulberry32(20261203);
      var d = scenarioConflict();
      var cmds = ['go', 'back', 'hold'];
      for (var r = 0; r < 300; r++) {
        var act = { A: cmds[Math.floor(rnd() * 3)], B: cmds[Math.floor(rnd() * 3)] };
        appendStep(d, act);
        var f = d.frames[d.frames.length - 1];
        var occ = occupancyOf(f.trains);
        Object.keys(occ).forEach(function (s) {
          assert(occ[s].length === 1, '随机第' + r + '轮区段 ' + s + ' 重叠: ' + JSON.stringify(occ[s]), results);
        });
        PRIORITY.forEach(function (tid) {
          var cells = f.trains[tid].cells;
          assert(cells.length === d.config.trainLen[tid], '车长恒定 ' + tid, results);
          for (var i = 1; i < cells.length; i++) {
            // 相邻关系以“该轮移动时所用的上一轮 sw”为准；这里只校验物理固定接缝或任一道岔态下连通
            var prevSw = d.frames[f.round - 1].sw;
            var adj = neighbors(cells[i - 1], prevSw).indexOf(cells[i]) >= 0 ||
                      neighbors(cells[i], prevSw).indexOf(cells[i - 1]) >= 0;
            assert(adj, '随机第' + r + '轮 ' + tid + ' 车厢不连续 ' + cells.join(','), results);
          }
        });
        // 随机尝试扳道岔（结果无所谓，不能抛异常）
        toggleSwitch(d, SWITCH_IDS[Math.floor(rnd() * 2)], f.round);
      }
    });

    return { pass: results.every(function (r) { return r.ok; }), results: results };
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  return {
    FORMAT: FORMAT, VERSION: VERSION,
    PRIORITY: PRIORITY, TRAIN_META: TRAIN_META,
    SECTIONS: SECTIONS, SECTION_IDS: SECTION_IDS,
    FIXED_EDGES: FIXED_EDGES, SWITCHES: SWITCHES, SWITCH_IDS: SWITCH_IDS,
    COMMANDS: COMMANDS,
    neighbors: neighbors, occupancyOf: occupancyOf, switchBlockers: switchBlockers,
    planMove: planMove, advance: advance,
    createDocument: createDocument, appendStep: appendStep, rebuild: rebuild,
    setRoundCommand: setRoundCommand, toggleSwitch: toggleSwitch,
    serialize: serialize, deserialize: deserialize,
    scenarios: SCENARIOS,
    scenarioConflict: scenarioConflict, scenarioTailLock: scenarioTailLock,
    buildMeetTimeline: buildMeetTimeline,
    runSelfTests: runSelfTests
  };
});
