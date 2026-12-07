/**
 * 命令行导出：把内置图纸（或 --input 指定的 JSON）导成排练走位稿。
 * 用法：node dist/tools/export.js [--input data.json] [--outdir 输出目录]
 * 有导出错误时退出码为 2，方便排练流程里卡关。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PUPPET_DATA } from '../core/data.js';
import { buildExport } from '../core/export.js';
import type { BoardData } from '../core/types.js';

function parseArgs(argv: string[]): Map<string, string> {
  const args = new Map<string, string>();
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i]!;
    if (key.startsWith('--')) args.set(key, argv[i + 1] ?? '');
  }
  return args;
}

const args = parseArgs(process.argv);
const outdir = resolve(args.get('--outdir') ?? 'exports');
mkdirSync(outdir, { recursive: true });

let data: BoardData = PUPPET_DATA;
const input = args.get('--input');
if (input) {
  const raw = JSON.parse(readFileSync(resolve(input), 'utf8')) as BoardData;
  if (!Array.isArray(raw.strings)) throw new Error('输入 JSON 不是合法的 BoardData');
  data = raw;
}

const result = buildExport(data);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const mdPath = resolve(outdir, `走位稿-${stamp}.md`);
const jsonPath = resolve(outdir, `走位数据-${stamp}.json`);
writeFileSync(mdPath, result.markdown, 'utf8');
writeFileSync(jsonPath, result.json, 'utf8');

console.log(`已写出：\n- ${mdPath}\n- ${jsonPath}`);
if (result.hasErrors) {
  console.error('导出检查存在错误项，详见稿件「导出检查」一节。');
  process.exit(2);
}
