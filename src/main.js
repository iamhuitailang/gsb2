import { lookupMatches, primeIndex, searchInArea } from './lookup-core.js';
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
// 历史样本前缀索引惰性构建，放到空闲期预热，避免首屏长任务。
if ('requestIdleCallback' in window) {
  requestIdleCallback(() => { void primeIndex(); }, { timeout: 2000 });
} else {
  setTimeout(() => { void primeIndex(); }, 0);
}
window.lookupMatches = lookupMatches;

async function showEntries(area) {
  const generation = ++panelToken;
  entries.hidden = false;
  entries.textContent = '读取中';
  const search = new URLSearchParams({area});
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  const base = dataStates.get(area) ?? summaryFor(area);
  const request = () => read('/api/entries?' + search);
  try {
  const [release, response] = await Promise.all([base, request()]);
    const kit = await details();
    if (generation !== panelToken || area !== selected()) return;
    kit.renderEntries(entries, release, response.rows);
  } catch (error) {
    if (generation === panelToken) entries.textContent = error.message;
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

// 样图位于首屏之外：概览态不发起任何图片请求，滚动临近时才挂载 src。
const lazyImages = document.querySelectorAll('img[data-src]');
const loadImage = image => {
  image.src = image.dataset.src;
  image.removeAttribute('data-src');
};
if ('IntersectionObserver' in window && lazyImages.length) {
  const imageObserver = new IntersectionObserver(seen => {
    for (const entry of seen) {
      if (!entry.isIntersecting) continue;
      loadImage(entry.target);
      imageObserver.unobserve(entry.target);
    }
  }, { rootMargin: '200px 0px' });
  for (const image of lazyImages) imageObserver.observe(image);
} else {
  for (const image of lazyImages) loadImage(image);
}

const field = document.querySelector('#lookup');
field.addEventListener('input', async () => {
  const sent = field.value;
  const area = areaControl.value;
  const output = document.querySelector('#findings');
  if (!sent.trim()) { output.textContent = ''; return; }
  // 直接读取本地共享档案，不再等待另一站接口；宽前缀与精确编号返回全部匹配。
  const rows = await searchInArea(sent, area);
  if (sent !== field.value || area !== areaControl.value) return;
  output.textContent = rows.length ? rows.map(row => row.label).join(' · ') : '没有匹配记录';
});
