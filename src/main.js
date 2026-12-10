const zone = document.querySelector('#zone');
const roster = document.querySelector('#roster');
const selection = document.querySelector('#selected');
const check = [
  ['S-1', '2026-03-08T06:30:00Z'], ['S-2', '2026-03-08T07:30:00Z'],
  ['F-1', '2026-11-01T05:30:00Z'], ['F-2', '2026-11-01T06:30:00Z'],
];
const slots = Array.from({ length: 2396 }, (_, index) => [
  `V-${index + 1}`, new Date(Date.UTC(2026, 11, 9, 21, index * 10)).toISOString(),
]);
const all = [...check, ...slots];
let selectedIndex = -1;
const hours = { UTC: 0, 'America/New_York': -5, 'Asia/Shanghai': 8 };
function render() {
  const shown = all.map(([id, timestamp]) => {
    const value = new Date(Date.parse(timestamp) + hours[zone.value] * 3600000);
    const text = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
    }).format(value);
    return { id, text };
  });
  shown.sort((a, b) => a.text.localeCompare(b.text));
  roster.innerHTML = shown.map(({ id, text }, index) =>
    `<div><button data-id="${id}" data-index="${index}">${id}</button> <time>${text}</time></div>`).join('');
  selection.textContent = shown[selectedIndex]?.id ?? '未选中';
}
roster.addEventListener('click', event => {
  if (!event.target.matches('[data-id]')) return;
  selectedIndex = Number(event.target.dataset.index);
  selection.textContent = event.target.dataset.id;
});
zone.onchange = render;
render();
