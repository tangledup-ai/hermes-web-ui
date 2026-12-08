import * as esbuild from 'esbuild'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { readFileSync } from 'fs'
import { cp } from 'node:fs/promises'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf-8'))
const version = pkg.version

await esbuild.build({
  entryPoints: [resolve(rootDir, 'packages/server/src/index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node23',
  format: 'cjs',
  outfile: resolve(rootDir, 'dist/server/index.js'),
  external: ['@zxcvbn-ts/language-common', 'node-pty', 'node:sqlite', 'socket.io'],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  sourcemap: true,
  minify: true,
  treeShaking: true,
  logLevel: 'info',
})

await cp(resolve(rootDir, 'packages/server/src/modules/speech/prompts'), resolve(rootDir, 'dist/server/speech-prompts'), { recursive: true })

await esbuild.build({
  entryPoints: [resolve(rootDir, 'packages/server/src/speech-recognizer.ts')],
  bundle: true,
  platform: 'node',
  target: 'node23',
  format: 'cjs',
  outfile: resolve(rootDir, 'dist/server/speech-recognizer.cjs'),
  external: ['sherpa-onnx-node'],
  logLevel: 'info',
})
