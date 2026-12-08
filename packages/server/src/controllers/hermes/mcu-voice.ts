import type { Context } from 'koa'
import { audioLimit, identifyAudio } from '../../modules/speech/audio'
import { SpeechError } from '../../modules/speech/errors'
import { getPromptAudio, promptUrl } from '../../modules/speech/mcu-prompts'
import { profileSpeechStatus } from '../../modules/speech/profile-status'
import { rawPcm, readRecordingBytes } from '../../modules/speech/recording-request'
import { runSpeechRequest, speechProfile } from '../../modules/speech/request-scope'
import { loginIdentity } from '../../modules/studio/middleware/account-auth'

export async function mcuVoiceTurn(ctx: Context) {
  ctx.set('Cache-Control', 'no-store')
  try {
    const identity = loginIdentity(ctx)
    if (!identity) throw new SpeechError(401, 'MCU voice requires a login session')
    const profile = speechProfile(ctx)
    const runtime = ctx.get('x-hermes-mcu-agent-runtime')
    if (runtime && runtime !== 'hermes') throw new SpeechError(400, 'MCU runtime is not configured')
    const status = await profileSpeechStatus(profile)
    if (!status.configured) {
      if (!ctx.req.complete) ctx.set('Connection', 'close')
      ctx.body = {
        ok: false, profile, reason: status.reason,
        audio: {
          text: '请在控制台中配置语音识别。', url: promptUrl('missing-stt'),
          mimeType: 'audio/x-pcm', format: 's16le', sampleRate: 24_000, channels: 1,
        },
      }
      return
    }
    ctx.body = await runSpeechRequest(ctx, profile, async signal => {
      const contentType = ctx.get('content-type').split(';')[0].trim().toLowerCase()
      const bytes = await readRecordingBytes(ctx.req, audioLimit, signal)
      const recording = contentType === 'audio/pcm' || contentType === 'audio/x-pcm' ? rawPcm(bytes) : identifyAudio(bytes, contentType)
      const interactionId = ctx.state.mcuTurns.acceptHttp(
        identity.sessionId, profile, ctx.get('x-hermes-mcu-device-id'), recording,
        ctx.get('x-hermes-mcu-interaction-id'), ctx.get('x-hermes-mcu-speech-enabled') !== 'false',
      )
      return { ok: true, profile, accepted: true, interactionId }
    })
  } catch (err) {
    if (!(err instanceof SpeechError)) throw err
    if (!ctx.req.complete) ctx.set('Connection', 'close')
    ctx.status = err.status
    ctx.body = { error: err.message }
  }
}

export async function getMcuAudio(ctx: Context) {
  const audio = ctx.state.mcuTurns.getAudio(ctx.params.file)
  if (!audio) return getPromptAudio(ctx)
  ctx.set('Cache-Control', 'no-store')
  ctx.type = 'audio/wav'
  ctx.body = audio
}
