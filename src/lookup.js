import lookupData from './lookup-data.json';

// 历史前缀索引。数据量大（上万条、数万片段），整体放在动态加载的 chunk 中，
// 按时间预算分块构建，块间通过消息通道让出主线程，避免长任务卡住交互。
const fragments = new Map();
const BUDGET_MS = 12;
let cursor = 0;

// MessageChannel 的回派不受 setTimeout 嵌套 4ms 钳制，让出后可尽快恢复
let yieldToHost;
let releaseHost;
if (typeof MessageChannel !== 'undefined') {
  const callbacks = [];
  const channel = new MessageChannel();
  channel.port1.onmessage = () => callbacks.shift()();
  releaseHost = () => {
    channel.port1.unref?.();
    channel.port2.unref?.();
  };
  yieldToHost = () => new Promise(resolve => {
    callbacks.push(resolve);
    channel.port2.postMessage(null);
  });
} else {
  yieldToHost = () => new Promise(resolve => setTimeout(resolve, 0));
  releaseHost = () => {};
}

function buildRow() {
  const row = lookupData[cursor++];
  const normalized = row.label.normalize('NFKC').toLowerCase();
  for (let stop = 1; stop <= normalized.length; stop++) {
    const key = normalized.slice(0, stop);
    const list = fragments.get(key);
    if (list) list.push(row.key);
    else fragments.set(key, [row.key]);
  }
}

async function build() {
  while (cursor < lookupData.length) {
    const deadline = performance.now() + BUDGET_MS;
    do {
      buildRow();
    } while (cursor < lookupData.length && performance.now() < deadline);
    await yieldToHost();
  }
  // 构建结束后解除端口引用，避免 Node 测试环境中事件循环无法退出
  releaseHost();
}

export const lookupReady = build();

export function lookupMatches(input) {
  return fragments.get(input.normalize('NFKC').toLowerCase()) ?? [];
}
