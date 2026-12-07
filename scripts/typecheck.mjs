// 类型检查:优先用本地 typescript;没装依赖时尝试从 npm 下载独立编译器到临时目录。
// 全程不修改 package.json / node_modules 项目依赖。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status ?? 1;
}

const localTsc = new URL('../node_modules/.bin/tsc', import.meta.url);
if (existsSync(localTsc)) {
  process.exit(run(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsc', '--noEmit'], new URL('..', import.meta.url).pathname));
}

console.log('未发现本地 typescript,正在下载独立编译器到临时目录(仅本次检查使用)...');
const dir = mkdtempSync(join(tmpdir(), 'tsc-check-'));
const npmrc = join(dir, '.npmrc');
const { writeFileSync } = await import('node:fs');
writeFileSync(npmrc, 'audit=false\nfund=false\nloglevel=error\n');
if (run('npm', ['install', '--prefix', dir, 'typescript@5.7.2', '--no-save', '--no-audit', '--no-fund'], dir) !== 0) {
  console.warn('\n[跳过] 无法获取 TypeScript 编译器(离线或 registry 不可用)。浏览器与 Node 原生 TS 运行不受影响。');
  console.warn('       联网后可执行: npm install && npx tsc --noEmit');
  process.exit(0);
}
const tscBin = join(dir, 'node_modules', 'typescript', 'bin', 'tsc');
const projectRoot = new URL('..', import.meta.url).pathname;
process.exit(run(process.execPath, [tscBin, '--noEmit', '-p', join(projectRoot, 'tsconfig.json')], projectRoot));
