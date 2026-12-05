/**
 * scheduler.js — 可取消、分块让步的异步重排调度器。
 *
 * 要求：重排（测量 + 分页 + 渲染）可能耗时较长，期间不能冻结界面、
 * 也不能抢走用户正在使用的输入焦点。
 *
 * 做法：
 *  1. 每次 schedule 生成一个 token；过期任务的结果直接丢弃（防止抖动下旧结果覆盖新结果）。
 *  2. 任务内部通过 signal.cancelled 在让步点主动退出。
 *  3. 不调用 .focus() / .blur()，焦点元素在 DOM 复用（按块 id 渲染）下自然保留。
 *  4. cancel() 使当前及所有排队中的任务失效。
 */

export class ReflowScheduler {
  constructor() {
    this.token = 0;
    this.running = false;
  }

  /**
   * @param {(signal: {cancelled: boolean}) => (Promise|void)} task
   * @param {{onStart?, onDone?, onCancel?, onError?}} hooks
   */
  schedule(task, hooks = {}) {
    const myToken = ++this.token;
    const signal = {};
    Object.defineProperty(signal, 'cancelled', {
      get: () => myToken !== this.token,
    });
    this.running = true;
    hooks.onStart?.();

    Promise.resolve()
      .then(() => task(signal))
      .then((result) => {
        if (myToken !== this.token) {
          this.running = false;
          hooks.onCancel?.(result);
          return;
        }
        this.running = false;
        hooks.onDone?.(result);
      })
      .catch((err) => {
        if (myToken !== this.token) {
          this.running = false;
          hooks.onCancel?.();
          return;
        }
        this.running = false;
        hooks.onError?.(err);
      });

    return myToken;
  }

  cancel() {
    this.token += 1;
    this.running = false;
  }
}

/** 让出主线程（宏任务）。每次调用使用独立 MessageChannel，避免共享端口互相覆盖回调 */
export function yieldToBrowser() {
  return new Promise((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        resolve();
      };
      ch.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * 分块处理数组：每 chunkSize 项让步一次；signal 取消则提前返回。
 * @returns {Promise<boolean>} true 正常完成，false 被取消
 */
export async function processInChunks(items, chunkSize, signal, worker) {
  for (let i = 0; i < items.length; i += chunkSize) {
    if (signal.cancelled) return false;
    const end = Math.min(i + chunkSize, items.length);
    for (let j = i; j < end; j += 1) worker(items[j], j);
    await yieldToBrowser();
  }
  return true;
}
