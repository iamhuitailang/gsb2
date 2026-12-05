// 浏览器内冒烟自检：由 headless Chrome 加载，结果写到 document.title 和 #smoke
const results = [];
function check(name, cond) {
  results.push({ name, ok: Boolean(cond) });
}

window.addEventListener('load', () => {
  setTimeout(() => {
    try {
      check('初始渲染 3 根杆', document.querySelectorAll('.pole').length === 3);
      check('初始 12 个环', document.querySelectorAll('.ring').length === 12);
      check('两根绳状态卡', document.querySelectorAll('.rope').length === 2);

      document.querySelector('#btn-sample-pass').click();
      const stepCount1 = document.querySelectorAll('.step').length;
      check('借道样例生成 5 步', stepCount1 === 5);
      const lockChips = [...document.querySelectorAll('.chip.lock')].map((e) => e.textContent);
      check('出现一个锁位占用', lockChips.some((t) => t.includes('R1.A')));
      const passChips = [...document.querySelectorAll('.chip.pass')].map((e) => e.textContent).join(' ');
      check('R2 借道记录可见', passChips.includes('R2.A'));

      document.querySelector('#btn-sample-lock').click();
      let failed = document.querySelector('.step.failed .bad');
      check('锁位冲突样例报 LOCK_SLOT_TAKEN', failed?.textContent.includes('LOCK_SLOT_TAKEN'));
      check('失败停在第 6 步', document.querySelector('.step.failed .seq')?.textContent === '#6');

      document.querySelector('#btn-sample-seg').click();
      failed = document.querySelector('.step.failed .bad');
      check('段冲突样例报 SEGMENT_BUSY', failed?.textContent.includes('SEGMENT_BUSY'));
      check('段冲突停在第 5 步', document.querySelector('.step.failed .seq')?.textContent === '#5');

      document.querySelector('#btn-sample-macro').click();
      check('打包复用样例全部通过', document.querySelectorAll('.step.failed').length === 0);
      check('打包复用生成 3 步', document.querySelectorAll('.step').length === 3);

      // 清空后手工录入一个完整序列并测试改端
      document.querySelector('#btn-reset').click();
      const typeSel = document.querySelector('#f-type');
      const add = () => document.querySelector('#btn-add').click();
      typeSel.value = 'pickup'; add();
      typeSel.value = 'pass'; add();
      typeSel.value = 'tie'; add();
      check('手工录入 3 步', document.querySelectorAll('.step').length === 3);

      // prompt 打桩：改第 2 步
      const origPrompt = window.prompt;
      window.prompt = () => '2';
      document.querySelector('#btn-amend').click();
      window.prompt = origPrompt;
      check('改端视图出现标记', document.querySelector('.flag')?.textContent.includes('改端引用'));
      document.querySelector('#btn-exit-amend').click();
      check('退出改端视图后标记消失', document.querySelector('.flag') === null);

      const allOk = results.every((r) => r.ok);
      const el = document.createElement('div');
      el.id = 'smoke';
      el.dataset.pass = String(allOk);
      el.textContent = JSON.stringify(results);
      document.body.appendChild(el);
      document.title = allOk ? 'SMOKE_PASS' : 'SMOKE_FAIL';
    } catch (e) {
      const el = document.createElement('div');
      el.id = 'smoke';
      el.dataset.pass = 'false';
      el.textContent = 'EXCEPTION: ' + (e && e.stack ? e.stack : String(e));
      document.body.appendChild(el);
      document.title = 'SMOKE_FAIL';
    }
  }, 300);
});
