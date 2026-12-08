const selector = document.querySelector('#service');
const panel = document.querySelector('#panel');
const validServices = new Set([...selector.options].map(option => option.value));
const addons = Promise.all([import('./review.js'), import('./handover.js')]);
let summary;
let generation = 0;

const read = url => fetch(url).then(response => response.json());

async function openReview() {
  const [review] = await addons;
  panel.hidden = false;
  await review.showReview(selector.value, panel);
}

async function syncLocation() {
  const url = new URL(location.href);
  const service = url.searchParams.get('service');
  selector.value = validServices.has(service) ? service : 'gateway';
  const ticket = ++generation;
  if (url.searchParams.get('view') === 'review') void openReview();
  else panel.hidden = true;
  const data = await read('/api/release?service=' + selector.value);
  if (ticket !== generation) return;
  summary = data;
  document.querySelector('#release').textContent = data.name;
  document.querySelector('#version').textContent = data.version;
  document.querySelector('#download').disabled = false;
}

function go(service, view) {
  const url = new URL(location.href);
  url.searchParams.set('service', service);
  if (view) url.searchParams.set('view', view);
  else url.searchParams.delete('view');
  history.pushState(null, '', url);
  void syncLocation();
}

selector.addEventListener('change', () => go(selector.value, new URL(location.href).searchParams.get('view')));
document.querySelector('#review').addEventListener('click', () => go(selector.value, 'review'));
document.querySelector('#download').disabled = true;
document.querySelector('#download').addEventListener('click', async () => {
  const [, handover] = await addons;
  handover.downloadFile(summary);
});
addEventListener('popstate', syncLocation);
void syncLocation();
read('/api/notice').then(({ message }) => { document.querySelector('#notice').textContent = message; });
