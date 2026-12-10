const input = document.querySelector('#alias');
const list = document.querySelector('#records');
const status = document.querySelector('#status');
const records = [];

// 全半角等价归一：全角空格转半角、全角可打印字符转半角，再去除首尾空白
function normalize(value) {
  return value
    .replace(/　/g, ' ')
    .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .trim();
}

function register() {
  const text = input.value.trim();
  if (!text) return;
  const alias = normalize(text);
  if (!alias) return;
  if (records.some(record => record.alias === alias)) {
    status.textContent = `别名 ${alias} 与已有记录重复，请核对后再提交`;
    return;
  }
  records.push({ text, alias });
  const row = document.createElement('li');
  row.textContent = text;
  list.append(row);
  status.textContent = `已登记 ${text}`;
  input.value = '';
}

let composing = false;
input.addEventListener('compositionstart', () => { composing = true; });
input.addEventListener('compositionend', () => { composing = false; });
input.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  // 输入法组字（含选字确认、取消）期间的回车不登记
  if (composing || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  register();
});
document.querySelector('#register').onclick = register;

// 批量校对按需加载：首次点击才下载它的专用脚本与校对表
let audit;
async function openAudit() {
  audit ??= await import('./audit.js');
  audit.show(records);
}
document.querySelector('#audit').onclick = openAudit;
