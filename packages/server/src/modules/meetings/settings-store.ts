import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, linkSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { config } from '../../config'
import { getDb } from '../../db'

const keyPath = join(config.dataDir, 'meeting-settings.key')
const initialized = new WeakSet<object>()

type Settings = Record<string, string>
interface SettingsRow {
  version: number
  sealed: Uint8Array
}

function database() {
  const db = getDb()
  if (!db) throw new Error('Meeting settings require SQLite')
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS meeting_provider_settings (
      profile TEXT PRIMARY KEY, version INTEGER NOT NULL, sealed BLOB NOT NULL
    )`)
    initialized.add(db)
  }
  return db
}

function readKey(): Buffer {
  const fd = openSync(keyPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size !== 32 || (process.platform !== 'win32' && (stat.mode & 0o077))) {
      throw new Error('Invalid meeting settings key file')
    }
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

function encryptionKey(): Buffer {
  try {
    return readKey()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  const temporary = mkdtempSync(join(config.dataDir, '.meeting-key-'))
  try {
    const file = join(temporary, 'key')
    writeFileSync(file, randomBytes(32), { mode: 0o600, flush: true })
    linkSync(file, keyPath)
    if (process.platform !== 'win32') {
      const directory = openSync(config.dataDir, constants.O_RDONLY | constants.O_DIRECTORY)
      try { fsyncSync(directory) } finally { closeSync(directory) }
    }
    return readKey()
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

function aad(profile: string, version: number): Buffer {
  return Buffer.from(JSON.stringify(['meeting-provider-settings', profile, version]))
}

export function meetingSettingsVersion(profile: string): number {
  return Number(database().prepare('SELECT version FROM meeting_provider_settings WHERE profile = ?').get(profile)?.version ?? 0)
}

export function storedMeetingSettings(profile: string): { version: number; values: Settings } {
  const row = database().prepare('SELECT version, sealed FROM meeting_provider_settings WHERE profile = ?')
    .get(profile) as SettingsRow | undefined
  if (!row) return { version: 0, values: {} }
  const bytes = Buffer.from(row.sealed)
  const decipher = createDecipheriv('aes-256-gcm', readKey(), bytes.subarray(0, 12), { authTagLength: 16 })
  decipher.setAAD(aad(profile, row.version))
  decipher.setAuthTag(bytes.subarray(12, 28))
  const plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
  return { version: row.version, values: JSON.parse(plain.toString('utf8')) as Settings }
}

export function updateStoredMeetingSettings<T>(
  profile: string,
  update: (current: ReturnType<typeof storedMeetingSettings>) => { values?: Settings; result: T },
): T {
  const db = database()
  db.exec('BEGIN IMMEDIATE')
  try {
    const current = storedMeetingSettings(profile)
    const { values, result } = update(current)
    if (values) {
      const version = current.version + 1
      const nonce = randomBytes(12)
      const hasSettings = Boolean(db.prepare('SELECT 1 FROM meeting_provider_settings LIMIT 1').get())
      const key = hasSettings ? readKey() : encryptionKey()
      const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 })
      cipher.setAAD(aad(profile, version))
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()])
      const sealed = Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
      db.prepare(`INSERT INTO meeting_provider_settings (profile, version, sealed) VALUES (?, ?, ?)
        ON CONFLICT (profile) DO UPDATE SET version = excluded.version, sealed = excluded.sealed`).run(profile, version, sealed)
    }
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
