const track = document.querySelector('#track');
const board = document.querySelector('#board');
const status = document.querySelector('#status');
const rows = [];
let cell = 38;
let active;
for (let row = 0; row < 12; row++) {
  const lane = document.createElement('div');
  lane.className = 'lane';
  rows.push(lane);
  for (let column = 0; column < 40; column++) {
    const card = document.createElement('button');
    card.className = 'slot';
    card.dataset.row = String(row);
    card.dataset.minute = String(column * 5);
    card.textContent = `T${row + 1}-${column + 1}`;
    card.style.left = `${column * cell}px`;
    lane.append(card);
  }
  board.append(lane);
}
document.querySelector('#zoom').onclick = () => {
  cell = cell === 38 ? 64 : 38;
  board.style.minWidth = `${cell * 40 + 44}px`;
  for (const card of board.querySelectorAll('.slot')) card.style.left = `${Number(card.dataset.minute) * cell / 5}px`;
};
board.addEventListener('pointerdown', event => {
  if (!event.target.matches('.slot')) return;
  const card = event.target;
  active = { card, start: event.clientX, original: card.offsetLeft };
  card.classList.add('moving');
  card.setPointerCapture(event.pointerId);
});
board.addEventListener('pointermove', event => {
  if (!active) return;
  if (event.clientX > track.getBoundingClientRect().right - 45) track.scrollLeft += 40;
  active.card.style.left = `${active.original + event.clientX - active.start}px`;
  for (const card of board.querySelectorAll('.slot')) {
    const label = document.createRange();
    label.selectNodeContents(card);
    const naturalWidth = label.getBoundingClientRect().width;
    const leading = Math.max(0, (card.clientWidth - naturalWidth) / 2);
    card.style.paddingLeft = `${leading + (event.clientX % 2)}px`;
    card.getBoundingClientRect();
  }
});
board.addEventListener('pointerup', event => {
  if (!active) return;
  const lane = Math.floor((event.clientY - board.getBoundingClientRect().top) / 40);
  rows[Math.min(rows.length - 1, Math.max(0, lane))].append(active.card);
  const minute = Math.round(active.card.offsetLeft / cell) * 5;
  active.card.dataset.minute = String(minute);
  active.card.style.left = `${minute * cell / 5}px`;
  active.card.classList.remove('moving');
  status.textContent = `${active.card.textContent} / ${minute} 分`;
  active = undefined;
});
