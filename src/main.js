const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const openButton = document.querySelector('#open');
const dataStates = new Map();
let active;
let stateToken = 0;
let panelToken = 0;

function here() {
  return new URL(location.href);
}
function selected(url = here()) {
  const area = url.searchParams.get('area');
  return [...areaControl.options].some(option => option.value === area) ? area : 'central';
}
async function read(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('暂时无法读取记录');
  return res.json();
}
const summaryFor = area => read('/api/records?area=' + area);
const details = () => import('./details.js');
const report = () => import('./csv.js');

async function showEntries(area) {
  const generation = ++panelToken;
  entries.hidden = false;
  entries.textContent = '读取中';
  const search = new URLSearchParams({area});
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  const base = dataStates.get(area) ?? summaryFor(area);
  // 记录请求与批次请求并行发出, 不等待批次响应
  const rowsRequest = read('/api/entries?' + search);
  let release;
  try {
    release = await base;
    if (generation !== panelToken || area !== selected()) return;
    // 批次已返回: 先展示标题, 记录仍在加载时保留加载状态
    const heading = document.createElement('h2');
    heading.textContent = release.name + ' · ' + release.id;
    const pending = document.createElement('p');
    pending.className = 'loading';
    pending.textContent = '读取中';
    entries.replaceChildren(heading, pending);
  } catch (error) {
    if (generation === panelToken && area === selected()) entries.textContent = error.message;
    return;
  }
  try {
    const response = await rowsRequest;
    const kit = await details();
    if (generation !== panelToken || area !== selected()) return;
    kit.renderEntries(entries, release, response.rows);
  } catch (error) {
    if (generation !== panelToken || area !== selected()) return;
    const heading = entries.querySelector('h2');
    const notice = document.createElement('p');
    notice.className = 'error';
    notice.textContent = error.message;
    entries.replaceChildren(...(heading ? [heading] : []), notice);
  }
}

async function present() {
  const url = here();
  const area = selected(url);
  const generation = ++stateToken;
  areaControl.value = area;
  document.querySelector('#download').disabled = true;
  const current = summaryFor(area);
  dataStates.set(area, current);
  if (url.searchParams.get('view') === 'records') void showEntries(area);
  else {
    ++panelToken;
    entries.hidden = true;
  }
  const release = await current;
  if (generation !== stateToken) return;
  active = release;
  document.querySelector('#area-name').textContent = release.name;
  document.querySelector('#summary').textContent = release.id + ' · ' + release.status;
  document.querySelector('#download').disabled = false;
}

function update(area, panelOpen) {
  const url = here();
  url.searchParams.set('area', area);
  if (panelOpen) url.searchParams.set('view', 'records');
  else url.searchParams.delete('view');
  history.pushState(null, '', url);
  void present();
}

areaControl.addEventListener('change', () => update(areaControl.value, !entries.hidden));
openButton.addEventListener('click', () => {
  if (!entries.hidden) update(areaControl.value, false);
  else update(areaControl.value, true);
});
document.querySelector('#download').addEventListener('click', async () => {
  const release = active;
  const kit = await report();
  if (release) kit.download(release);
});
addEventListener('popstate', () => { void present(); });
void present();

// 首屏以外的现场样图: 初始不带 src, 接近视口时再请求, 避免冷开拉取整组图片
const mediaImages = document.querySelectorAll('section.media img[data-src]');
if ('IntersectionObserver' in window) {
  const imageObserver = new IntersectionObserver(observed => {
    for (const entry of observed) {
      if (!entry.isIntersecting) continue;
      const img = entry.target;
      img.src = img.dataset.src;
      imageObserver.unobserve(img);
    }
  }, {rootMargin: '200px 0px'});
  mediaImages.forEach(img => imageObserver.observe(img));
} else {
  mediaImages.forEach(img => { img.src = img.dataset.src; });
}
const field = document.querySelector('#lookup');
field.addEventListener('input', async () => {
  const sent = field.value;
  const area = areaControl.value;
  const output = document.querySelector('#findings');
  if (!sent.trim()) { output.textContent = ''; return; }
  const result = await read('/api/search?' + new URLSearchParams({q:sent, area}));
  if (sent !== field.value || area !== areaControl.value) return;
  output.textContent = result.rows.length ? result.rows.map(row => row.note).join(' · ') : '没有匹配记录';
});
