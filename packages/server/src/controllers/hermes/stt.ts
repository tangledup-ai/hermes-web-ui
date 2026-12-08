import type { Context } from 'koa'
import { identifyAudio, localPcm } from '../../modules/speech/audio'
import { ProviderHttpError, SpeechError } from '../../modules/speech/errors'
import { getLocalModelStatus, startLocalModelDownload } from '../../modules/speech/local-model'
import { cancelLocalSession, feedLocalSession, finishLocalSession, maxChunkBytes, openLocalSession } from '../../modules/speech/local-sessions'
import { promptUrl } from '../../modules/speech/mcu-prompts'
import { profileSpeechStatus } from '../../modules/speech/profile-status'
import { parseRecording, rawPcm, readRecordingBytes } from '../../modules/speech/recording-request'
import { runSpeechRequest, speechProfile } from '../../modules/speech/request-scope'
import { deletePreset, deleteSecret, deleteSettings, readProvider, saveSettings, selectProvider, speechSettings } from '../../modules/speech/settings'
import { transcribeRecording } from '../../modules/speech/transcribe'

export { getMcuAudio, mcuVoiceTurn } from './mcu-voice'

function speechRoute(work: (ctx: Context) => Promise<unknown> | unknown) {
  return async (ctx: Context) => {
    ctx.set('Cache-Control', 'no-store')
    try {
      const response = await work(ctx)
      if (response !== undefined) ctx.body = response
    } catch (err) {
      if (!(err instanceof SpeechError)) throw err
      if (!ctx.req.complete) ctx.set('Connection', 'close')
      ctx.status = err.status
      ctx.body = { error: err.message }
    }
  }
}

function field(fields: Map<string, string>, name: string, maxLength = 256) {
  const value = fields.get(name)?.trim()
  if (value && (value.length > maxLength || value.includes('\0'))) throw new SpeechError(400, `Invalid ${name}`)
  return value || undefined
}

export const transcribe = speechRoute(ctx => {
  const profile = speechProfile(ctx)
  return runSpeechRequest(ctx, profile, async signal => {
    const { recording, fields } = await parseRecording(ctx.req, signal)
    const provider = readProvider(fields.get('provider'))
    return transcribeRecording(profile, provider, {
      recording, language: field(fields, 'language'), prompt: field(fields, 'prompt', 4096),
    }, signal)
  })
})

export const proxyTranscription = speechRoute(ctx => {
  const profile = speechProfile(ctx, ctx.params.profile)
  return runSpeechRequest(ctx, profile, async signal => {
    const { recording, fields } = await parseRecording(ctx.req, signal, 'file')
    const format = field(fields, 'response_format') ?? 'json'
    if (format !== 'json' && format !== 'text') throw new SpeechError(400, 'Unsupported transcription response format')
    const status = await profileSpeechStatus(profile)
    const provider = status.activeProvider
    if (!status.configured || !provider || provider === 'browser') {
      throw new SpeechError(409, 'Profile STT is not configured')
    }
    const { text } = await transcribeRecording(profile, provider, {
      recording, language: field(fields, 'language'), prompt: field(fields, 'prompt', 4096),
    }, signal).catch(err => {
      if (err instanceof ProviderHttpError) {
        throw new SpeechError(502, `STT provider failed (HTTP ${err.upstreamStatus})`)
      }
      throw err
    })
    if (format === 'text') {
      ctx.type = 'text/plain'
      return Buffer.from(text, 'utf8')
    }
    return { text }
  })
})

export const getSettings = speechRoute(ctx => speechSettings(speechProfile(ctx)))
export const updateSettings = speechRoute(ctx => saveSettings(speechProfile(ctx), readProvider(ctx.params.provider), ctx.request.body))
export const updateActive = speechRoute(ctx => selectProvider(speechProfile(ctx), ctx.request.body?.provider))
export const removeSettings = speechRoute(ctx => deleteSettings(speechProfile(ctx), readProvider(ctx.params.provider)))
export const removeSecret = speechRoute(ctx => deleteSecret(speechProfile(ctx), readProvider(ctx.params.provider), ctx.params.secretName))
export const removePreset = speechRoute(ctx => deletePreset(speechProfile(ctx), readProvider(ctx.params.provider), ctx.query.url))

export const getProfileStatus = speechRoute(ctx => profileSpeechStatus(speechProfile(ctx)))
export const getMissingAudio = speechRoute(async ctx => {
  const status = await profileSpeechStatus(speechProfile(ctx))
  if (status.configured) {
    ctx.status = 204
    return
  }
  const url = promptUrl('missing-stt')
  ctx.status = 302
  ctx.set('Location', url)
  ctx.set('X-Hermes-STT-Configured', 'false')
  ctx.set('X-Hermes-STT-Reason', status.reason ?? 'stt_not_configured')
  return { url }
})

export const getLocalModel = speechRoute(() => getLocalModelStatus())
export const downloadLocalModel = speechRoute(ctx => startLocalModelDownload(ctx.request.body?.source))

export const createLocalStream = speechRoute(ctx => {
  const profile = speechProfile(ctx)
  return runSpeechRequest(ctx, profile, signal => openLocalSession(ctx, profile, signal))
})

export const writeLocalChunk = speechRoute(ctx => {
  const profile = speechProfile(ctx)
  return runSpeechRequest(ctx, profile, async signal => {
    const contentType = ctx.get('content-type').split(';')[0].trim().toLowerCase()
    if (!['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave', 'audio/pcm', 'audio/x-raw', 'application/octet-stream'].includes(contentType)) {
      throw new SpeechError(415, 'Audio chunks must contain PCM WAV or raw PCM')
    }
    const bytes = await readRecordingBytes(ctx.req, maxChunkBytes + 4096, signal)
    const recording = contentType === 'audio/pcm' || contentType === 'audio/x-raw'
      ? rawPcm(bytes) : identifyAudio(bytes, contentType)
    return feedLocalSession(ctx, profile, ctx.params.sessionId, localPcm(recording), ctx.get('x-audio-sequence'), signal)
  })
})

export const finalizeLocalStream = speechRoute(ctx => {
  const profile = speechProfile(ctx)
  return runSpeechRequest(ctx, profile, signal => finishLocalSession(ctx, profile, ctx.params.sessionId, signal))
})

export const discardLocalStream = speechRoute(ctx => cancelLocalSession(ctx, speechProfile(ctx), ctx.params.sessionId))
