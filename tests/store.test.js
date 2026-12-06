/* 状态机单元测试:node --test tests/store.test.js(无需任何依赖) */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Store = require('../js/store.js');

function freshState() {
  return { devices: {} };
}
const D = 'assembly';
const I = '2';

test('未填写的初始状态为 idle', () => {
  const s = freshState();
  const e = Store.entry(s, D, I);
  assert.equal(Store.getStatus(e), 'idle');
  assert.equal(e.draftVer, 0);
  assert.equal(e.savedVer, 0);
});

test('修改草稿产生新版本,状态变为 dirty', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'ok' });
  let e = Store.entry(s, D, I);
  assert.equal(e.draftValue, 'ok');
  assert.equal(e.draftVer, 1);
  assert.equal(Store.getStatus(e), 'dirty');

  Store.setDraft(s, D, I, { note: '压力表读数正常' });
  e = Store.entry(s, D, I);
  assert.equal(e.draftVer, 2, '改备注同样升版本');
  assert.equal(e.draftValue, 'ok');
});

test('最新版本保存成功后写入 saved,状态为 synced', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'ok' });
  const begin = Store.beginSave(s, D, I);
  assert.equal(Store.getStatus(Store.entry(s, D, I)), 'saving');
  const out = Store.resolveSave(s, D, I, { reqVer: begin.reqVer, ok: true });
  assert.equal(out.applied, true);
  assert.equal(out.reason, 'saved');
  const e = Store.entry(s, D, I);
  assert.equal(e.savedValue, 'ok');
  assert.equal(e.savedVer, 1);
  assert.equal(e.inflight, 0);
  assert.equal(Store.getStatus(e), 'synced');
});

test('核心竞态:旧请求晚返回成功,不覆盖更新的草稿和已保存值', () => {
  const s = freshState();
  // v1 保存,请求挂起
  Store.setDraft(s, D, I, { value: 'ok' });
  const first = Store.beginSave(s, D, I);
  assert.equal(first.reqVer, 1);

  // 用户又改成 v2 并再次保存
  Store.setDraft(s, D, I, { value: 'ng' });
  const second = Store.beginSave(s, D, I);
  assert.equal(second.reqVer, 2);
  assert.equal(Store.entry(s, D, I).inflight, 2);

  // v1 的响应最后才成功:必须被拦截
  const stale = Store.resolveSave(s, D, I, { reqVer: first.reqVer, ok: true });
  assert.equal(stale.applied, false);
  assert.equal(stale.reason, 'stale-success');
  let e = Store.entry(s, D, I);
  assert.equal(e.draftValue, 'ng', '草稿保持用户最新输入');
  assert.equal(e.draftVer, 2);
  assert.equal(e.savedValue, null, '旧响应不能写入已保存值');
  assert.equal(e.savedVer, 0);
  assert.equal(e.inflight, 1);
  assert.equal(Store.getStatus(e), 'saving');

  // v2 成功:正常落库
  const latest = Store.resolveSave(s, D, I, { reqVer: second.reqVer, ok: true });
  assert.equal(latest.applied, true);
  e = Store.entry(s, D, I);
  assert.equal(e.savedValue, 'ng');
  assert.equal(e.savedVer, 2);
  assert.equal(Store.getStatus(e), 'synced');
});

test('乱序场景反过来:新响应先成功,旧响应再成功也不会回退已保存值', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'ok' });
  const first = Store.beginSave(s, D, I);
  Store.setDraft(s, D, I, { value: 'ng' });
  const second = Store.beginSave(s, D, I);

  Store.resolveSave(s, D, I, { reqVer: second.reqVer, ok: true });
  const stale = Store.resolveSave(s, D, I, { reqVer: first.reqVer, ok: true });
  assert.equal(stale.reason, 'stale-success');
  const e = Store.entry(s, D, I);
  assert.equal(e.savedValue, 'ng');
  assert.equal(e.savedVer, 2);
  assert.equal(e.draftValue, 'ng');
});

test('保存失败保留草稿并挂错误,状态为 error,重试成功后清除错误', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'pending' });
  const begin = Store.beginSave(s, D, I);
  const fail = Store.resolveSave(s, D, I, { reqVer: begin.reqVer, ok: false, error: '网络超时' });
  assert.equal(fail.reason, 'failed');
  let e = Store.entry(s, D, I);
  assert.equal(e.draftValue, 'pending', '失败不清空草稿');
  assert.equal(e.draftVer, 1);
  assert.equal(e.savedVer, 0);
  assert.equal(e.lastError, '网络超时');
  assert.equal(Store.getStatus(e), 'error');

  // 用户直接重试(草稿未改,版本不变)
  const retry = Store.beginSave(s, D, I);
  assert.equal(retry.reqVer, 1);
  const ok = Store.resolveSave(s, D, I, { reqVer: retry.reqVer, ok: true });
  assert.equal(ok.reason, 'saved');
  e = Store.entry(s, D, I);
  assert.equal(e.lastError, null);
  assert.equal(Store.getStatus(e), 'synced');
});

test('失败后用户改了草稿再重试:重试携带新版本,成功后按新草稿落库', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'ng' });
  const first = Store.beginSave(s, D, I);
  Store.resolveSave(s, D, I, { reqVer: first.reqVer, ok: false, error: '500' });

  Store.setDraft(s, D, I, { value: 'ok' });
  const e = Store.entry(s, D, I);
  assert.equal(e.draftVer, 2);
  assert.equal(e.lastError, null, '重新编辑会清掉旧错误提示');
  const retry = Store.beginSave(s, D, I);
  assert.equal(retry.reqVer, 2);
  Store.resolveSave(s, D, I, { reqVer: 2, ok: true });
  assert.deepEqual(
    { v: Store.entry(s, D, I).savedValue, ver: Store.entry(s, D, I).savedVer },
    { v: 'ok', ver: 2 }
  );
});

test('旧版本请求失败、但更新版本请求仍在飞行时,错误让位不覆盖新请求状态', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'ok' });
  const first = Store.beginSave(s, D, I); // v1 在飞
  Store.setDraft(s, D, I, { value: 'ng' });
  const second = Store.beginSave(s, D, I); // v2 在飞
  assert.equal(Store.entry(s, D, I).inflight, 2);

  const staleFail = Store.resolveSave(s, D, I, { reqVer: first.reqVer, ok: false, error: '超时' });
  assert.equal(staleFail.reason, 'stale-failure');
  let e = Store.entry(s, D, I);
  assert.equal(e.lastError, null, '有更新请求在飞,不挂错误');
  assert.equal(Store.getStatus(e), 'saving');

  // v2 成功,整体转同步
  Store.resolveSave(s, D, I, { reqVer: second.reqVer, ok: true });
  e = Store.entry(s, D, I);
  assert.equal(Store.getStatus(e), 'synced');
  assert.equal(e.savedValue, 'ng');
});

test('重叠请求中旧请求失败且新请求也失败:最终草稿保留并提示重试', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'ok' });
  const first = Store.beginSave(s, D, I);
  Store.setDraft(s, D, I, { value: 'ng' });
  const second = Store.beginSave(s, D, I);

  Store.resolveSave(s, D, I, { reqVer: first.reqVer, ok: false, error: '旧请求超时' });
  assert.equal(Store.entry(s, D, I).inflight, 1);
  const last = Store.resolveSave(s, D, I, { reqVer: second.reqVer, ok: false, error: '新请求 500' });
  assert.equal(last.reason, 'failed');
  const e = Store.entry(s, D, I);
  assert.equal(e.draftValue, 'ng', '草稿始终是用户最后输入');
  assert.equal(e.savedValue, null);
  assert.equal(Store.getStatus(e), 'error');
});

test('lists 按状态分组,resetDevice 清空设备数据', () => {
  const s = freshState();
  const ids = ['1', '2', '3'];
  Store.setDraft(s, D, '1', { value: 'ok' });
  Store.setDraft(s, D, '2', { value: 'ng' });
  Store.setDraft(s, D, '3', { value: 'pending' });
  const begin2 = Store.beginSave(s, D, '2');
  Store.resolveSave(s, D, '2', { reqVer: begin2.reqVer, ok: true });
  const begin3 = Store.beginSave(s, D, '3');
  Store.resolveSave(s, D, '3', { reqVer: begin3.reqVer, ok: false, error: 'x' });

  const groups = Store.lists(s, D, ids);
  assert.deepEqual(groups.idle, []);
  assert.deepEqual(groups.dirty, ['1']);
  assert.deepEqual(groups.synced, ['2']);
  assert.deepEqual(groups.error, ['3']);

  Store.resetDevice(s, D);
  assert.equal(Store.getStatus(Store.entry(s, D, '1')), 'idle');
});

test('canSave:未填写不可存;有新草稿可存;已发送同版本在飞行中不重复发', () => {
  const s = freshState();
  assert.equal(Store.canSave(s, D, I), false, '未填写不可保存');

  Store.setDraft(s, D, I, { value: 'ok' });
  assert.equal(Store.canSave(s, D, I), true, '新草稿可保存');

  Store.beginSave(s, D, I); // v1 已发送、在飞行
  assert.equal(Store.canSave(s, D, I), false, '同版本请求在飞行,不重复发送');

  Store.setDraft(s, D, I, { value: 'ng' }); // 草稿升到 v2
  assert.equal(Store.canSave(s, D, I), true, '出现未发送的新版本,可发起重叠保存');
});

test('canSave:失败后允许重试,重试在飞行时不重复;成功同步后不再可存', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'ok' });
  const begin = Store.beginSave(s, D, I);
  Store.resolveSave(s, D, I, { reqVer: begin.reqVer, ok: false, error: '超时' });
  assert.equal(Store.canSave(s, D, I), true, '失败且无飞行请求,可重试');

  const retry = Store.beginSave(s, D, I);
  assert.equal(Store.canSave(s, D, I), false, '重试请求已在飞行,不可重复发');
  Store.resolveSave(s, D, I, { reqVer: retry.reqVer, ok: true });
  assert.equal(Store.canSave(s, D, I), false, '已同步且无新草稿,无需再存');
});

test('重叠保存的完整编排:两次 beginSave 分别携带 v1/v2,lastSentVer 跟随最新请求', () => {
  const s = freshState();
  Store.setDraft(s, D, I, { value: 'ok' });
  const r1 = Store.beginSave(s, D, I);
  assert.equal(Store.entry(s, D, I).lastSentVer, 1);

  Store.setDraft(s, D, I, { value: 'ng' });
  const r2 = Store.beginSave(s, D, I);
  assert.equal(r1.reqVer, 1);
  assert.equal(r2.reqVer, 2);
  assert.equal(Store.entry(s, D, I).lastSentVer, 2);
  assert.equal(Store.entry(s, D, I).inflight, 2);
});
