import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { importAndVerifyDemoPackage, type DemoPackage } from '../core/index.js';

/** 重开演示包并逐条复现：node --import tsx src/cli/reproduce.ts <pkg.json> */
function main(): void {
  const file = process.argv[2];
  if (!file) {
    console.error('用法: reproduce.ts <演示包 json 路径>');
    process.exit(2);
  }
  const pkg = JSON.parse(readFileSync(resolve(process.cwd(), file), 'utf8')) as DemoPackage;
  const result = importAndVerifyDemoPackage(pkg);
  if (result.ok) {
    console.log('复现成功：包结构、校验和与全部录制冷路径画面一致。');
    process.exit(0);
  }
  console.error('复现失败：');
  for (const failure of result.failures) console.error(' -', failure);
  process.exit(1);
}

main();
