// 零依赖构建:把 TS 源码中的类型注解剥除后复制到 dist/。
// 不做类型降级(目标是现代浏览器与 Node >=22.6,均原生支持 ES2022)。
// 剥除采用 Node 自带的类型擦除模块(Amaro),无需安装任何第三方包。
import { cp, mkdir, rm, writeFile, readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'src');
const distDir = join(root, 'dist');

async function walk(dir) {
  const out = [];
  for (const name of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

async function stripTypes(code) {
  // Node 24: module 'node:module' 内置 stripTypeScriptTypes
  const mod = await import('node:module');
  if (typeof mod.stripTypeScriptTypes === 'function') {
    return mod.stripTypeScriptTypes(code, { mode: 'transform' });
  }
  throw new Error('当前 Node 不支持 stripTypeScriptTypes,请使用 Node >= 22.6 或安装 typescript 后用 tsc 构建');
}

if (existsSync(distDir)) await rm(distDir, { recursive: true });
await mkdir(distDir, { recursive: true });

for (const file of await walk(srcDir)) {
  const rel = relative(srcDir, file);
  const dest = join(distDir, rel);
  await mkdir(dirname(dest), { recursive: true });
  if (file.endsWith('.ts')) {
    const code = await readFile(file, 'utf8');
    const js = (await stripTypes(code)).replaceAll('.ts"', '.js"').replaceAll(".ts'", ".js'");
    await writeFile(dest.replace(/\.ts$/, '.js'), js);
  } else {
    await cp(file, dest);
  }
}

// 复制入口 HTML 并把 main.ts 引用改成 main.js
const html = await readFile(join(root, 'index.html'), 'utf8');
await writeFile(join(distDir, 'index.html'), html.replace('/src/ui/main.ts', '/ui/main.js'));
console.log(`构建完成: ${relative(root, distDir)}/`);
void pathToFileURL;
