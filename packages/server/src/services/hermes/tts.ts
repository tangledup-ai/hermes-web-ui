import { EdgeTTS } from 'node-edge-tts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import type { ClientRequest, IncomingMessage } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { readFile, unlink } from 'fs/promises'
import { randomUUID } from 'crypto'
import { logger } from '../logger'

const FIXED_VOICE = 'zh-CN-XiaoxiaoNeural'
const FIXED_RATE = '+4%'
const FIXED_PITCH = '+12Hz'
const DEFAULT_RETRY_DELAY = 30_000
const MAX_COOLDOWN_WAIT = 75_000

const edgeAttempt = new AsyncLocalStorage<{ rateLimited?: true }>()
let edgeRetryAt = 0

// The Edge client exposes the failed upgrade only as an Error. Observe the
// response in its own async context so we can honor the upstream Retry-After.
subscribe('http.client.response.finish', message => {
  const attempt = edgeAttempt.getStore()
  if (!attempt) return
  const { request, response } = message as { request: ClientRequest; response: IncomingMessage }
  if (response.statusCode !== 429 || request.getHeader('upgrade') !== 'websocket') return

  const header = response.headers['retry-after']?.trim()
  const wait = !header ? DEFAULT_RETRY_DELAY
    : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  const duration = Number.isNaN(wait) ? DEFAULT_RETRY_DELAY : Math.max(0, wait)
  edgeRetryAt = Math.max(edgeRetryAt, performance.now() + duration)
  attempt.rateLimited = true
})

class EdgeRateLimitError extends Error {
  readonly status = 429
  constructor() { super('Edge TTS is rate limited') }
}

async function waitForEdge(deadline: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  while (edgeRetryAt > performance.now()) {
    if (edgeRetryAt > deadline) throw new EdgeRateLimitError()
    await delay(edgeRetryAt - performance.now(), undefined, { signal })
  }
  signal?.throwIfAborted()
}

export interface TtsOptions {
  text: string
  lang?: string
  signal?: AbortSignal
}

export async function edgeTts(opts: TtsOptions): Promise<Buffer> {
  const id = randomUUID()
  const tmpFile = join(tmpdir(), `tts-${id}.mp3`)
  const deadline = performance.now() + MAX_COOLDOWN_WAIT

  try {
    for (let attempt = 0; ; attempt++) {
      await waitForEdge(deadline, opts.signal)
      const outcome: { rateLimited?: true } = {}
      try {
        await edgeAttempt.run(outcome, () => new EdgeTTS({
          voice: FIXED_VOICE,
          rate: FIXED_RATE,
          pitch: FIXED_PITCH,
          timeout: 15000,
        }).ttsPromise(opts.text, tmpFile))
        return await readFile(tmpFile, { signal: opts.signal })
      } catch (error) {
        if (!outcome.rateLimited) throw error
        logger.warn({ engine: 'edge', status: 429, attempt: attempt + 1 }, 'TTS provider rate limited synthesis')
        if (attempt === 1) throw new EdgeRateLimitError()
      }
    }
  } finally {
    unlink(tmpFile).catch(() => {})
  }
}

export async function textToSpeech(opts: TtsOptions): Promise<{ audio: Buffer; engine: string }> {
  const audio = await edgeTts(opts)
  logger.debug({ engine: 'edge', voice: FIXED_VOICE, rate: FIXED_RATE, pitch: FIXED_PITCH }, 'TTS generated via Edge')
  return { audio, engine: 'edge' }
}
