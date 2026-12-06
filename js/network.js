/*
 * Mock 网络层:模拟真实服务端的保存接口。
 *  - 两种模式:auto(按随机/固定延迟自动返回)、manual(请求挂起,等待人工放行)。
 *  - 失败注入:按「设备:项」勾选,勾选项的请求一律返回失败,直到手动取消。
 *  - 每个请求留一条完整记录,便于在「网络请求」面板里观察重叠保存的先后顺序。
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    global.MockNetwork = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function MockNetwork(opts) {
    opts = opts || {};
    this.mode = opts.mode || 'manual';
    this.delay = opts.delay || 900;
    this.failKeys = {}; // { "deviceId:itemId": true }
    this.requests = [];
    this.seq = 0;
    this.onChange = null; // 记录增删/状态变化时回调,驱动界面刷新
  }

  MockNetwork.prototype.failKey = function (deviceId, itemId) {
    return deviceId + ':' + itemId;
  };

  MockNetwork.prototype.setFailing = function (deviceId, itemId, failing) {
    var key = this.failKey(deviceId, itemId);
    if (failing) this.failKeys[key] = true;
    else delete this.failKeys[key];
    this._emit();
  };

  MockNetwork.prototype.isFailing = function (deviceId, itemId) {
    return !!this.failKeys[this.failKey(deviceId, itemId)];
  };

  MockNetwork.prototype.clearFailures = function () {
    this.failKeys = {};
    this._emit();
  };

  /**
   * 发送一个(批量)保存请求。
   * req: { deviceId, items: [{ itemId, reqVer, payload }] }
   * 返回请求记录;完成后记录上会带 results,并触发 onChange。
   */
  MockNetwork.prototype.send = function (req) {
    var self = this;
    var rec = {
      id: ++this.seq,
      sentAt: new Date(),
      deviceId: req.deviceId,
      items: req.items.map(function (x) {
        return { itemId: x.itemId, reqVer: x.reqVer, payload: x.payload };
      }),
      status: 'pending', // pending | ok | partial | failed
      results: null
    };
    this.requests.unshift(rec);
    this._emit();

    if (this.mode === 'auto') {
      rec.timer = setTimeout(function () {
        self._complete(rec);
      }, this.delay);
    }
    return rec;
  };

  /** 计算某个请求完成时每项的成败(放行瞬间才读取失败注入配置,更贴近真实网络)。 */
  MockNetwork.prototype._complete = function (rec) {
    if (rec.status !== 'pending') return;
    var self = this;
    rec.results = rec.items.map(function (x) {
      var failing = self.isFailing(rec.deviceId, x.itemId);
      return {
        itemId: x.itemId,
        reqVer: x.reqVer,
        ok: !failing,
        error: failing ? '模拟失败:该项被注入失败' : null
      };
    });
    var failedCount = rec.results.filter(function (r) { return !r.ok; }).length;
    rec.status = failedCount === 0 ? 'ok' : (failedCount === rec.results.length ? 'failed' : 'partial');
    this._emit();
  };

  /** 手动模式:放行指定请求。 */
  MockNetwork.prototype.release = function (recId) {
    var rec = this.requests.find(function (r) { return r.id === recId; });
    if (rec && rec.status === 'pending') this._complete(rec);
  };

  MockNetwork.prototype.releaseAll = function () {
    var self = this;
    this.requests.forEach(function (rec) {
      if (rec.status === 'pending') self._complete(rec);
    });
  };

  MockNetwork.prototype.pendingCount = function () {
    return this.requests.filter(function (r) { return r.status === 'pending'; }).length;
  };

  MockNetwork.prototype.clearRecords = function () {
    var self = this;
    this.requests.forEach(function (rec) {
      if (rec.timer) clearTimeout(rec.timer);
    });
    this.requests = [];
    this._emit();
  };

  MockNetwork.prototype._emit = function () {
    if (typeof this.onChange === 'function') this.onChange();
  };

  return MockNetwork;
});
