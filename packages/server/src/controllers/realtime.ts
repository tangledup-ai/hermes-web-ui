import type { Context } from 'koa'
import { terminalDiagnostic } from '../modules/realtime/terminal-diagnostics'
import { queryProfileAgent } from '../modules/realtime/agent'
import { runSpeechRequest } from '../modules/speech/request-scope'
import { meetingScope } from '../modules/meetings/http-scope'
import { deleteRealtimeSettings, readRealtimeSettings, writeRealtimeSettings } from '../modules/realtime/settings'
import { SpeechError } from '../modules/speech/errors'
import { closeInvalidRealtimeSessions } from '../modules/studio/services/login-sessions'

const unavailable = { error: 'Realtime model settings are unavailable' }

export async function readRealtimeModelSettings(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    ctx.body = { setting: await readRealtimeSettings(scope.profile) }
  } catch {
    ctx.status = 503
    ctx.body = unavailable
  }
}

export async function updateRealtimeModelSettings(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    ctx.body = { setting: await writeRealtimeSettings(scope.profile, ctx.request.body) }
    closeInvalidRealtimeSessions()
  } catch (error) {
    ctx.status = error instanceof SpeechError ? error.status : 503
    ctx.body = error instanceof SpeechError ? { error: error.message } : unavailable
  }
}

export function deleteRealtimeModelSettings(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    deleteRealtimeSettings(scope.profile)
    closeInvalidRealtimeSessions()
    ctx.body = { success: true }
  } catch {
    ctx.status = 503
    ctx.body = unavailable
  }
}


export async function queryRealtimeAgent(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  const body = ctx.request.body as { question?: unknown; timeoutMs?: unknown }
  const question = typeof body?.question === 'string' ? body.question.trim() : ''
  if (!question || question.length > 4000) {
    ctx.status = 400
    ctx.body = { ok: false, error: 'Question must contain at most 4000 characters' }
    return
  }
  const timeout = body.timeoutMs ?? 65_000
  if (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 65_000) {
    ctx.status = 400
    ctx.body = { ok: false, error: 'Agent timeout must be between 1000 and 65000 milliseconds' }
    return
  }
  try {
    const text = await runSpeechRequest(ctx, scope.profile, signal => queryProfileAgent(scope.profile, question, signal), timeout)
    ctx.body = { ok: true, text }
  } catch (error) {
    ctx.status = error instanceof SpeechError ? error.status : 502
    ctx.body = { ok: false, error: error instanceof SpeechError ? error.message : 'Profile agent request failed' }
  }
}


export async function runRealtimeDiagnostic(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    ctx.body = await runSpeechRequest(ctx, scope.profile, signal => terminalDiagnostic(scope.profile, ctx.request.body, signal), 10_000)
  } catch (error) {
    ctx.status = error instanceof SpeechError ? error.status : 500
    ctx.body = { ok: false, error: error instanceof SpeechError ? error.message : 'Terminal diagnostic failed' }
  }
}
