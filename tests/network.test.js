/* Mock 网络层测试:node --test tests/network.test.js */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const MockNetwork = require('../js/network.js');

const D = 'assembly';
function req(items) {
  return {
    deviceId: D,
    items: items.map(([itemId, reqVer, value]) => ({
      itemId, reqVer, payload: { value, note: '' }
    }))
  };
}

test('手动模式:发送后挂起,放行时才出结果', () => {
  const net = new MockNetwork({ mode: 'manual' });
  const rec = net.send(req([['1', 1, 'ok']]));
  assert.equal(rec.status, 'pending');
  assert.equal(net.pendingCount(), 1);

  net.release(rec.id);
  assert.equal(rec.status, 'ok');
  assert.equal(rec.results[0].ok, true);
  assert.equal(net.pendingCount(), 0);
});

test('失败注入:放行时按配置返回单项失败,形成部分失败', () => {
  const net = new MockNetwork({ mode: 'manual' });
  net.setFailing(D, '2', true);
  const rec = net.send(req([['1', 1, 'ok'], ['2', 1, 'ng'], ['3', 1, 'pending']]));
  net.release(rec.id);

  assert.equal(rec.status, 'partial');
  const byId = Object.fromEntries(rec.results.map((r) => [r.itemId, r]));
  assert.equal(byId['1'].ok, true);
  assert.equal(byId['2'].ok, false);
  assert.match(byId['2'].error, /模拟失败/);
  assert.equal(byId['3'].ok, true);
});

test('全部项被注入失败时状态为 failed', () => {
  const net = new MockNetwork({ mode: 'manual' });
  net.setFailing(D, '1', true);
  net.setFailing(D, '2', true);
  const rec = net.send(req([['1', 1, 'ok'], ['2', 1, 'ng']]));
  net.release(rec.id);
  assert.equal(rec.status, 'failed');

  net.setFailing(D, '1', false);
  net.setFailing(D, '2', false);
  const rec2 = net.send(req([['1', 2, 'ok'], ['2', 2, 'ng']]));
  net.release(rec2.id);
  assert.equal(rec2.status, 'ok');
});

test('releaseAll 放行所有挂起请求;clearRecords 清空历史', () => {
  const net = new MockNetwork({ mode: 'manual' });
  net.send(req([['1', 1, 'ok']]));
  net.send(req([['2', 1, 'ng']]));
  assert.equal(net.pendingCount(), 2);
  net.releaseAll();
  assert.equal(net.pendingCount(), 0);

  net.clearRecords();
  assert.equal(net.requests.length, 0);
});

test('自动模式:按延迟自动完成(用假定时器快速验证)', async (t) => {
  const net = new MockNetwork({ mode: 'auto', delay: 10 });
  await new Promise((resolve) => {
    net.onChange = () => {
      if (net.pendingCount() === 0) resolve();
    };
    net.send(req([['1', 1, 'ok']]));
  });
  assert.equal(net.requests[0].status, 'ok');
});

test('请求记录保留每项携带的版本号,供状态机对账', () => {
  const net = new MockNetwork({ mode: 'manual' });
  const rec = net.send(req([['1', 3, 'ng']]));
  assert.equal(rec.items[0].reqVer, 3);
  net.release(rec.id);
  assert.equal(rec.results[0].reqVer, 3);
});
