import { randomUUID } from 'node:crypto'
import { getDb } from '../../db'
import { SpeechError } from '../speech/errors'

export const reportNamespace = 'studio-report:'
const maxMarkdownLength = 512 * 1024
const identifier = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.md$/
const initialized = new WeakSet<object>()

function reportDb() {
  const db = getDb()
  if (!db) throw new Error('Practice reports require SQLite')
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS speech_practice_report (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, profile TEXT NOT NULL, file_name TEXT NOT NULL,
      markdown TEXT NOT NULL, created_at INTEGER NOT NULL
    )`)
    initialized.add(db)
  }
  return db
}

type Owner = { userId: number; profile: string }

export function saveReport(owner: Owner, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SpeechError(400, 'Invalid practice report')
  const { markdown, suggestedName } = input as Record<string, unknown>
  if (typeof markdown !== 'string' || !markdown.trim() || (suggestedName !== undefined && typeof suggestedName !== 'string')) {
    throw new SpeechError(400, 'Invalid practice report')
  }
  if (markdown.length > maxMarkdownLength) throw new SpeechError(413, 'Practice report is too large')
  const stem = (suggestedName ?? '').trim().replace(/\.md$/i, '').replace(/[\\/:*?"<>|\p{C}]/gu, '_').replace(/^\.+/, '')
  const limited = Array.from(stem).slice(0, 100).join('').trim().replace(/\.+$/, '')
  const fileName = `${limited || 'speech-practice-report'}.md`
  const id = `${randomUUID()}.md`
  reportDb().prepare(`INSERT INTO speech_practice_report (id, user_id, profile, file_name, markdown, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(id, owner.userId, owner.profile, fileName, markdown, Date.now())
  return { ok: true, path: reportNamespace + id, fileName }
}

export function readReport(owner: Owner, path: string) {
  const id = path.slice(reportNamespace.length)
  if (!path.startsWith(reportNamespace) || !identifier.test(id)) return
  return reportDb().prepare(`SELECT file_name, markdown FROM speech_practice_report WHERE id = ? AND user_id = ? AND profile = ?`)
    .get(id, owner.userId, owner.profile) as { file_name: string; markdown: string } | undefined
}
