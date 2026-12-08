import { baseMeetingEnvironment, isOfficialDashScopeHost } from '../meetings/asr-settings'
import { miniMaxConfiguration } from '../meetings/file-provider'
import { meetingSettingsVersion, storedMeetingSettings, updateStoredMeetingSettings } from '../meetings/settings-store'
import { SpeechError } from '../speech/errors'

const savedSecret = '[stored]'
const defaultModel = 'qwen3.8-omni-flash-realtime'
const defaultVoice = 'Tina'
const defaultUrl = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime'
const defaults = { minimaxAsrModel: 'asr-1.0', minimaxBaseUrl: 'https://api.minimaxi.com' }
const publicFields = new Set(['model', 'voice', 'asrProvider', 'minimaxAsrModel', 'minimaxBaseUrl'])
const secretFields = new Set(['apiKey', 'minimaxApiKey'])

const storageKey = (profile: string) => `realtime:${profile}`
export const realtimeVersion = (profile: string) => meetingSettingsVersion(storageKey(profile))
export const validModel = (value: unknown): value is string =>
  typeof value === 'string' && /^qwen(?:\d+(?:\.\d+)?)?-omni-(?:(?:turbo|flash|plus)-)?realtime(?:-\d{4}-\d{2}-\d{2}|-latest)?$/.test(value)
export const validVoice = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z\d][A-Za-z\d._-]{0,95}$/.test(value)

function fields(input: unknown, allowed: Set<string>) {
  if (input === undefined) return {}
  if (input === null || Array.isArray(input) || typeof input !== 'object') throw new SpeechError(400, 'Expected a realtime settings object')
  const output: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.has(key) || typeof value !== 'string' || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new SpeechError(400, 'Invalid realtime settings field')
    }
    output[key] = value.trim()
  }
  return output
}

function selected(values: Record<string, string>, read: (name: string) => string) {
  const model = values.model || read('DASHSCOPE_REALTIME_MODEL') || defaultModel
  const voice = values.voice || read('DASHSCOPE_REALTIME_VOICE') || defaultVoice
  const dedicatedKey = values.apiKey ?? read('DASHSCOPE_REALTIME_API_KEY')
  const apiKey = values.apiKey ?? (dedicatedKey || read('DASHSCOPE_API_KEY'))
  const asrProvider = values.asrProvider || 'dashscope'
  const minimaxApiKey = values.minimaxApiKey ?? read('MINIMAX_API_KEY')
  const minimaxAsrModel = values.minimaxAsrModel || read('MINIMAX_ASR_MODEL') || defaults.minimaxAsrModel
  const minimaxBaseUrl = values.minimaxBaseUrl || read('MINIMAX_BASE_URL') || defaults.minimaxBaseUrl
  const url = URL.parse(read('DASHSCOPE_REALTIME_WS_URL') || defaultUrl)
  if (!validModel(model) || !validVoice(voice) || !url || url.protocol !== 'wss:' || !isOfficialDashScopeHost(url.hostname) ||
      url.username || url.password || url.port || url.pathname !== '/api-ws/v1/realtime' || url.hash || url.search ||
      (apiKey && !/^[\x21-\x7e]{1,512}$/.test(apiKey)) || (asrProvider !== 'dashscope' && asrProvider !== 'minimax')) {
    throw new SpeechError(400, 'Invalid realtime provider configuration')
  }
  return { settings: { model, voice, asrProvider, minimaxAsrModel, minimaxBaseUrl }, apiKey, dedicated: Boolean(dedicatedKey), minimaxApiKey, url }
}

function expose(profile: string, values: Record<string, string>, read: (name: string) => string) {
  const connection = selected(values, read)
  try {
    const { minimaxAsrModel, minimaxBaseUrl } = connection.settings
    miniMaxConfiguration(key => ({
      MINIMAX_API_KEY: connection.minimaxApiKey, MINIMAX_ASR_MODEL: minimaxAsrModel, MINIMAX_BASE_URL: minimaxBaseUrl,
    })[key] ?? '')
  } catch {
    throw new SpeechError(400, 'Invalid MiniMax realtime setting')
  }
  if (!values.createdAt && !connection.apiKey && !connection.minimaxApiKey) return null
  return {
    profile,
    settings: connection.settings,
    secrets: {
      ...(connection.apiKey ? { apiKey: savedSecret } : {}),
      ...(connection.minimaxApiKey ? { minimaxApiKey: savedSecret } : {}),
    },
    createdAt: values.createdAt ? Number(values.createdAt) : undefined,
    updatedAt: Number(values.updatedAt ?? 0),
  }
}

export async function realtimeConfiguration(profile: string) {
  const read = await baseMeetingEnvironment(profile)
  const { version, values } = storedMeetingSettings(storageKey(profile))
  return { ...selected(values, read), version }
}

export async function readRealtimeSettings(profile: string) {
  const read = await baseMeetingEnvironment(profile)
  return expose(profile, storedMeetingSettings(storageKey(profile)).values, read)
}

export async function writeRealtimeSettings(profile: string, input: unknown) {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw new SpeechError(400, 'Expected a realtime settings object')
  const patch = input as Record<string, unknown>
  if (Object.keys(patch).some(key => key !== 'settings' && key !== 'secrets')) throw new SpeechError(400, 'Invalid realtime setting')
  const settings = fields(patch.settings, publicFields)
  const secrets = fields(patch.secrets, secretFields)
  const read = await baseMeetingEnvironment(profile)
  return updateStoredMeetingSettings(storageKey(profile), stored => {
    const values = { ...stored.values, ...settings }
    for (const [key, value] of Object.entries(secrets)) if (value !== savedSecret) values[key] = value
    const time = String(Date.now())
    values.createdAt ??= time
    values.updatedAt = time
    const result = expose(profile, values, read)
    return { values, result }
  })
}

export function deleteRealtimeSettings(profile: string) {
  // Keep the revision monotonic so an in-flight upgrade cannot reuse the previous credentials.
  updateStoredMeetingSettings(storageKey(profile), stored => ({ values: stored.version ? {} : undefined, result: undefined }))
}
