const STEP_COUNT = 90000;
const SWITCH_COUNT = 128;
const revisions = [0, 1].map(revision => Array.from({length: STEP_COUNT}, (_, i) => {
  const source = (i * 17 + (i >> 5) * 9) % SWITCH_COUNT;
  const target = (i * 37 + (i >> 4) * 11 + revision * (i % 23 === 0 ? 5 : 0)) % SWITCH_COUNT;
  const required = i % 11 === 0 ? [source, (source + 13) % SWITCH_COUNT, (source + 67) % SWITCH_COUNT] : [source];
  return {required, target, threshold: i % 3, pulse: i % 5 === 0};
}));

export function seek(frame, revision, override) {
  const board = new Uint8Array(SWITCH_COUNT);
  let stalled = 0;
  for (let i = 0; i < SWITCH_COUNT; i++) board[i] = Number((i + revision) % 9 === 0);
  if (override) board[67] ^= 1;
  for (let i = 0; i < frame; i++) {
    const {required, target, threshold, pulse} = revisions[revision][i];
    if (required.reduce((count, port) => count + board[port], 0) < threshold) stalled++;
    else if (pulse) board[target] ^= 1;
    else board[target] = Number(!board[target] || i % 7 === 0);
  }
  return {frame, revision, stalled, board: Array.from(board).join('')};
}

const form = document.querySelector('form');
const frame = document.querySelector('#frame');
const revision = document.querySelector('#revision');
const override = document.querySelector('#override');
const output = document.querySelector('#step');
const boardOutput = document.querySelector('#board');
function render() {
  const model = seek(frame.valueAsNumber, Number(revision.value), override.checked);
  output.textContent = `${model.frame} · ${model.revision} · 阻断 ${model.stalled}`;
  boardOutput.textContent = model.board;
}
form.addEventListener('submit', event => {
  event.preventDefault();
  render();
});
render();
