import { getDb } from '../../db'
import { SpeechError } from './errors'

export const providers = ['local', 'openai', 'custom', 'doubao', 'groq', 'mistral', 'xai', 'elevenlabs', 'deepinfra'] as const
export type Provider = typeof providers[number]
export type RemoteProvider = Exclude<Provider, 'local'>
type ActiveProvider = Provider | 'browser'

export const remoteDefaults: Record<RemoteProvider, { base: string; path: string; model: string }> = {
  openai: { base: 'https://api.openai.com/v1', path: 'audio/transcriptions', model: 'whisper-1' },
  custom: { base: '', path: 'audio/transcriptions', model: 'whisper-1' },
  groq: { base: 'https://api.groq.com/openai/v1', path: 'audio/transcriptions', model: 'whisper-large-v3-turbo' },
  mistral: { base: 'https://api.mistral.ai/v1', path: 'audio/transcriptions', model: 'voxtral-mini-latest' },
  deepinfra: { base: 'https://api.deepinfra.com/v1/openai', path: 'audio/transcriptions', model: 'openai/whisper-large-v3' },
  xai: { base: 'https://api.x.ai/v1', path: 'stt', model: 'grok-stt' },
  elevenlabs: { base: 'https://api.elevenlabs.io/v1', path: 'speech-to-text', model: 'scribe_v2' },
  doubao: { base: 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize', path: 'flash', model: 'bigmodel' },
}

export interface ProviderSettings {
  baseUrl?: string
  baseUrlPresets?: string[]
  model?: string
  language?: string
  prompt?: string
  audioTranscode?: 'none' | 'ffmpeg'
  diarize?: string
  format?: string
  tagAudioEvents?: string
}

interface StoredSettings {
  provider: Provider
  settings: string
  api_key: string | null
  created_at: number
  updated_at: number
}

export function readProvider(value: unknown): Provider {
  if (!providers.includes(value as Provider)) throw new SpeechError(400, 'A supported STT provider is required')
  return value as Provider
}

function readActiveProvider(value: unknown): ActiveProvider {
  return value === 'browser' ? value : readProvider(value)
}

const initialized = new WeakSet<object>()
function database() {
  const db = getDb()
  if (!db) throw new Error('Speech settings require SQLite')
  if (!initialized.has(db)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS speech_settings (
        profile TEXT NOT NULL,
        provider TEXT NOT NULL,
        settings TEXT NOT NULL,
        api_key TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (profile, provider)
      );
      CREATE TABLE IF NOT EXISTS speech_active_provider (
        profile TEXT PRIMARY KEY,
        provider TEXT NOT NULL
      );
    `)
    initialized.add(db)
  }
  return db
}

function publicSetting(row: StoredSettings) {
  return {
    provider: row.provider,
    settings: JSON.parse(row.settings) as ProviderSettings,
    secrets: row.api_key ? { apiKey: '[stored]' } : {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function providerRow(profile: string, provider: Provider): StoredSettings | undefined {
  return database().prepare('SELECT * FROM speech_settings WHERE profile = ? AND provider = ?')
    .get(profile, provider) as StoredSettings | undefined
}

function activeProvider(profile: string): ActiveProvider | null {
  const row = database().prepare('SELECT provider FROM speech_active_provider WHERE profile = ?').get(profile)
  return (row?.provider as ActiveProvider | undefined) ?? null
}

export function speechSettings(profile: string) {
  const rows = database().prepare('SELECT * FROM speech_settings WHERE profile = ? ORDER BY provider')
    .all(profile) as unknown as StoredSettings[]
  return { providers: rows.map(publicSetting), activeProvider: activeProvider(profile) }
}

export function providerConnection(profile: string, provider: Provider) {
  const row = providerRow(profile, provider)
  return {
    settings: row ? JSON.parse(row.settings) as ProviderSettings : {},
    apiKey: row?.api_key ?? undefined,
  }
}

export function selectProvider(profile: string, value: unknown) {
  const provider = readActiveProvider(value)
  database().prepare(`
    INSERT INTO speech_active_provider(profile, provider) VALUES (?, ?)
    ON CONFLICT(profile) DO UPDATE SET provider = excluded.provider
  `).run(profile, provider)
  return { activeProvider: provider }
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SpeechError(400, 'Expected an object')
  }
  return value as Record<string, unknown>
}

function cleanUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new SpeechError(400, 'Invalid provider URL')
  if (!value.trim()) return ''
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      return url.href.replace(/\/+$/, '')
    }
  } catch {
    // Respond with the same message for malformed URLs and unusable schemes.
  }
  throw new SpeechError(400, 'Invalid provider URL')
}

function validateSettings(input: unknown): ProviderSettings {
  const source = object(input)
  const settings: ProviderSettings = {}
  for (const key of ['model', 'language', 'prompt', 'diarize', 'format', 'tagAudioEvents'] as const) {
    const value = source[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || value.length > (key === 'prompt' ? 4096 : 256)) {
      throw new SpeechError(400, `Invalid STT setting: ${key}`)
    }
    settings[key] = value.trim()
  }
  if (source.baseUrl !== undefined) settings.baseUrl = cleanUrl(source.baseUrl)
  if (source.baseUrlPresets !== undefined) {
    if (!Array.isArray(source.baseUrlPresets) || source.baseUrlPresets.length > 32) {
      throw new SpeechError(400, 'Invalid provider URL presets')
    }
    settings.baseUrlPresets = [...new Set(source.baseUrlPresets.map(cleanUrl).filter(Boolean))]
  }
  if (source.audioTranscode !== undefined) {
    if (source.audioTranscode !== 'none' && source.audioTranscode !== 'ffmpeg') {
      throw new SpeechError(400, 'Invalid audio conversion setting')
    }
    settings.audioTranscode = source.audioTranscode
  }
  return settings
}

function transaction<T>(write: () => T): T {
  const db = database()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

export function saveSettings(profile: string, provider: Provider, input: unknown) {
  const source = object(input)
  const patch = validateSettings(source.settings ?? {})
  const active = source.activeProvider === undefined ? undefined : readActiveProvider(source.activeProvider)
  const key = source.secrets === undefined ? undefined : object(source.secrets).apiKey
  if (key !== undefined && (typeof key !== 'string' || key.length > 4096 || /[^\x20-\x7e]/.test(key))) {
    throw new SpeechError(400, 'Invalid provider credential')
  }
  const replacementKey = typeof key === 'string' && key.trim() !== '[stored]' ? key.trim() || null : null
  return transaction(() => {
    if (provider !== 'local' && patch.baseUrl !== undefined && !replacementKey) {
      const stored = providerRow(profile, provider)
      const fallback = remoteDefaults[provider].base
      const destination = patch.baseUrl || fallback
      if (stored?.api_key && destination) {
        const previous = (JSON.parse(stored.settings) as ProviderSettings).baseUrl || fallback
        if (!previous || new URL(previous).origin !== new URL(destination).origin) {
          throw new SpeechError(409, 'Changing the provider origin requires entering its credential again')
        }
      }
    }
    const now = Date.now()
    database().prepare(`
      INSERT INTO speech_settings VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(profile, provider) DO UPDATE SET
        settings = json_patch(speech_settings.settings, excluded.settings),
        api_key = COALESCE(excluded.api_key, speech_settings.api_key), updated_at = excluded.updated_at
    `).run(profile, provider, JSON.stringify(patch), replacementKey, now, now)
    if (active !== undefined) selectProvider(profile, active)
    return publicSetting(providerRow(profile, provider)!)
  })
}

export function deleteSettings(profile: string, provider: Provider) {
  return transaction(() => {
    const result = database().prepare('DELETE FROM speech_settings WHERE profile = ? AND provider = ?').run(profile, provider)
    database().prepare('DELETE FROM speech_active_provider WHERE profile = ? AND provider = ?').run(profile, provider)
    return { success: true, deleted: Boolean(result.changes), activeProvider: activeProvider(profile) }
  })
}

export function deleteSecret(profile: string, provider: Provider, name: string) {
  if (name !== 'apiKey') throw new SpeechError(400, 'Unknown STT credential')
  const row = database().prepare(`
    UPDATE speech_settings SET api_key = NULL, updated_at = ?
    WHERE profile = ? AND provider = ? RETURNING *
  `).get(Date.now(), profile, provider) as StoredSettings | undefined
  return { success: true, setting: row ? publicSetting(row) : null }
}

export function deletePreset(profile: string, provider: Provider, value: unknown) {
  const url = cleanUrl(value)
  return transaction(() => {
    const row = providerRow(profile, provider)
    if (!row) return { success: true, setting: null }
    const settings = JSON.parse(row.settings) as ProviderSettings
    settings.baseUrlPresets = (settings.baseUrlPresets ?? []).filter(preset => preset !== url)
    database().prepare('UPDATE speech_settings SET settings = ?, updated_at = ? WHERE profile = ? AND provider = ?')
      .run(JSON.stringify(settings), Date.now(), profile, provider)
    return { success: true, setting: publicSetting(providerRow(profile, provider)!) }
  })
}
