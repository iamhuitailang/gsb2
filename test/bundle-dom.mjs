// 用 esbuild 把 DOM 冒烟测试打包（CSS 导入替换为空模块），再交给 node 跑。
import { build } from 'esbuild'

await build({
  entryPoints: ['test/dom-smoke.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: 'tmp/dom-smoke.mjs',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  // jsdom 内部按自身目录 require 一个 worker 文件，必须保持外部解析
  external: ['jsdom'],
  plugins: [
    {
      name: 'stub-css',
      setup(b) {
        b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }))
      },
    },
  ],
})
