/*
 * 固定节拍演示台
 *
 * 节拍约定：1 拍 = 1000ms 虚拟时间；演示中每句停留 2 拍（dwell=2000ms）。
 * 演示脚本在确定性的节拍点调用引擎的同一套公开 API（与网页手动操作完全同路径），
 * 逐步覆盖需求 5 要求的三件事：
 *   1) 暂停时手动回退 —— 下一次自动移动从实际当前句重新起算
 *   2) 标记跳过区间 —— 当前高亮进入区间时按原顺序找下一句，原顺序不变
 *   3) 缩放（字号 / 间距变化）—— 当前句与进度保持、滚动重新锚定
 * 另附「切后台 / 回前台」策略演示（需求 4）。
 *
 * 每一步的当前句与下一次触发时间由 app 的记录器从引擎事件 / 状态快照渲染，
 * Node 测试则直接逐步执行本脚本断言时序。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.TheaterDemo = factory(root.TheaterEngine);
  }
})(typeof self !== 'undefined' ? self : this, function (TheaterEngine) {
  'use strict';

  const BEAT_MS = TheaterEngine.BEAT_MS || 1000;
  const DWELL_BEATS = 2;
  const DWELL_MS = BEAT_MS * DWELL_BEATS;
  const AUTO_STEP_REAL_MS = 850; // 自动连播时每拍的真实间隔（只影响观看节奏）

  /**
   * 演示脚本步骤。beat 为虚拟节拍（秒）；同一拍先执行引擎 tick
   * （处理到点的自动推进），再执行该拍的脚本动作。
   */
  const SCENARIO = [
    {
      beat: 0,
      key: 'setup',
      title: '开场：剧本一 · 全部角色 · 每句停留 2 拍',
      detail: '进入节拍时钟并重置排练；当前为第 1 句，下次触发在第 2 拍。',
      run(ctx) {
        const { engine, clock, ui } = ctx;
        clock.enterBeatMode();
        clock.resetVirtual(0);
        engine.setScript(0);
        engine.setRoleFilter('all');
        engine.clearSkips('all');
        engine.setBackgroundPolicy('pause');
        engine.setDwell(DWELL_MS);
        engine.resetToFirst();
        if (ui && ui.setFontSize) ui.setFontSize(22, { silent: true });
        if (ui && ui.setSpacing) ui.setSpacing(1.7, { silent: true });
        engine.play('demo-setup');
        ctx.note('演示准备完成：固定节拍 1 拍 = 1s，每句停留 2 拍；跳过标记已清空。');
      }
    },
    {
      beat: 5,
      key: 'pause',
      title: '第 5 拍：暂停（停在第 3 句，还剩 1 拍）',
      detail: '自动推进已走到第 3 句；此刻暂停，保留剩余停留时间。',
      run(ctx) {
        ctx.engine.pause('demo-script');
      }
    },
    {
      beat: 6,
      key: 'backtrack',
      title: '第 6 拍：暂停中手动回退到第 2 句',
      detail: '手动接管后计时起点改为实际当前句；暂停态下剩余时间重置为整段 2 拍。',
      run(ctx) {
        ctx.engine.prev('demo-back');
        ctx.note('手动回退：第 3 句 → 第 2 句。虽然旧计划是第 6 拍触发，'
          + '但下一次自动移动改为从实际位置（第 2 句）起算 2 拍。');
      }
    },
    {
      beat: 7,
      key: 'resume',
      title: '第 7 拍：恢复播放 → 下次触发落在第 9 拍',
      detail: '按回退后的实际位置重新计时：t=7s + 2s = 第 9 拍。',
      run(ctx) {
        ctx.engine.play('demo-resume');
      }
    },
    {
      beat: 10,
      key: 'mark-range',
      title: '第 10 拍：把第 4–5 句标记为临时跳过区间',
      detail: '跳过只加标记，剧本行与顺序原样保留；此时当前是第 3 句。',
      run(ctx) {
        const engine = ctx.engine;
        const startKey = engine.keyFor(0, 'p4');
        const endKey = engine.keyFor(0, 'p5');
        const range = engine.markRange(startKey, endKey);
        ctx.note(`已标记跳过区间：第 ${engine.script.lines.indexOf(range.start) + 1}`
          + `–${engine.script.lines.indexOf(range.end) + 1} 句（${range.start.name} / ${range.end.name}），`
          + '原剧本顺序不变，跳过行仍在列表中可见。');
      }
    },
    {
      beat: 11,
      key: 'cross-range',
      title: '第 11 拍：计时到点，自动越过第 4–5 句直达第 6 句',
      detail: '推进时按队列顺序查找，跳过集合中的句子不占用停留时间。',
      run() { /* 该拍的自动推进由 controller.step() 里的 engine.tick() 完成 */ }
    },
    {
      beat: 12,
      key: 'jump-into-range',
      title: '第 12 拍：暂停后手动跳到区间内的第 4 句',
      detail: '手动跳转允许落在跳过行上（便于核对）；此时为暂停态，高亮停在待跳过范围内。',
      run(ctx) {
        const engine = ctx.engine;
        engine.pause('demo-script');
        engine.goToKey(engine.keyFor(0, 'p4'), 'jump');
        ctx.note('手动跳到了被标记跳过的第 4 句。暂停不会自动改位置；'
          + '恢复时引擎会发现当前高亮在待跳过范围内并顺序找下一句。');
      }
    },
    {
      beat: 13,
      key: 'resolve-in-range',
      title: '第 13 拍：恢复 → 当前在跳过范围内，顺序定位到第 6 句',
      detail: '命中需求 3 的关键规则：当前高亮属于待跳过范围时，按原顺序找下一句。',
      run(ctx) {
        ctx.engine.play('demo-resume');
      }
    },
    {
      beat: 14,
      key: 'zoom',
      title: '第 14 拍：字号 22→34px、间距 1.7→2.1',
      detail: '样式变化只改 CSS 变量并把当前句重新居中锚定；当前句与计时进度都不变。',
      run(ctx) {
        const ui = ctx.ui || {};
        if (ui.setFontSize) ui.setFontSize(34);
        if (ui.setSpacing) ui.setSpacing(2.1);
        if (ui.relayout) ui.relayout('zoom-demo');
        ctx.note('缩放完成：当前仍是第 6 句，滚动位置按当前句重新锚定；'
          + '引擎状态与下一次触发（第 15 拍）不受字号影响。');
      }
    },
    {
      beat: 16,
      key: 'background-hide',
      title: '第 16 拍：模拟切到后台（选定策略：暂停）',
      detail: '隐藏即暂停并保留剩余约 1 拍；虚拟时间继续走到第 18 拍也不影响剩余值。',
      run(ctx) {
        if (ctx.ui && ctx.ui.simulateVisibility) ctx.ui.simulateVisibility(true);
        else ctx.engine.handleVisibility(true, 'demo-bg');
      }
    },
    {
      beat: 18,
      key: 'background-return',
      title: '第 18 拍：模拟回到前台 → 按暂停策略恢复',
      detail: '沿用暂停时保留的 1 拍剩余：下次触发 = t=18s + 1s = 第 19 拍。',
      run(ctx) {
        if (ctx.ui && ctx.ui.simulateVisibility) ctx.ui.simulateVisibility(false);
        else ctx.engine.handleVisibility(false, 'demo-bg');
      }
    },
    {
      beat: 20,
      key: 'finish',
      title: '第 20 拍：演示脚本走完',
      detail: '第 19 拍自动推进到第 8 句；之后可随时用控制台手动操作、改标记或重放。',
      run(ctx) {
        ctx.note('固定节拍演示结束：已依次验证暂停手动回退、跳过区间与区间内定位、'
          + '缩放保位、后台策略恢复。点击「开始演示」可重放。');
      }
    }
  ];

  const LAST_BEAT = SCENARIO[SCENARIO.length - 1].beat;

  class BeatDemoController {
    /**
     * @param {object} deps
     * @param {PrompterEngine} deps.engine
     * @param {SwitchableClock} [deps.clock]  默认用 engine.clock
     * @param {object} [deps.ui]              网页 UI 钩子（字号 / 间距 / 后台模拟 / 重排）
     * @param {Function} [deps.note]          记录一条演示批注 (title, detail)
     * @param {Function} [deps.onUpdate]      每拍 / 步骤状态变化回调
     */
    constructor(deps) {
      this.engine = deps.engine;
      this.clock = deps.clock || deps.engine.clock;
      this.ui = deps.ui || {};
      this._note = deps.note || function () {};
      this.onUpdate = deps.onUpdate || function () {};
      this.beat = -1;
      this.fired = new Set();
      this.autoTimer = null;
      this.autoRunning = false;
      this.finished = false;
      this.ctx = {
        engine: this.engine,
        clock: this.clock,
        ui: this.ui,
        note: (title, detail) => this._note(title, detail)
      };
    }

    /** 重置到第 0 拍并执行开场步骤（不启动真实节拍定时器） */
    reset() {
      this.stopAuto();
      this.beat = 0;
      this.fired = new Set();
      this.finished = false;
      this._fireDue(0); // 执行 beat=0 的 setup
      this._emitUpdate();
      return this;
    }

    /** 网页「开始演示」：重置后按固定真实间隔自动走拍 */
    startAuto() {
      this.reset();
      this.autoRunning = true;
      this._emitUpdate();
      this.autoTimer = setInterval(() => this.step(), AUTO_STEP_REAL_MS);
      return this;
    }

    pauseAuto() {
      this.autoRunning = false;
      this.stopAuto();
      this._emitUpdate();
      return this;
    }

    /** 暂停节拍后继续自动走拍（不重置场景） */
    resumeAuto() {
      if (this.finished || this.beat < 0) return this.startAuto();
      this.autoRunning = true;
      this.stopAuto();
      this.autoTimer = setInterval(() => this.step(), AUTO_STEP_REAL_MS);
      this._emitUpdate();
      return this;
    }

    stopAuto() {
      if (this.autoTimer != null) {
        clearInterval(this.autoTimer);
        this.autoTimer = null;
      }
      this.autoRunning = false;
    }

    /** 单步：虚拟时钟前进 1 拍 → 引擎计时检查 → 执行到点脚本动作 */
    step() {
      if (this.finished) return false;
      this.beat += 1;
      this.clock.advance(BEAT_MS);
      this.engine.tick();
      this._fireDue(this.beat);
      if (this.beat >= LAST_BEAT) {
        this.finished = true;
        this.stopAuto();
      }
      this._emitUpdate();
      return true;
    }

    /** 网页「单拍」按钮：若还没进入节拍模式，先做开场重置 */
    stepOnce() {
      if (this.beat < 0 || this.finished) {
        this.reset();
        if (this.finished) return false; // reset 只到 beat 0
      }
      return this.step();
    }

    _fireDue(beat) {
      SCENARIO.forEach((s) => {
        if (s.beat === beat && !this.fired.has(s.key)) {
          this.fired.add(s.key);
          try {
            s.run(this.ctx);
          } catch (err) {
            this._note('演示步骤执行异常：' + (s.title), String(err && err.stack || err));
          }
        }
      });
    }

    isFired(key) {
      return this.fired.has(key);
    }

    _emitUpdate() {
      this.onUpdate({ beat: this.beat, finished: this.finished, autoRunning: this.autoRunning });
    }

    /** 退出节拍模式、回到真实时间，并让引擎按当前句重新对齐计时 */
    exitToRealTime() {
      this.stopAuto();
      this.clock.exitBeatMode();
      if (this.engine.playing) this.engine.setDwell(this.engine.dwellMs); // 重新 arm 到真实时钟
      else this.engine.remaining = this.engine.dwellMs;
      this._emitUpdate();
    }
  }

  return { BeatDemoController, SCENARIO, BEAT_MS, DWELL_MS, DWELL_BEATS, LAST_BEAT };
});
