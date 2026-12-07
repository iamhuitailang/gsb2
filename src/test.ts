/**
 * Node 自测：编译进 app.js，但只在无 DOM 的环境（node app.js）下运行。
 * 浏览器里这段不会执行。
 */
namespace SelfTest {
  export function run(): boolean {
    let allPass = true;
    for (const entry of Examples.EXPECTED) {
      const r = Verify.runOhms(entry);
      const ok = r.pass && r.reversePass;
      if (!ok) allPass = false;
      console.log(
        (ok ? 'PASS' : 'FAIL') +
        ` [${entry.example}] ${entry.p1}-${entry.p2}` +
        (entry.unplug ? ` (unplug ${entry.unplug.join(',')})` : '') +
        ` expect=${Verify.fmtExpect(entry.expect)} actual=${Verify.fmtActual(r.actual)}` +
        (r.reversePass ? '' : ' [反向不一致!]'));
    }
    for (const entry of Examples.EXPECTED_BRANCHES) {
      const r = Verify.runBranch(entry);
      if (!r.pass) allPass = false;
      console.log(
        (r.pass ? 'PASS' : 'FAIL') +
        ` [${entry.example}] ${entry.p1}-${entry.p2} ${entry.branch}` +
        ` expect=${entry.expectMA.toFixed(2)}mA actual=` +
        (r.actualMA === null ? '—' : r.actualMA.toFixed(2) + 'mA'));
    }
    console.log(allPass ? 'ALL PASS' : 'SOME FAILED');
    return allPass;
  }
}

if (typeof document === 'undefined') {
  const ok = SelfTest.run();
  if (!ok) throw new Error('self test failed');
}
