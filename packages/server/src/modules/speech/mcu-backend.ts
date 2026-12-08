import { getGatewayManagerInstance } from '../../services/gateway-bootstrap'
import { extractResponseText } from '../../services/hermes/context-engine/gateway-client'
import { textToSpeech } from '../../services/hermes/tts'
import { identifyAudio } from './audio'
import { SpeechError } from './errors'
import type { McuBackend } from './mcu-turns'
import { profileSpeechStatus } from './profile-status'
import { normalizeAudio } from './providers/ffmpeg'
import { transcribeRecording } from './transcribe'

export const mcuBackend: McuBackend = {
  async recognize(profile, recording, signal) {
    const status = await profileSpeechStatus(profile)
    const provider = status.activeProvider
    if (!status.configured || !provider || provider === 'browser') throw new SpeechError(409, 'Profile STT is not configured')
    const { text } = await transcribeRecording(profile, provider, { recording }, signal)
    if (text.length > 5000) throw new SpeechError(413, 'MCU transcript is too long')
    return text
  },

  async reply(profile, text, history, signal) {
    const gateway = getGatewayManagerInstance()
    if (!gateway) throw new SpeechError(503, 'Profile agent is unavailable')
    const root = gateway.getUpstream(profile) as string
    const key = gateway.getApiKey(profile) as string | null
    const response = await fetch(new URL('/v1/responses', root), {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({
        input: text,
        instructions: 'Respond briefly in the user’s language with plain spoken text suitable for a voice device.',
        conversation_history: history,
        stream: false,
        store: false,
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new SpeechError(502, 'Profile agent request failed')
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        length += chunk.value.byteLength
        if (length > 1024 * 1024) throw new SpeechError(502, 'Profile agent reply exceeded the size limit')
        chunks.push(chunk.value)
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    const reply = extractResponseText(JSON.parse(Buffer.concat(chunks, length).toString('utf8')))
    if (reply.length > 5000) throw new SpeechError(502, 'Profile agent reply exceeded the text limit')
    return reply
  },

  async speak(text, signal) {
    signal.throwIfAborted()
    const { audio } = await textToSpeech({ text, signal })
    return (await normalizeAudio(identifyAudio(audio, 'audio/mpeg'), signal)).bytes
  },
}
