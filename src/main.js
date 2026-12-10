const grid = document.querySelector('#grid');
const description = id => `柜位 ${id}。需要保留现有封记。\n`
  + ((id % 2 === 0) ? '取出复核单后，逐条查看位置和有效期再确认。\n'.repeat(22) : '核对签封后换上本周标签。');
let active;
for (let id = 1; id <= 12; id++) {
  const cabinet = document.createElement('section');
  cabinet.className = 'cabinet';
  cabinet.innerHTML = `<header><span>样品柜 ${id}</span><button data-id="${id}">换签</button></header>`;
  const trigger = cabinet.querySelector('button');
  trigger.onclick = () => {
    active?.remove();
    const card = document.createElement('div');
    card.className = 'card' + (trigger.getBoundingClientRect().bottom > innerHeight - 125 ? ' card-bottom' : '');
    card.setAttribute('role', 'dialog');
    card.innerHTML = '<p>说明读取中</p><button>确认换签</button>';
    cabinet.append(card);
    active = card;
    card.querySelector('button').onclick = () => {
      cabinet.querySelector('span').textContent = `样品柜 ${id} · 已换签`;
      card.remove();
    };
    setTimeout(() => { if (active) active.querySelector('p').textContent = description(id); }, id % 2 === 0 ? 680 : 260);
  };
  grid.append(cabinet);
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && active) {
    active.remove();
    grid.querySelector('button').focus();
  }
});
