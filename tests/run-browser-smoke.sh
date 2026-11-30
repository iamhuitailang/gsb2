#!/usr/bin/env bash
# 无头 Chrome 冒烟：把测试脚本注入 index.html 的临时副本，抓取 #smoke-result 结果。
# 用法：bash tests/run-browser-smoke.sh [tests/browser-smoke.js]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE="${1:-$ROOT/tests/browser-smoke.js}"
TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

cp "$ROOT/index.html" "$ROOT/geometry.js" "$TMPDIR/"
node -e "
const fs = require('fs');
const dir = process.argv[1];
let html = fs.readFileSync(dir + '/index.html', 'utf8');
const smoke = fs.readFileSync(process.argv[2], 'utf8');
html = html.replace(
  'seedDemoMeasurement();\nrenderAll();',
  'seedDemoMeasurement();\nrenderAll();\nwindow.state = state;'
);
html = html.replace('</body>', '<script>' + smoke + '</script></body>');
fs.writeFileSync(dir + '/index.html', html);
" "$TMPDIR" "$SMOKE"

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless --disable-gpu --no-sandbox \
  --virtual-time-budget=6000 --dump-dom "file://$TMPDIR/index.html" 2>/dev/null \
| node -e "
let s = '';
process.stdin.on('data', (d) => (s += d));
process.stdin.on('end', () => {
  const m = s.match(/<div id=.smoke-result.[^>]*>([\s\S]*?)<\/div>/);
  if (!m) { console.error('未抓到测试结果节点'); process.exit(1); }
  const arr = JSON.parse(m[1].replace(/^JSON:/, ''));
  let fails = 0;
  for (const r of arr) {
    console.log((r.pass ? 'PASS' : 'FAIL') + ' | ' + r.name);
    if (!r.pass) fails++;
  }
  console.log(fails ? '\n' + fails + ' FAILED' : '\nALL ' + arr.length + ' PASS');
  process.exit(fails ? 1 : 0);
});
"
