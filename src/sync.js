// 同源多标签共享的修订读取层。
// - BroadcastChannel：跨标签广播完整数据、缓存请求与失败。
// - Web Locks：按“区 + 版本”串行化，同一版本整套记录只通过网络读取一次；
//   锁在标签页退出（含崩溃）时由浏览器自动释放，存活标签可立刻接管，不会卡住。
const CHANNEL_NAME = 'settlement-records-sync';
const OFFER_MS = 80; // 先给其他标签一个直接交付缓存的机会
const WAIT_MS = 600; // 等其他标签取数的上限；超时则自己抢锁

export function createSync({ fetchRevision, onData } = {}) {
  const channel = new BroadcastChannel(CHANNEL_NAME);
  const cache = new Map(); // resource -> payload，本次浏览会话内同区同版本不再重复取
  const inflight = new Map(); // resource -> 本标签正在进行的取数 Promise
  const waiters = new Map(); // resource -> 等待他标签结果的回调集合

  function deliver(resource, payload) {
    cache.set(resource, payload);
    const list = waiters.get(resource);
    if (list) {
      waiters.delete(resource);
      for (const { resolve } of list) resolve(payload);
    }
  }

  function fail(resource, error) {
    const list = waiters.get(resource);
    if (list) {
      waiters.delete(resource);
      for (const { reject } of list) reject(error);
    }
  }

  function waitFor(resource) {
    if (cache.has(resource)) return Promise.resolve(cache.get(resource));
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      const list = waiters.get(resource) ?? [];
      list.push(entry);
      waiters.set(resource, list);
      entry.timer = setTimeout(() => {
        const current = waiters.get(resource);
        if (!current) return;
        const index = current.indexOf(entry);
        if (index >= 0) current.splice(index, 1);
        if (!current.length) waiters.delete(resource);
        reject(new Error('wait-timeout'));
      }, WAIT_MS);
    });
  }

  // 拿到锁的标签负责真正发请求；其他标签等广播或排队拿锁。
  async function attemptFetch(resource, key, rev) {
    return navigator.locks.request('read:' + resource, async () => {
      const cached = cache.get(resource);
      if (cached) return cached; // 等锁期间已有别的标签取完
      try {
        const payload = await fetchRevision(key, rev);
        deliver(resource, payload);
        channel.postMessage({ type: 'data', resource, payload });
        return payload;
      } catch (error) {
        fail(resource, error);
        channel.postMessage({ type: 'error', resource, reason: String(error?.message ?? error) });
        throw error;
      }
    });
  }

  // 取数失败后的接管：先等其他持锁标签，等不到就本标签重试一次。
  async function runWithFailover(resource, key, rev) {
    try {
      return await attemptFetch(resource, key, rev);
    } catch (error) {
      inflight.delete(resource);
      try {
        return await waitFor(resource);
      } catch {
        if (inflight.has(resource)) return inflight.get(resource);
        const retry = attemptFetch(resource, key, rev);
        inflight.set(resource, retry);
        retry.finally(() => inflight.delete(resource));
        return retry;
      }
    }
  }

  // 先问一圈：其他标签若已有该版本，直接回传，省一次完整读取。
  function offer(resource) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('offer-timeout')), OFFER_MS);
      waitFor(resource).then(
        payload => { clearTimeout(timer); resolve(payload); },
        error => { clearTimeout(timer); reject(error); },
      );
    });
  }

  async function coordinate(key, rev) {
    const resource = key + ':' + rev;
    const cached = cache.get(resource);
    if (cached) return cached;

    channel.postMessage({ type: 'want', resource });
    try {
      return await offer(resource);
    } catch {
      // 无人应答，走锁协调。
    }

    if (inflight.has(resource)) return inflight.get(resource);
    const task = runWithFailover(resource, key, rev);
    inflight.set(resource, task);
    task.finally(() => inflight.delete(resource));
    return task;
  }

  channel.onmessage = event => {
    const message = event.data;
    if (!message || typeof message !== 'object' || !message.resource) return;
    if (message.type === 'data') {
      deliver(message.resource, message.payload);
      onData?.(message.resource, message.payload);
    } else if (message.type === 'error') {
      fail(message.resource, new Error(message.reason ?? 'peer-fetch-failed'));
    } else if (message.type === 'want' && cache.has(message.resource)) {
      // 新标签询问缓存：手里有就直接发一份。
      channel.postMessage({ type: 'data', resource: message.resource, payload: cache.get(message.resource) });
    }
  };

  function close() {
    channel.close();
  }

  return { coordinate, close };
}
