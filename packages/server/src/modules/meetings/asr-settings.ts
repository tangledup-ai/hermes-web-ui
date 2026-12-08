import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { readEnvAssignment } from '../../services/config-helpers'
import { profilePath } from '../../services/hermes/hermes-profile'
import { storedMeetingSettings } from './settings-store'

export interface AsrSettings {
  url: URL
  model: string
  apiKey: string
  languageHints?: string[]
}

const models = new Set(['paraformer-realtime-v2', 'fun-asr', 'fun-asr-realtime', 'fun-asr-mtl'])
const host = /^(?:dashscope(?:-intl)?\.aliyuncs\.com|[a-z\d-]+\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com)$/

export function isOfficialDashScopeHost(hostname: string): boolean {
  return host.test(hostname)
}

async function profileEnvironment(profile: string): Promise<string> {
  try {
    const file = await open(join(profilePath(profile), '.env'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!(await file.stat()).isFile()) return ''
      const bytes = Buffer.alloc(256 * 1024 + 1)
      const { bytesRead } = await file.read(bytes)
      return bytesRead < bytes.length ? bytes.toString('utf8', 0, bytesRead) : ''
    } finally {
      await file.close()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

export async function baseMeetingEnvironment(profile: string): Promise<(key: string) => string> {
  const env = await profileEnvironment(profile)
  return key => (readEnvAssignment(env, key) || (profile === 'default' ? process.env[key]?.trim() : '') || '')
    .replace(/^(['"])(.*)\1$/, '$2')
}

export async function meetingConfiguration(profile: string) {
  const fallback = await baseMeetingEnvironment(profile)
  const { version, values } = storedMeetingSettings(profile)
  return { version, read: (key: string) => values[key] ?? fallback(key) }
}

export async function meetingEnvironment(profile: string): Promise<(key: string) => string> {
  return (await meetingConfiguration(profile)).read
}

export function selectedMeetingProvider(read: (key: string) => string) {
  return read('MEETING_ASR_PROVIDER') === 'minimax' ? 'minimax' : 'dashscope'
}

export function readMeetingAsrSettings(read: (key: string) => string): AsrSettings {
  const apiKey = read('DASHSCOPE_API_KEY')
  const model = read('DASHSCOPE_ASR_MODEL') || 'paraformer-realtime-v2'
  const url = new URL(read('DASHSCOPE_ASR_WS_URL') || 'wss://dashscope.aliyuncs.com/api-ws/v1/inference')
  if (!models.has(model) || url.protocol !== 'wss:' || !isOfficialDashScopeHost(url.hostname) || url.port ||
      url.username || url.password || url.pathname !== '/api-ws/v1/inference' || url.search || url.hash ||
      (apiKey && !/^[\x21-\x7e]{1,512}$/.test(apiKey))) {
    throw new Error('Invalid DashScope speech configuration')
  }
  const languageHints = read('DASHSCOPE_ASR_LANGUAGE_HINTS').split(/[\s,]+/).filter(Boolean)
  if (languageHints.length > 12 || languageHints.some(hint => !/^[a-z]{2,3}(?:-[A-Za-z]{2,8})?$/.test(hint))) {
    throw new Error('Invalid DashScope language hints')
  }
  return { url, model, apiKey, languageHints }
}
