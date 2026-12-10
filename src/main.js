const revision = document.querySelector('#revision');
const entry = document.querySelector('#entry');
const receipt = document.querySelector('#receipt');
const size = 16 * 1024;
async function read() {
  const item = Number(entry.value) + 1;
  const version = revision.value;
  try {
    const response = await fetch(`/${version}.pack`, { cache: 'no-store' });
    if (!response.ok) throw new Error('封存包暂不可读');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const offset = (item - 1) * size;
    if (bytes.byteLength < offset + size) throw new Error('凭条内容不完整');
    receipt.textContent = new TextDecoder().decode(bytes.slice(offset, offset + 220)).split('\n')[0];
  } catch (error) {
    receipt.textContent = error.message;
  }
}
document.querySelector('#read').onclick = read;
document.querySelector('#retry').onclick = read;
