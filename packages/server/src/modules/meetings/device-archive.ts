import { createHash, randomUUID } from 'node:crypto'
import { getDb } from '../../db'
import { SpeechError } from '../speech/errors'
import type { MeetingOwner, MeetingSentence } from './live'
import { loadMeeting, removeMeeting, storeMeeting } from './metadata'

export interface DeviceMetadata extends Record<string, unknown> {
  source: 'h618'
  createdAt: number
  audioDuration: number
}

interface ArchiveState {
  metadata: string
  transcript: string | null
  idempotency_key: string | null
  sha256: string | null
  bytes: number | null
}

const initialized = new WeakSet<object>()

function database() {
  const db = getDb()
  if (!db) throw new Error('Meeting archive requires SQLite')
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS meeting_device_capture (
      user_id INTEGER NOT NULL, profile TEXT NOT NULL, meeting_id TEXT NOT NULL, started_at INTEGER NOT NULL,
      generation TEXT NOT NULL,
      PRIMARY KEY (user_id, profile, meeting_id)
    );
    CREATE TABLE IF NOT EXISTS meeting_device_archive (
      user_id INTEGER NOT NULL, profile TEXT NOT NULL, meeting_id TEXT NOT NULL,
      metadata TEXT NOT NULL, transcript TEXT, idempotency_key TEXT, sha256 TEXT, bytes INTEGER, audio BLOB,
      PRIMARY KEY (user_id, profile, meeting_id)
    )`)
    initialized.add(db)
  }
  return db
}

const bindings = (owner: MeetingOwner, id: string) => [owner.userId, owner.profile, id] as const
const scope = 'user_id = ? AND profile = ? AND meeting_id = ?'

function state(owner: MeetingOwner, id: string): ArchiveState | undefined {
  return database().prepare(`SELECT metadata, transcript, idempotency_key, sha256, bytes FROM meeting_device_archive WHERE ${scope}`)
    .get(...bindings(owner, id)) as ArchiveState | undefined
}

export function hasStagedDeviceMeeting(owner: MeetingOwner, id: string): boolean {
  const previous = state(owner, id)
  if (previous) return previous.idempotency_key === null
  return Boolean(database().prepare(`SELECT 1 FROM meeting_device_capture WHERE ${scope}`).get(...bindings(owner, id)))
}

export function bindDeviceCapture(owner: MeetingOwner, id: string, startedAt: number): string {
  const scopeValues = bindings(owner, id)
  const db = database()
  const assertStart = (recordedStart: unknown) => {
    if (recordedStart !== startedAt) throw new SpeechError(409, 'H618 recording start does not match the bound capture')
  }
  const current = db.prepare(`SELECT started_at, generation FROM meeting_device_capture WHERE ${scope}`).get(...scopeValues)
  if (current) {
    assertStart(current.started_at)
    return current.generation as string
  }
  const previous = state(owner, id)
  if (previous) assertStart((JSON.parse(previous.metadata) as DeviceMetadata).createdAt)
  else if (loadMeeting(...scopeValues)) throw new SpeechError(409, 'Meeting already exists')
  const generation = randomUUID()
  db.prepare('INSERT INTO meeting_device_capture (user_id, profile, meeting_id, started_at, generation) VALUES (?, ?, ?, ?, ?)')
    .run(...scopeValues, startedAt, generation)
  return generation
}

export function stageDeviceMeeting(owner: MeetingOwner, id: string, metadata: DeviceMetadata): void {
  bindDeviceCapture(owner, id, metadata.createdAt)
  const previous = state(owner, id)
  if (previous?.idempotency_key) return
  database().prepare(`INSERT INTO meeting_device_archive (user_id, profile, meeting_id, metadata) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, profile, meeting_id) DO UPDATE SET
      transcript = CASE WHEN metadata = excluded.metadata THEN transcript ELSE NULL END, metadata = excluded.metadata`)
    .run(...bindings(owner, id), JSON.stringify(metadata))
}

export function stageDeviceTranscript(owner: MeetingOwner, id: string, sentences: MeetingSentence[]): void {
  const previous = state(owner, id)
  if (!previous) throw new SpeechError(409, 'Device metadata has not been staged')
  if (previous.idempotency_key) return
  database().prepare(`UPDATE meeting_device_archive SET transcript = ? WHERE ${scope}`)
    .run(JSON.stringify(sentences), ...bindings(owner, id))
}

export function prepareDeviceUpload(owner: MeetingOwner, id: string, key: string) {
  const current = state(owner, id)
  if (current?.transcript == null) throw new SpeechError(409, 'Device metadata and transcript must be staged first')
  if (current.idempotency_key && current.idempotency_key !== key) {
    throw new SpeechError(409, 'Recording is already published under another key')
  }
  const { createdAt } = JSON.parse(current.metadata) as DeviceMetadata
  const generation = bindDeviceCapture(owner, id, createdAt)
  return { ...current, transcript: current.transcript, generation }
}

export function publishDeviceRecording(owner: MeetingOwner, id: string, key: string, audio: Buffer,
  expected: ReturnType<typeof prepareDeviceUpload>) {
  const sha256 = createHash('sha256').update(audio).digest('hex')
  const bytes = audio.length
  const db = database()
  db.exec('BEGIN IMMEDIATE')
  try {
    const staged = prepareDeviceUpload(owner, id, key)
    if (staged.generation !== expected.generation || staged.metadata !== expected.metadata || staged.transcript !== expected.transcript) {
      throw new SpeechError(409, 'Staged recording changed during upload')
    }
    if (staged.idempotency_key) {
      if (staged.bytes !== bytes || staged.sha256 !== sha256) {
        throw new SpeechError(409, 'Recording body does not match the published receipt')
      }
      db.exec('COMMIT')
      return { receipt: { status: 'ok', meetingId: id, bytes, sha256, reused: true } }
    }
    const metadata: DeviceMetadata = JSON.parse(staged.metadata)
    const sentences: MeetingSentence[] = JSON.parse(staged.transcript)
    db.prepare(`UPDATE meeting_device_archive SET idempotency_key = ?, sha256 = ?, bytes = ?, audio = ? WHERE ${scope}`)
      .run(key, sha256, bytes, audio, ...bindings(owner, id))
    storeMeeting(owner.userId, owner.profile, id, { ...metadata, sentences })
    db.exec('COMMIT')
    return { receipt: { status: 'ok', meetingId: id, bytes, sha256, reused: false },
      published: { startedAt: metadata.createdAt, sentences } }
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

export function publishedDeviceMetadata(owner: MeetingOwner, id: string): DeviceMetadata | undefined {
  const current = state(owner, id)
  return current?.idempotency_key ? JSON.parse(current.metadata) : undefined
}

export function deviceAudioSize(owner: MeetingOwner, id: string): number | undefined {
  return state(owner, id)?.bytes ?? undefined
}

export function readDeviceAudio(owner: MeetingOwner, id: string, start: number, length: number): Uint8Array {
  return database().prepare(`SELECT substr(audio, ?, ?) AS data FROM meeting_device_archive WHERE ${scope}`)
    .get(start + 1, length, ...bindings(owner, id))!.data as Uint8Array
}

export function deleteArchivedMeeting(owner: MeetingOwner, id: string): void {
  const db = database()
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(`DELETE FROM meeting_device_archive WHERE ${scope}`).run(...bindings(owner, id))
    db.prepare(`DELETE FROM meeting_device_capture WHERE ${scope}`).run(...bindings(owner, id))
    removeMeeting(owner.userId, owner.profile, id)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
