import type { Context } from 'koa'
import { meetingScope } from '../modules/meetings/http-scope'
import type { FileOptions } from '../modules/meetings/file-provider'
import { validMeetingId } from '../modules/meetings/meeting-id'
import { audioLimit, identifyAudio } from '../modules/speech/audio'
import { SpeechError } from '../modules/speech/errors'
import { readRecordingBytes } from '../modules/speech/recording-request'
import { runSpeechRequest } from '../modules/speech/request-scope'
import { loginIdentity } from '../modules/studio/middleware/account-auth'

function fileOptions(query: Context['query']): FileOptions {
  const { engine, diarize, speakerCount, language, sessionId } = query
  if (engine !== 'qwen' && engine !== 'minimax') throw new SpeechError(400, 'Unsupported file transcription engine')
  if (diarize !== undefined && diarize !== 'true' && diarize !== 'false') throw new SpeechError(400, 'Invalid diarize setting')
  if (speakerCount !== undefined && (typeof speakerCount !== 'string' || !/^(?:\d|[1-9]\d|100)$/.test(speakerCount))) {
    throw new SpeechError(400, 'Invalid speaker count')
  }
  if (language !== undefined && (typeof language !== 'string' || !/^[A-Za-z]{2,3}(?:-[A-Za-z\d]{2,8}){0,3}$/.test(language))) {
    throw new SpeechError(400, 'Invalid transcription language')
  }
  if (sessionId !== undefined && !validMeetingId(sessionId)) throw new SpeechError(400, 'Invalid meeting ID')
  return { engine, diarize: diarize === 'true', language, speakerCount: Number(speakerCount) > 1 ? Number(speakerCount) : undefined }
}

export async function startFileTranscription(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  try {
    const options = fileOptions(ctx.query)
    const provider = await ctx.state.meetingFileJobs.provider(scope.profile, options)
    if (!provider) throw new SpeechError(503, 'File transcription is not configured for this Profile')
    const recording = await runSpeechRequest(ctx, scope.profile, async signal =>
      identifyAudio(await readRecordingBytes(ctx.req, audioLimit, signal), ctx.get('Content-Type')))
    ctx.body = ctx.state.meetingFileJobs.start(scope, loginIdentity(ctx)!, options, recording, provider)
  } catch (error) {
    if (!ctx.req.complete) ctx.set('Connection', 'close')
    ctx.status = error instanceof SpeechError ? error.status : 503
    ctx.body = { error: error instanceof SpeechError ? error.message : 'File transcription is unavailable' }
  }
}

export function fileTranscriptionStatus(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  const status = ctx.state.meetingFileJobs.get(scope, ctx.params.jobId)
  if (status) ctx.body = status
  else {
    ctx.status = 404
    ctx.body = { error: 'File transcription job not found' }
  }
}
