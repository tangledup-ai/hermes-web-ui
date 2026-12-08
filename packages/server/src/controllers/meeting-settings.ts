import type { Context } from 'koa'
import { meetingScope } from '../modules/meetings/http-scope'
import { publicMeetingSettings, saveMeetingSettings } from '../modules/meetings/provider-settings'
import { SpeechError } from '../modules/speech/errors'
import { closeInvalidRealtimeSessions } from '../modules/studio/services/login-sessions'

export async function readMeetingTranscriptionSettings(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    ctx.body = { setting: await publicMeetingSettings(scope.profile) }
  } catch {
    ctx.status = 503
    ctx.body = { error: 'Meeting transcription settings are unavailable' }
  }
}

export async function writeMeetingTranscriptionSettings(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    const setting = await saveMeetingSettings(scope.profile, ctx.request.body)
    closeInvalidRealtimeSessions()
    ctx.body = { setting }
  } catch (error) {
    ctx.status = error instanceof SpeechError ? error.status : 503
    ctx.body = { error: error instanceof SpeechError ? error.message : 'Meeting transcription settings are unavailable' }
  }
}
