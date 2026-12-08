import { SpeechError } from '../speech/errors'
import { baseMeetingEnvironment, meetingConfiguration, readMeetingAsrSettings, selectedMeetingProvider } from './asr-settings'
import { meetingDiarizationModel, readMeetingOssConfiguration } from './diarize-provider'
import { miniMaxConfiguration } from './file-provider'
import { updateStoredMeetingSettings } from './settings-store'

const fields = new Map(Object.entries({
  asrProvider: 'MEETING_ASR_PROVIDER',
  asrModel: 'DASHSCOPE_DIARIZE_MODEL',
  paraformerModel: 'DASHSCOPE_ASR_MODEL',
  paraformerWsUrl: 'DASHSCOPE_ASR_WS_URL',
  paraformerLanguageHints: 'DASHSCOPE_ASR_LANGUAGE_HINTS',
  minimaxAsrModel: 'MINIMAX_ASR_MODEL',
  minimaxBaseUrl: 'MINIMAX_BASE_URL',
  ossBucket: 'OSS_BUCKET',
  ossEndpoint: 'OSS_ENDPOINT',
  ossPathPrefix: 'OSS_PATH_PREFIX',
  dashscopeApiKey: 'DASHSCOPE_API_KEY',
  minimaxApiKey: 'MINIMAX_API_KEY',
  ossAccessKeyId: 'OSS_ACCESS_KEY_ID',
  ossAccessKeySecret: 'OSS_ACCESS_KEY_SECRET',
}))

type Reader = (key: string) => string

function available<T>(read: () => T): T | undefined {
  try { return read() } catch { return undefined }
}

function setting(read: Reader, saved: boolean) {
  const { apiKey, model, url, languageHints } = readMeetingAsrSettings(read)
  const oss = available(() => readMeetingOssConfiguration(read))
  const miniMax = available(() => miniMaxConfiguration(read))
  return {
    asrProvider: selectedMeetingProvider(read),
    asrModel: meetingDiarizationModel(read),
    paraformerModel: model,
    paraformerWsUrl: url.href,
    paraformerLanguageHints: languageHints?.join(',') ?? '',
    minimaxAsrModel: miniMax?.model ?? '',
    minimaxBaseUrl: miniMax?.url.origin ?? '',
    ossBucket: oss?.bucket ?? '',
    ossEndpoint: oss && (oss.bucket || read('OSS_ENDPOINT')) ? `https://oss-${oss.region}.aliyuncs.com` : '',
    ossPathPrefix: oss && (oss.bucket || read('OSS_PATH_PREFIX')) ? oss.prefix : '',
    saved,
    dashscopeKeyConfigured: Boolean(apiKey),
    minimaxKeyConfigured: Boolean(miniMax?.apiKey),
    ossAccessKeyIdConfigured: Boolean(read('OSS_ACCESS_KEY_ID')),
    ossAccessKeySecretConfigured: Boolean(read('OSS_ACCESS_KEY_SECRET')),
    ossConfigured: Boolean(oss?.bucket && oss.accessKey && oss.secret),
  }
}

export async function publicMeetingSettings(profile: string) {
  const { version, read } = await meetingConfiguration(profile)
  return setting(read, version > 0)
}

function parsePatch(input: unknown) {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw new SpeechError(400, 'Expected a meeting settings object')
  const values: Record<string, string> = {}
  let migrate = false
  for (const [field, value] of Object.entries(input)) {
    if (field === 'migrateLegacy') {
      if (typeof value !== 'boolean') throw new SpeechError(400, 'Invalid legacy migration flag')
      migrate = value
      continue
    }
    const key = fields.get(field)
    if (!key || typeof value !== 'string' || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new SpeechError(400, 'Invalid meeting settings field')
    }
    if (field === 'asrProvider' && value !== 'dashscope' && value !== 'minimax') {
      throw new SpeechError(400, 'Invalid meeting transcription provider')
    }
    values[key] = value.trim()
  }
  return { values, migrate }
}

export async function saveMeetingSettings(profile: string, input: unknown) {
  const patch = parsePatch(input)
  const fallback = await baseMeetingEnvironment(profile)
  return updateStoredMeetingSettings(profile, current => {
    if (patch.migrate && current.version) {
      return { result: setting(key => current.values[key] ?? fallback(key), true) }
    }
    const values = { ...current.values }
    for (const [key, value] of Object.entries(patch.values)) {
      if (patch.migrate && (!value || fallback(key))) continue
      if ((key === 'OSS_ACCESS_KEY_ID' || key === 'OSS_ACCESS_KEY_SECRET') && value !== (values[key] ?? fallback(key))) {
        values.OSS_SECURITY_TOKEN = ''
      }
      values[key] = value
    }
    const read = (key: string) => values[key] ?? fallback(key)
    try {
      miniMaxConfiguration(read)
      readMeetingOssConfiguration(read)
      return { values, result: setting(read, true) }
    } catch {
      throw new SpeechError(400, 'Invalid meeting provider configuration')
    }
  })
}
