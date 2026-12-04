import { build } from 'esbuild'

await build({
  entryPoints: ['test/export-check.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: 'tmp/export-check.mjs',
  plugins: [
    { name: 'stub-css', setup(b) { b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' })) } },
  ],
})
