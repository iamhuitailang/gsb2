const room = document.querySelector('#room');
const draft = document.querySelector('#draft');
const revision = document.querySelector('#revision');
async function read() {
  const selected = room.value;
  try {
    const response = await fetch(`/revision?room=${selected}`);
    if (!response.ok) throw new Error('暂时读不到修订');
    revision.textContent = `${selected} / R${(await response.json()).revision}`;
  } catch (error) {
    revision.textContent = error.message;
  }
}
addEventListener('unload', () => { draft.value = ''; });
addEventListener('pageshow', event => { document.body.dataset.restored = String(event.persisted); });
room.onchange = read;
read();
