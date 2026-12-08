import { getDb } from '../../db'

export type MeetingTranscriptionProvider = 'dashscope' | 'minimax'

interface ConsentRow {
  provider: MeetingTranscriptionProvider
  granted: 0 | 1
}

const initialized = new WeakSet<object>()

function consentDb() {
  const db = getDb()
  if (!db) throw new Error('Meeting transcription consent requires SQLite')
  if (!initialized.has(db)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS meeting_device_consent (
        user_id INTEGER NOT NULL,
        profile TEXT NOT NULL,
        provider TEXT NOT NULL CHECK (provider IN ('dashscope', 'minimax')),
        granted INTEGER NOT NULL CHECK (granted IN (0, 1)),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, profile)
      );
    `)
    initialized.add(db)
  }
  return db
}

export function readDeviceConsent(userId: number, profile: string) {
  const row = consentDb().prepare(`
    SELECT provider, granted FROM meeting_device_consent WHERE user_id = ? AND profile = ?
  `).get(userId, profile) as ConsentRow | undefined
  return { profile, provider: row?.provider ?? 'dashscope', granted: row?.granted === 1 }
}

export function writeDeviceConsent(userId: number, profile: string, provider: MeetingTranscriptionProvider, granted: boolean) {
  consentDb().prepare(`
    INSERT INTO meeting_device_consent (user_id, profile, provider, granted, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, profile) DO UPDATE SET
      provider = excluded.provider, granted = excluded.granted, updated_at = excluded.updated_at
  `).run(userId, profile, provider, Number(granted), Date.now())
  return { profile, provider, granted }
}
