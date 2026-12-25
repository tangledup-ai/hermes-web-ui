import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from 'koa'

const names = ['missing-stt', 'stt-failed', 'tts-failed', 'no-device', 'token-invalid'] as const
const filenames = new Set(names.map(name => `${name}-24k.s16le.pcm`))
const fromBundle = join(__dirname, 'speech-prompts')
const root = existsSync(fromBundle) ? fromBundle : join(__dirname, 'prompts')

export function promptUrl(name: typeof names[number]): string {
  return `/api/studio/mcu/audio/${name}-24k.s16le.pcm`
}

export function readPromptAudio(filename: string): Buffer | undefined {
  if (!filenames.has(filename)) return undefined
  const path = join(root, filename)
  const asset = statSync(path, { throwIfNoEntry: false })
  return asset?.isFile() ? readFileSync(path) : undefined
}

export async function getPromptAudio(ctx: Context) {
  const filename = ctx.params.file
  if (!filenames.has(filename)) {
    ctx.status = 404
    ctx.body = { error: 'Audio not found' }
    return
  }
  const path = join(root, filename)
  const asset = statSync(path, { throwIfNoEntry: false })
  if (!asset?.isFile()) {
    ctx.status = 404
    ctx.body = { error: 'Audio not found' }
    return
  }
  ctx.type = 'audio/x-pcm'
  ctx.length = asset.size
  ctx.set('Cache-Control', 'public, max-age=31536000, immutable')
  ctx.body = createReadStream(path)
}
