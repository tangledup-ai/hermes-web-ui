import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import type { Context } from 'koa'
import { meetingScope } from '../modules/meetings/http-scope'
import { realtimeConfiguration } from '../modules/realtime/settings'
import { analysisByteLimit, parseAnalysis, practiceDeltas } from '../modules/speech-practice/analysis'
import { saveReport } from '../modules/speech-practice/reports'
import { SpeechError } from '../modules/speech/errors'
import { readRecordingBytes } from '../modules/speech/recording-request'
import { runSpeechRequest } from '../modules/speech/request-scope'

async function inputJson(ctx: Context, limit: number, signal: AbortSignal) {
  if (ctx.request.type !== 'application/json') throw new SpeechError(415, 'Expected application/json')
  const bytes = await readRecordingBytes(ctx.req, limit, signal)
  try { return JSON.parse(bytes.toString('utf8')) as unknown } catch { throw new SpeechError(400, 'Invalid JSON body') }
}

function failure(ctx: Context, error: unknown) {
  if (!ctx.req.complete) ctx.set('Connection', 'close')
  ctx.status = error instanceof SpeechError ? error.status : 500
  ctx.body = { ok: false, error: error instanceof SpeechError ? error.message : 'Practice report service is unavailable' }
}

export async function savePracticeReport(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    const input = await runSpeechRequest(ctx, scope.profile, signal => inputJson(ctx, 2300 * 1024, signal))
    ctx.body = saveReport(scope, input)
  } catch (error) {
    failure(ctx, error)
  }
}

export async function analyzePractice(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    const input = await runSpeechRequest(ctx, scope.profile, async signal =>
      parseAnalysis(await inputJson(ctx, analysisByteLimit, signal), ctx.query.stream))
    const connection = await realtimeConfiguration(scope.profile).catch(() => undefined)
    if (!connection?.apiKey) throw new SpeechError(503, 'Profile practice analysis provider is not configured')

    if (!input.stream) {
      const markdown = await runSpeechRequest(ctx, scope.profile, async signal => {
        const parts: string[] = []
        for await (const text of practiceDeltas(connection, input, signal)) parts.push(text)
        return parts.join('')
      }, 70_000)
      ctx.body = { ok: true, markdown }
      return
    }

    const output = new PassThrough()
    ctx.type = 'text/event-stream'
    ctx.set('X-Accel-Buffering', 'no')
    ctx.body = output
    const frame = (event: object) => `data: ${JSON.stringify(event)}\n\n`
    const send = async (event: object, signal: AbortSignal) => {
      signal.throwIfAborted()
      if (!output.write(frame(event))) await once(output, 'drain', { signal })
    }
    void runSpeechRequest(ctx, scope.profile, async signal => {
      await send({ type: 'meta', model: input.model, audioSegments: input.audioSegments, frames: input.frames }, signal)
      for await (const text of practiceDeltas(connection, input, signal)) await send({ type: 'delta', text }, signal)
    }, 70_000).then(() => output.end(frame({ type: 'done' })), error => {
      if (!output.destroyed) output.end(frame({ type: 'error', message: error instanceof SpeechError ? error.message : 'Practice analysis failed' }))
    })
  } catch (error) {
    failure(ctx, error)
  }
}
