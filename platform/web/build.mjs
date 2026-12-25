import { build } from 'esbuild'
import { copyFile, mkdir } from 'node:fs/promises'

const root = new URL('./', import.meta.url)
const out = new URL('../../dist/client/', root)
await mkdir(out, { recursive: true })
await build({
  entryPoints: ['platform/web/app.tsx'],
  outfile: 'dist/client/app.js',
  target: 'es2022',
  jsx: 'automatic',
  bundle: true,
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'linked',
})
for (const asset of ['index.html','mark.svg']) await copyFile(new URL(asset, root), new URL(asset, out))
await mkdir(new URL('../workers/mobile/', out), { recursive: true })
await copyFile(new URL('../../workers/mobile/parse.py', root), new URL('../workers/mobile/parse.py', out))
