import { randomUUID } from 'node:crypto'
import { hasSignal, localPcm, pcmLimit } from './audio'
import type { Recording } from './audio'
import { SpeechError } from './errors'
import { localModelId, modelDirectory } from './local-model'
import { normalizeAudio } from './providers/ffmpeg'
import { localWorker } from './providers/local-worker'
import { remoteTranscript } from './providers/remote'
import type { Transcript } from './providers/remote'
import { providerConnection } from './settings'
import type { Provider } from './settings'

export interface TranscriptionInput {
  recording: Recording
  language?: string
  prompt?: string
  model?: string
}

export async function transcribeRecording(
  profile: string, provider: Provider, input: TranscriptionInput, signal: AbortSignal,
): Promise<Transcript & { provider: Provider; durationMs: number }> {
  const started = performance.now()
  const { settings, apiKey } = providerConnection(profile, provider)
  const audio = settings.audioTranscode === 'ffmpeg'
    ? await normalizeAudio(input.recording, signal) : input.recording
  const result = provider === 'local' ? await localTranscript(audio, signal) : await remoteTranscript(provider, {
    audio, settings, apiKey, language: input.language, prompt: input.prompt, model: input.model,
  }, signal)
  return { ...result, provider, durationMs: Math.round(performance.now() - started) }
}

async function localTranscript(recording: Recording, signal: AbortSignal): Promise<Transcript> {
  const pcm = localPcm(recording)
  if (pcm.length > pcmLimit) throw new SpeechError(413, 'Recording exceeds 120 seconds')
  const directory = await modelDirectory()
  if (!hasSignal(pcm)) return { text: '', model: localModelId }
  const sessionId = randomUUID()
  try {
    await localWorker.call({ operation: 'open', directory, sessionId }, signal)
    await localWorker.call({ operation: 'feed', sessionId, pcm }, signal)
    const text = await localWorker.call({ operation: 'finish', sessionId }, signal)
    return { text, model: localModelId }
  } finally {
    localWorker.cancel(sessionId)
  }
}
