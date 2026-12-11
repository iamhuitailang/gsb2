const room = document.querySelector('#room');
const draft = document.querySelector('#draft');
const revision = document.querySelector('#revision');
const retry = document.querySelector('#retry');

let inflight = 0;

async function read() {
  // 只更新修订展示区，绝不触碰便笺等用户输入状态
  const selected = room.value;
  const requestId = ++inflight;
  revision.textContent = '读修订中';
  retry.hidden = true;
  try {
    const response = await fetch(`/revision?room=${selected}`);
    if (!response.ok) throw new Error('暂时读不到修订');
    if (requestId !== inflight) return;
    revision.textContent = `${selected} / R${(await response.json()).revision}`;
  } catch (error) {
    if (requestId !== inflight) return;
    revision.textContent = error.message;
    retry.hidden = false;
  }
}

// bfcache 恢复时 JS 上下文与 DOM 原样保留，便笺、选中房间和光标位置不会丢；
// 这里只补一次最新修订查询，每次恢复最多触发一次
addEventListener('pageshow', event => {
  document.body.dataset.restored = String(event.persisted);
  if (event.persisted) read();
});

room.onchange = read;
retry.onclick = read;
read();
