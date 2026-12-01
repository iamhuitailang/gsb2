/*
 * replay.js —— 可重放场景：行高异步变化，随后筛掉当前行
 *
 * 每一步都记录：首可见序号、首可见行 key、焦点项、选中项、已渲染 DOM 行数、
 * 滚动位置；并内置断言，?selfcheck=1 时页面加载后自动执行，
 * 结果挂到 window.__SELFTEST_RESULT__，供无头浏览器抓取。
 */
(function () {
  'use strict';

  const wait = (ms, token) => new Promise((resolve, reject) => {
    setTimeout(() => (token && token.canceled ? reject(new Error('canceled')) : resolve()), ms);
  });
  const nextFrame = (token) => new Promise((resolve, reject) => {
    requestAnimationFrame(() => (token && token.canceled ? reject(new Error('canceled')) : resolve()));
  });

  class ReplayRunner {
    /**
     * @param {object} app 应用门面，方法见 app.js 中 __replayApi
     * @param {HTMLElement} logBody 日志容器
     */
    constructor(app, logBody) {
      this.app = app;
      this.logBody = logBody;
      this.entries = [];
      this.running = false;
      this.token = null;
    }

    clear() {
      this.entries = [];
      this.logBody.innerHTML = '';
    }

    _record(entry) {
      this.entries.push(entry);
      const div = document.createElement('div');
      div.className = 'log-entry' + (entry.assert ? ' assert-' + entry.assert : '');
      let html = '';
      if (entry.step != null) html += '<div><span class="step">步骤 ' + entry.step + '</span> ' + entry.msg + '</div>';
      else html += '<div>' + entry.msg + '</div>';
      if (entry.kv) {
        html += '<div class="kv">' + Object.entries(entry.kv)
          .map(([k, v]) => k + '=' + v).join(' · ') + '</div>';
      }
      if (entry.assert) {
        html += '<div class="' + entry.assert + '">' +
          (entry.assert === 'ok' ? '✓ 断言通过' : '✗ 断言失败') + '：' + entry.assertion + '</div>';
      }
      div.innerHTML = html;
      this.logBody.appendChild(div);
      this.logBody.scrollTop = this.logBody.scrollHeight;
    }

    log(step, msg, kv) { this._record({ step, msg, kv }); }
    snapshot(step, msg) {
      const s = this.app.snapshot();
      this._record({
        step,
        msg,
        kv: {
          首可见序号: (s.firstVisibleIndex + 1) + '/' + s.totalRows,
          首可见行: s.firstVisibleKey,
          焦点项: s.focusKey || '—',
          选中项: s.selectedKey || '—',
          已渲染DOM行: s.renderedCount,
          可见行数: s.visibleCount,
          scrollTop: s.scrollTop,
        },
      });
      return s;
    }

    assert(step, name, cond, detail) {
      this._record({
        step,
        msg: name,
        assert: cond ? 'ok' : 'fail',
        assertion: detail,
      });
      return cond;
    }

    async run() {
      if (this.running) return;
      this.running = true;
      this.token = { canceled: false };
      const token = this.token;
      const results = [];
      try {
        const app = this.app;

        /* 步骤 0：回到固定数据集，清掉所有过滤 / 展开 / 选中 */
        this.log(0, '重置为固定数据集（1000 设备 / 固定种子），全部折叠');
        app.resetForReplay();
        await wait(120, token);
        await nextFrame(token);
        this.snapshot(0, '初始状态');

        const target = app.pickReplayTarget();
        this.log(0, '选定重放目标', { 设备: target.deviceId, 分项: target.itemId, 目标状态: target.itemStatus });

        /* 步骤 1：展开设备，选中并聚焦目标分项，滚到视口中央 */
        app.expandDevice(target.deviceId, true);
        app.selectAndFocus(target.itemId, 'center');
        await wait(150, token);
        await nextFrame(token);
        const s1 = this.snapshot(1, '展开设备并选中目标分项，滚动到视口中央');
        results.push(this.assert(1, '键盘/定位后目标在可见区',
          app.isKeyVisible(target.itemId), target.itemId + ' 应在视口内'));
        results.push(this.assert(1, '焦点与选中指向同一身份',
          s1.focusKey === target.itemId && s1.selectedKey === target.itemId,
          'focus=' + s1.focusKey + ' selected=' + s1.selectedKey));

        /* 步骤 2：视口之前的行异步变高（分 3 批，含尚未渲染、RO 收不到的行） */
        const before = app.anchorInfo();
        this.log(2, '开始把目标之前的行异步撑高（每批之间等待，模拟陆续加备注）', {
          锚点行: before.key, 锚点偏移px: before.offset,
        });
        const batches = app.growRowsAboveBatches(target.itemId, 96, 3);
        let b = 0;
        for (const changes of batches) {
          b++;
          app.applyHeightChanges(changes);
          await wait(180, token);
          await nextFrame(token);
          this.snapshot(2, '第 ' + b + '/3 批行高变化已应用（本批 ' + Object.keys(changes).length + ' 行）');
        }
        const after = app.anchorInfo();
        const offsetDelta = Math.abs(after.offset - before.offset);
        results.push(this.assert(2, '上方行变高后同一条记录保持视觉位置',
          after.key === before.key && offsetDelta <= 2,
          '锚点 ' + before.key + '→' + after.key + '，偏移 ' + before.offset + '→' + after.offset + 'px'));
        results.push(this.assert(2, '选中身份未因高度变化改变',
          this.app.snapshot().selectedKey === target.itemId, '选中项仍为 ' + target.itemId));

        /* 步骤 3：筛掉当前行（按一个目标不具备的状态过滤） */
        this.log(3, '应用状态过滤，目标分项将被移出当前行集合', { 过滤状态: target.excludeStatus });
        app.setStatusFilter(target.excludeStatus);
        await wait(150, token);
        await nextFrame(token);
        const s3 = this.snapshot(3, '过滤后：目标行已不在列表中');
        results.push(this.assert(3, '当前行确实被筛走',
          !app.rowExists(target.itemId), target.itemId + ' 不在当前行集合'));
        results.push(this.assert(3, '选中项按原身份保留，没有串到同位置的另一条',
          s3.selectedKey === target.itemId,
          '选中仍为 ' + target.itemId + '（虽不可见），实际=' + s3.selectedKey));
        results.push(this.assert(3, '焦点落到最接近的有效行且已滚入可见区',
          s3.focusKey && s3.focusKey !== target.itemId && app.isKeyVisible(s3.focusKey),
          '新焦点=' + s3.focusKey));

        /* 步骤 4：清除过滤，原记录回来；模拟按键把它重新滚入可见区 */
        app.setStatusFilter('');
        await wait(150, token);
        await nextFrame(token);
        const s4 = this.snapshot(4, '清除过滤后');
        results.push(this.assert(4, '清除过滤后原记录重新出现且选中身份不变',
          app.rowExists(target.itemId) && s4.selectedKey === target.itemId,
          target.itemId + ' 回归，选中=' + s4.selectedKey));
        app.scrollKeyIntoView(target.itemId, 'nearest');
        await nextFrame(token);
        results.push(this.assert(4, '键盘式滚动可把目标重新带入可见区',
          app.isKeyVisible(target.itemId), target.itemId + ' 滚入视口'));
        this.snapshot(4, '目标重新滚入可见区');

        /* 步骤 5：排序变化，选中身份仍跟着原记录 */
        app.setSortBy('status');
        await wait(120, token);
        await nextFrame(token);
        const s5 = this.snapshot(5, '按状态排序后');
        results.push(this.assert(5, '排序后选中不串到同位置的另一条',
          s5.selectedKey === target.itemId, '选中仍为 ' + target.itemId));
        app.setSortBy('id');
        await wait(120, token);

        /* 全程：虚拟化是否真的把 DOM 行数压住了（更大数据量由自测驱动另测） */
        const maxRendered = Math.max(s1.renderedCount, s3.renderedCount, s4.renderedCount, s5.renderedCount);
        results.push(this.assert('*', '千行级列表仅渲染视口附近的行',
          maxRendered < 120 && s1.totalRows > 500,
          '峰值已渲染 DOM 行=' + maxRendered + '，总行数=' + s1.totalRows));

        const fail = results.filter((r) => !r).length;
        this._record({
          msg: '重放结束：' + (results.length - fail) + '/' + results.length + ' 项断言通过',
          assert: fail === 0 ? 'ok' : 'fail',
          assertion: fail === 0 ? '全部通过' : fail + ' 项失败',
        });

        window.__SELFTEST_RESULT__ = {
          passed: results.length - fail,
          failed: fail,
          total: results.length,
          entries: this.entries,
        };
        return window.__SELFTEST_RESULT__;
      } catch (err) {
        if (err && err.message === 'canceled') {
          this._record({ msg: '重放已取消', assert: 'fail', assertion: '用户取消' });
        } else {
          this._record({ msg: '重放异常：' + (err && err.message), assert: 'fail', assertion: String(err) });
          window.__SELFTEST_RESULT__ = { passed: 0, failed: 1, total: 1, error: String(err), entries: this.entries };
        }
        return window.__SELFTEST_RESULT__;
      } finally {
        this.running = false;
        this.token = null;
      }
    }

    cancel() {
      if (this.token) this.token.canceled = true;
    }
  }

  window.ReplayRunner = ReplayRunner;
})();
