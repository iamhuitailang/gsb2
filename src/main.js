const revision = document.querySelector('#revision');
const entry = document.querySelector('#entry');
const receipt = document.querySelector('#receipt');

const SLOT_SIZE = 16 * 1024;
// 同版同条目抽阅过一次后直接复用，键里带版本，旧包的凭条不会混进新包
const cache = new Map();
let activeController = null;
let activeToken = 0;

class ReceiptError extends Error {}

// 单槽最多等多久、流空闲多久判定为读不全。正常链路一个槽位会连续到齐，
// 只有连接被截断且对端迟迟不结束时，空闲看门狗才会触发。
const READ_DEADLINE_MS = 30_000;
const IDLE_TIMEOUT_MS = 800;

// 读满一个定长槽位；连接提前关闭（截短）或流停滞都会立刻报可重试错误，
// 不依赖 arrayBuffer() 干等浏览器自己的超时，也不会多读正文。
async function readExactSlot(response) {
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let idleTimer;
  let stalled = false;
  const armIdle = () => {
    clearTimeout(idleTimer);
    // 到点仍没有新字节：截短的连接会一直挂着，主动取消并按读不全处理
    idleTimer = setTimeout(() => { stalled = true; reader.cancel().catch(() => {}); }, IDLE_TIMEOUT_MS);
  };
  const hardLimit = setTimeout(() => { stalled = true; reader.cancel().catch(() => {}); }, READ_DEADLINE_MS);
  try {
    armIdle();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > SLOT_SIZE) throw new ReceiptError('凭条内容长度异常，请重试');
      chunks.push(value);
      armIdle(); // 有新字节到达，重新计时空闲窗口
    }
  } catch (error) {
    if (error.name === 'AbortError') throw new ReceiptError('凭条读取已取消，请重试');
    throw error;
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(hardLimit);
    reader.releaseLock();
  }
  if (stalled) throw new ReceiptError('凭条内容不完整，请重试');
  if (total !== SLOT_SIZE) throw new ReceiptError('凭条内容不完整，请重试');
  const slot = new Uint8Array(SLOT_SIZE);
  let offset = 0;
  for (const chunk of chunks) { slot.set(chunk, offset); offset += chunk.byteLength; }
  return slot;
}

// 只从封存包里拉取该条目对应的定长槽位，绝不下载整包
async function fetchSlot(version, index) {
  const start = index * SLOT_SIZE;
  const end = start + SLOT_SIZE - 1;
  const response = await fetch(`/${version}.pack`, {
    cache: 'no-store',
    headers: { Range: `bytes=${start}-${end}` },
    signal: activeController.signal,
  });
  if (response.status !== 206) {
    // 服务器忽略 Range 回整包时直接放弃正文，守住 24KiB 传输上限
    await response.body?.cancel().catch(() => {});
    throw new ReceiptError('封存包暂不支持分片读取，请重试');
  }
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
  if (!match || Number(match[1]) !== start || Number(match[2]) !== end) {
    await response.body?.cancel().catch(() => {});
    throw new ReceiptError('封存包分片位置不正确，请重试');
  }
  const slot = await readExactSlot(response);
  const newline = slot.indexOf(0x0a);
  if (newline < 0) throw new ReceiptError('凭条格式无法识别，请重试');
  const text = new TextDecoder().decode(slot.subarray(0, newline));
  // 版本与条目编号必须与所选一致，防止旧版凭条或错位数据冒充结果
  const expected = String(index + 1).padStart(3, '0');
  const header = new RegExp(`^${version} / 凭条 ${expected} / 交接码 \\d{6}$`);
  if (!header.test(text)) throw new ReceiptError('凭条与所选条目或版本不符，请重试');
  return text;
}

async function read() {
  const index = Number(entry.value);
  const version = revision.value;
  const key = `${version}/${index}`;
  const token = ++activeToken;
  activeController?.abort();
  activeController = new AbortController();
  receipt.textContent = '读取中…';

  const cached = cache.get(key);
  if (cached !== undefined) {
    receipt.textContent = cached;
    return;
  }
  try {
    const text = await fetchSlot(version, index);
    cache.set(key, text);
    // 连续切换时只采纳最后一次点击的结果，先回来的旧请求不得占用结果框
    if (token !== activeToken) return;
    receipt.textContent = text;
  } catch (error) {
    if (token !== activeToken || error.name === 'AbortError') return;
    // 网络层错误也归一为可重试提示；失败一律清空旧结果，不挂出上一次的数据
    receipt.textContent = error instanceof ReceiptError ? error.message : '封存包读取失败，请重试';
  }
}

document.querySelector('#read').onclick = read;
document.querySelector('#retry').onclick = read;
