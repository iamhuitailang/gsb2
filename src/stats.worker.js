// 统计 Worker：180000 行的构建与统计全部在后台线程分片完成，
// 主线程不承载任何长任务，缩放/高亮在计算期间始终可操作。
import { COUNT, buildDataset, summarize } from './data-model.js';

let datasetPromise = null;
let token = 0;

const yieldToEventLoop = () => new Promise(resolve => setTimeout(resolve, 0));

function ensureDataset(mode, unit) {
  if (!datasetPromise) {
    datasetPromise = buildDataset(mode, unit, async done => {
      // 每片结束上报一次构建进度，再让出事件循环，保持 Worker 可响应新消息。
      postMessage({ type: 'build-progress', done, total: COUNT });
      await yieldToEventLoop();
    });
  }
  return datasetPromise;
}

async function compute(message) {
  const current = ++token;
  try {
    const data = await ensureDataset(message.mode, message.unit);
    // 构建完成后把只读视图交给主线程供图表使用（Worker 保留副本继续做统计）。
    postMessage({
      type: 'dataset',
      token: current,
      bands: data.bands,
      value: data.value,
      bandOf: data.bandOf,
      missing: data.missing,
      rowId: data.rowId,
    });

    const stats = await summarize(data, message.range, message.limit, async done => {
      postMessage({ type: 'compute-progress', token: current, done, total: COUNT });
      await yieldToEventLoop();
    });
    // 汇总结果只含 46 个测组，直接结构化拷贝即可。
    postMessage({
      type: 'result',
      token: current,
      stats: {
        sum: Array.from(stats.sum),
        samples: Array.from(stats.samples),
        zeros: Array.from(stats.zeros),
        missingCount: Array.from(stats.missingCount),
        size: stats.size,
      },
    });
  } catch (error) {
    postMessage({ type: 'error', token: current, message: String((error && error.message) || error) });
  }
}

onmessage = event => {
  const message = event.data;
  if (message.type === 'compute') compute(message);
};
