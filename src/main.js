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

// 样图只在照片区真正进入视口时才加载，避免首屏之外的照片抢带宽。
const mediaSection = document.querySelector('.media');
const lazyImages = [...document.querySelectorAll('.media img[data-src]')];
function loadSampleImages() {
  for (const image of lazyImages) {
    if (!image.dataset.src) continue;
    image.src = image.dataset.src;
    delete image.dataset.src;
  }
}
if (mediaSection && 'IntersectionObserver' in window) {
  // 整个照片区进入视口时一次性补齐，保证一次滚到底也能看全 8 张。
  const mediaObserver = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    mediaObserver.disconnect();
    loadSampleImages();
  });
  mediaObserver.observe(mediaSection);
} else {
  loadSampleImages();
}

void present();

// 状态检查只在页面前台发起；同一时刻最多一个请求在等响应，转后台后不再新增。
let healthRequest = null;
let healthPending = false;
const healthLabel = document.querySelector('#health');
function check() {
  if (document.visibilityState === 'hidden' || healthRequest) return;
  healthPending = false;
  const area = areaControl.value;
  healthRequest = read('/api/heart?area=' + area)
    .then(state => {
      if (document.visibilityState !== 'hidden' && state.area === areaControl.value) {
        healthLabel.textContent = state.label;
      }
    })
    .catch(() => {})
    .finally(() => {
      healthRequest = null;
      // 回到前台时若恰有请求在途，等它结束再立刻补一次最新检查。
      if (healthPending && document.visibilityState !== 'hidden') {
        healthPending = false;
        check();
      }
    });
}
function resumeHealth() {
  if (document.visibilityState === 'hidden') {
    healthPending = false;
    return;
  }
  if (healthRequest) healthPending = true;
  else check();
}
document.addEventListener('visibilitychange', resumeHealth);
setInterval(check, 220);
check();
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
