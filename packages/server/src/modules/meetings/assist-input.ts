import { SpeechError } from '../speech/errors'

export const assistScenes = ['general', 'speech', 'business', 'legal', 'medical', 'interview'] as const
export type AssistScene = typeof assistScenes[number]

export interface AssistOptions {
  scene: AssistScene
  modelProfile: string
  provider?: string
  model?: string
  speechContext?: string
  deviceProvider?: 'dashscope' | 'minimax'
}

export interface AssistCaption {
  text: string
  speaker?: string
  timestamp?: number
}

export const validAssistId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(id)

export function assistContext(value: unknown): string {
  let serialized: string
  try {
    if (typeof value === 'string') serialized = value
    else if (value && typeof value === 'object' && !Array.isArray(value)) serialized = JSON.stringify(value)
    else throw new Error()
  } catch {
    throw new SpeechError(400, 'Invalid speech context')
  }
  if (Buffer.byteLength(serialized) > 16 * 1024) throw new SpeechError(413, 'Speech context is too large')
  return serialized
}

export function assistOptions(data: Record<string, unknown>, profile: string): AssistOptions {
  const { agentType, provider, model, speechContext } = data
  const scene = data.sceneTemplate ?? 'general'
  if (typeof scene !== 'string' || !assistScenes.includes(scene as AssistScene) ||
      (agentType !== undefined && agentType !== 'hermes' && agentType !== 'ekko')) {
    throw new SpeechError(400, 'Invalid meeting assistant scene or runtime')
  }
  const modelProfile = data.profile ?? profile
  if (typeof modelProfile !== 'string' || !modelProfile || modelProfile.length > 128 ||
      (provider === undefined) !== (model === undefined) ||
      (provider !== undefined && (typeof provider !== 'string' || !/^[\w.:-]{1,128}$/.test(provider))) ||
      (model !== undefined && (typeof model !== 'string' || !/^[\w./:@+-]{1,160}$/.test(model)))) {
    throw new SpeechError(400, 'Invalid meeting assistant model selection')
  }
  return { scene: scene as AssistScene, modelProfile, provider: provider as string | undefined,
    model: model as string | undefined, speechContext: speechContext === undefined ? undefined : assistContext(speechContext) }
}

export function assistCaption(data: Record<string, unknown>): AssistCaption {
  const text = typeof data.text === 'string' ? data.text.trim() : ''
  const { speaker, timestamp } = data
  const time = typeof timestamp === 'string' && /^\d{1,16}$/.test(timestamp) ? Number(timestamp) : timestamp
  if (!text || (speaker !== undefined && (typeof speaker !== 'string' || speaker.length > 100)) ||
      (time !== undefined && (typeof time !== 'number' || !Number.isSafeInteger(time) || time < 0 || time > 8.64e15))) {
    throw new SpeechError(400, 'Invalid meeting assistant caption')
  }
  if (Buffer.byteLength(text) > 8 * 1024) throw new SpeechError(413, 'Meeting assistant caption is too large')
  return { text, speaker: speaker as string | undefined, timestamp: time as number | undefined }
}
