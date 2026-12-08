import { createHash } from 'node:crypto'
import { getDb } from '../../db'
import { SpeechError } from '../speech/errors'
import type { MeetingOwner } from './live'
import type { MeetingReport } from './report'
import type { Recording } from '../speech/audio'

type MeetingMetadata = Record<string, unknown>
const initialized = new WeakSet<object>()

function meetingDb() {
  const db = getDb()
  if (!db) throw new Error('Meeting storage requires SQLite')
  if (!initialized.has(db)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS meeting_metadata (
        user_id INTEGER NOT NULL,
        profile TEXT NOT NULL,
        meeting_id TEXT NOT NULL,
        metadata TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, profile, meeting_id)
      );
      CREATE INDEX IF NOT EXISTS meeting_metadata_recent
        ON meeting_metadata (user_id, profile, updated_at DESC, meeting_id);
      CREATE TABLE IF NOT EXISTS meeting_report (
        user_id INTEGER NOT NULL, profile TEXT NOT NULL, meeting_id TEXT NOT NULL, report TEXT NOT NULL,
        PRIMARY KEY (user_id, profile, meeting_id),
        FOREIGN KEY (user_id, profile, meeting_id) REFERENCES meeting_metadata(user_id, profile, meeting_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS meeting_browser_audio (
        user_id INTEGER NOT NULL, profile TEXT NOT NULL, meeting_id TEXT NOT NULL,
        media_type TEXT NOT NULL, size INTEGER NOT NULL, audio BLOB NOT NULL,
        PRIMARY KEY (user_id, profile, meeting_id),
        FOREIGN KEY (user_id, profile, meeting_id) REFERENCES meeting_metadata(user_id, profile, meeting_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS meeting_browser_receipt (
        user_id INTEGER NOT NULL, profile TEXT NOT NULL, meeting_id TEXT NOT NULL, digest TEXT NOT NULL,
        PRIMARY KEY (user_id, profile, meeting_id),
        FOREIGN KEY (user_id, profile, meeting_id) REFERENCES meeting_metadata(user_id, profile, meeting_id) ON DELETE CASCADE
      );
    `)
    initialized.add(db)
  }
  return db
}

export function storeMeetingReport(userId: number, profile: string, id: string, report: MeetingReport): void {
  meetingDb().prepare(`INSERT INTO meeting_report (user_id, profile, meeting_id, report) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, profile, meeting_id) DO UPDATE SET report = excluded.report`)
    .run(userId, profile, id, JSON.stringify(report))
}

export function loadMeetingReport(userId: number, profile: string, id: string): MeetingReport | undefined {
  const row = meetingDb().prepare('SELECT report FROM meeting_report WHERE user_id = ? AND profile = ? AND meeting_id = ?')
    .get(userId, profile, id)
  return row ? JSON.parse(row.report as string) : undefined
}

export function storeBrowserAudio(userId: number, profile: string, id: string, recording: Recording): void {
  meetingDb().prepare(`INSERT INTO meeting_browser_audio (user_id, profile, meeting_id, media_type, size, audio)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, profile, meeting_id) DO UPDATE SET
    media_type = excluded.media_type, size = excluded.size, audio = excluded.audio`)
    .run(userId, profile, id, recording.mediaType, recording.bytes.length, recording.bytes)
}

export function browserRecordingReceipt({ userId, profile }: MeetingOwner, id: string): string | undefined {
  return meetingDb().prepare(`SELECT digest FROM meeting_browser_receipt WHERE user_id = ? AND profile = ? AND meeting_id = ?`)
    .get(userId, profile, id)?.digest as string | undefined
}

export function publishBrowserRecording(owner: MeetingOwner, id: string, metadata: MeetingMetadata, recording: Recording,
  previousReceipt: string | undefined): void {
  const digest = createHash('sha256').update(JSON.stringify(metadata)).update('\x00').update(recording.bytes).digest('hex')
  const { userId, profile } = owner
  const db = meetingDb()
  db.exec('BEGIN IMMEDIATE')
  try {
    const receipt = browserRecordingReceipt(owner, id)
    if (previousReceipt && previousReceipt !== receipt) throw new SpeechError(409, 'Meeting changed during upload')
    if (receipt !== digest) {
      if (loadMeeting(userId, profile, id)) throw new SpeechError(409, 'Meeting ID already belongs to a different archive')
      storeMeeting(userId, profile, id, metadata)
      storeBrowserAudio(userId, profile, id, recording)
      db.prepare(`INSERT INTO meeting_browser_receipt (user_id, profile, meeting_id, digest) VALUES (?, ?, ?, ?)`)
        .run(userId, profile, id, digest)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function browserAudioInfo(userId: number, profile: string, id: string): { size: number; media_type: string } | undefined {
  return meetingDb().prepare('SELECT size, media_type FROM meeting_browser_audio WHERE user_id = ? AND profile = ? AND meeting_id = ?')
    .get(userId, profile, id) as { size: number; media_type: string } | undefined
}

export function browserAudioBytes(userId: number, profile: string, id: string, start: number, size: number): Uint8Array {
  return meetingDb().prepare(`SELECT substr(audio, ?, ?) AS audio FROM meeting_browser_audio
    WHERE user_id = ? AND profile = ? AND meeting_id = ?`).get(start + 1, size, userId, profile, id)!.audio as Uint8Array
}

export function listMeetingIds(userId: number, profile: string) {
  return meetingDb().prepare(`
    SELECT meeting_id FROM meeting_metadata WHERE user_id = ? AND profile = ?
    ORDER BY updated_at DESC, meeting_id
  `).all(userId, profile).map(row => row.meeting_id as string)
}

export function listMeetingSummaries(userId: number, profile: string) {
  return meetingDb().prepare(`
    SELECT meeting_id AS id,
      CASE WHEN json_type(metadata, '$.title') = 'text' THEN substr(json_extract(metadata, '$.title'), 1, 200) END AS title,
      CASE WHEN json_extract(metadata, '$.source') = 'h618' THEN 'h618' ELSE 'browser' END AS source,
      CASE WHEN json_type(metadata, '$.createdAt') IN ('integer', 'real')
        AND json_extract(metadata, '$.createdAt') BETWEEN 0 AND 8640000000000000
        THEN json_extract(metadata, '$.createdAt') ELSE updated_at END AS createdAt
    FROM meeting_metadata WHERE user_id = ? AND profile = ?
    ORDER BY updated_at DESC, meeting_id
  `).all(userId, profile)
}

export function loadMeeting(userId: number, profile: string, id: string): MeetingMetadata | undefined {
  const row = meetingDb().prepare(`
    SELECT metadata FROM meeting_metadata WHERE user_id = ? AND profile = ? AND meeting_id = ?
  `).get(userId, profile, id)
  return row ? JSON.parse(row.metadata as string) : undefined
}

export function storeMeeting(userId: number, profile: string, id: string, metadata: MeetingMetadata): void {
  meetingDb().prepare(`
    INSERT INTO meeting_metadata (user_id, profile, meeting_id, metadata, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (user_id, profile, meeting_id) DO UPDATE SET
      metadata = excluded.metadata, updated_at = excluded.updated_at
    WHERE meeting_metadata.metadata != excluded.metadata
  `).run(userId, profile, id, JSON.stringify({ ...metadata, id }), Date.now())
}

export function removeMeeting(userId: number, profile: string, id: string): void {
  meetingDb().prepare(`
    DELETE FROM meeting_metadata WHERE user_id = ? AND profile = ? AND meeting_id = ?
  `).run(userId, profile, id)
}
