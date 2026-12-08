import { randomBytes } from 'node:crypto'
import { getDb } from '../../../db'
import type { Credentials } from '../../../services/credentials'

export type AccountRole = 'super_admin' | 'admin'
export type AccountStatus = 'active' | 'disabled'

export interface Account extends Credentials {
  id: number
  role: AccountRole
  status: AccountStatus
  profiles: string
  active_profile: string | null
  updated_at: number
  last_login_at: number | null
  revision: number
}

interface LoginSession {
  id: string
  user_id: number
  expires_at: number
  revision: number
  last_activity_at: number
}

const initialized = new WeakSet<object>()

function db() {
  const database = getDb()
  if (!database) throw new Error('Studio accounts require SQLite')
  if (!initialized.has(database)) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS studio_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL, salt TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('super_admin', 'admin')),
        status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
        profiles TEXT NOT NULL DEFAULT '[]', active_profile TEXT,
        revision INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, last_login_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS studio_login_sessions (
        id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        revision INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS studio_login_sessions_user ON studio_login_sessions(user_id);
      CREATE INDEX IF NOT EXISTS studio_login_sessions_expiry ON studio_login_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS studio_auth_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS studio_login_activity (
        session_id TEXT PRIMARY KEY, last_activity_at INTEGER NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS studio_login_activity_cleanup AFTER DELETE ON studio_login_sessions
      BEGIN
        DELETE FROM studio_login_activity WHERE session_id = OLD.id;
      END;
      INSERT OR IGNORE INTO studio_login_activity SELECT id, unixepoch() FROM studio_login_sessions
      WHERE expires_at > unixepoch();
    `)
    initialized.add(database)
  }
  return database
}

export function accountById(id: number): Account | undefined {
  return db().prepare('SELECT * FROM studio_accounts WHERE id = ?').get(id) as Account | undefined
}

export function accountByUsername(username: string): Account | undefined {
  return db().prepare('SELECT * FROM studio_accounts WHERE username = ?').get(username) as Account | undefined
}

export function listAccounts(): Account[] {
  return db().prepare('SELECT * FROM studio_accounts ORDER BY id').all() as unknown as Account[]
}

export function hasAccounts(): boolean {
  return Boolean(db().prepare('SELECT 1 FROM studio_accounts LIMIT 1').get())
}

export function createAccount(
  credentials: Credentials, role: AccountRole, status: AccountStatus, profiles: string[], activeProfile: string | null,
): Account {
  const { username, password_hash, salt, created_at } = credentials
  const result = db().prepare(`
    INSERT INTO studio_accounts (username, password_hash, salt, role, status, profiles, active_profile, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
  `).get(username, password_hash, salt, role, status, JSON.stringify(profiles), activeProfile, created_at, created_at)
  return result as unknown as Account
}

export function initializeOwner(credentials: Credentials): void {
  const { username, password_hash, salt, created_at } = credentials
  db().prepare(`
    INSERT INTO studio_accounts (username, password_hash, salt, role, status, created_at, updated_at)
    SELECT ?, ?, ?, 'super_admin', 'active', ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM studio_accounts)
  `).run(username, password_hash, salt, created_at, created_at)
}

export function changeAccount(user: Account, revoke: boolean): boolean {
  const result = db().prepare(`
    UPDATE studio_accounts
    SET username = ?, password_hash = ?, salt = ?, role = ?, status = ?,
        profiles = ?, active_profile = ?, revision = revision + ?, updated_at = ?
    WHERE id = ? AND revision = ?
      AND (
        role <> 'super_admin' OR status <> 'active' OR (? = 'super_admin' AND ? = 'active')
        OR EXISTS (SELECT 1 FROM studio_accounts WHERE id <> ? AND role = 'super_admin' AND status = 'active')
      )
  `).run(user.username, user.password_hash, user.salt, user.role, user.status, user.profiles,
    user.active_profile, Number(revoke), Date.now(), user.id, user.revision, user.role, user.status, user.id)
  return result.changes > 0
}

export function removeAccount(id: number): boolean {
  const result = db().prepare(`
    DELETE FROM studio_accounts WHERE id = ?
      AND (role <> 'super_admin' OR status <> 'active'
        OR EXISTS (SELECT 1 FROM studio_accounts WHERE id <> ? AND role = 'super_admin' AND status = 'active'))
  `).run(id, id)
  if (result.changes) db().prepare('DELETE FROM studio_login_sessions WHERE user_id = ?').run(id)
  return result.changes > 0
}

export function selectAccountProfile(user: Account, profile: string): boolean {
  return db().prepare(`
    UPDATE studio_accounts SET active_profile = ?, updated_at = ?
    WHERE id = ? AND revision = ? AND status = 'active'
  `).run(profile, Date.now(), user.id, user.revision).changes > 0
}

export function signingKey(): Buffer {
  const database = db()
  const lookup = database.prepare("SELECT value FROM studio_auth_settings WHERE key = 'jwt-key'")
  let row = lookup.get()
  if (!row) {
    database.prepare("INSERT OR IGNORE INTO studio_auth_settings VALUES ('jwt-key', ?)").run(randomBytes(32).toString('hex'))
    row = lookup.get()
  }
  if (typeof row?.value !== 'string' || !/^[0-9a-f]{64}$/.test(row.value)) throw new Error('Invalid Studio signing key')
  return Buffer.from(row.value, 'hex')
}

export function createLoginSession(id: string, account: Account, expires: number, previousSessionId?: string): boolean {
  const database = db()
  const now = Math.floor(Date.now() / 1000)
  database.exec('BEGIN IMMEDIATE')
  try {
    database.prepare('DELETE FROM studio_login_sessions WHERE expires_at <= ?').run(now)
    const result = database.prepare(`
      INSERT INTO studio_login_sessions (id, user_id, expires_at, revision)
      SELECT ?, id, ?, revision FROM studio_accounts
      WHERE id = ? AND status = 'active' AND revision = ?
    `).run(id, expires, account.id, account.revision)
    if (result.changes) {
      database.prepare('INSERT INTO studio_login_activity (session_id, last_activity_at) VALUES (?, ?)').run(id, now)
      database.prepare('UPDATE studio_accounts SET last_login_at = ? WHERE id = ?').run(Date.now(), account.id)
      if (previousSessionId) {
        database.prepare('DELETE FROM studio_login_sessions WHERE id = ?').run(previousSessionId)
      }
    }
    database.exec('COMMIT')
    return result.changes > 0
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

export function sessionById(id: string): LoginSession | undefined {
  return db().prepare(`
    SELECT sessions.*, activity.last_activity_at FROM studio_login_sessions AS sessions
    JOIN studio_login_activity AS activity ON activity.session_id = sessions.id
    WHERE sessions.id = ?
  `).get(id) as LoginSession | undefined
}

export function updateLoginActivity(id: string, userId: number, now: number, cutoff: number): void {
  db().prepare(`
    UPDATE studio_login_activity SET last_activity_at = ?
    WHERE session_id = ? AND last_activity_at > ? AND last_activity_at < ?
      AND EXISTS (SELECT 1 FROM studio_login_sessions WHERE id = ? AND user_id = ? AND expires_at > ?)
  `).run(now, id, cutoff, now, id, userId, now)
}

export function removeLoginSession(id: string, userId: number): void {
  db().prepare('DELETE FROM studio_login_sessions WHERE id = ? AND user_id = ?').run(id, userId)
}
