import { DatabaseSync } from 'node:sqlite'
import { rmSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '../../packages/server/src/db/index'
import { initAllHermesTables } from '../../packages/server/src/db/hermes/schemas'
import { listSessionSummaries } from '../../packages/server/src/db/hermes/sessions-db'
import { syncAllHermesSessionsOnStartup } from '../../packages/server/src/services/hermes/session-sync'

const testHome = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  return mkdtempSync(join(tmpdir(), 'quant-session-sync-'))
})

vi.mock('os', async (importOriginal) => ({
  ...await importOriginal<typeof import('os')>(),
  homedir: () => testHome,
}))

vi.mock('../../packages/server/src/db/index', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../packages/server/src/db/index')>(),
  getDb: vi.fn(),
}))

vi.mock('../../packages/server/src/db/hermes/sessions-db', () => ({
  listSessionSummaries: vi.fn(async () => []),
}))

describe('session-sync', () => {
  let db: DatabaseSync

  beforeEach(() => {
    vi.clearAllMocks()
    db = new DatabaseSync(':memory:')
    vi.mocked(getDb).mockReturnValue(db)
    initAllHermesTables()
  })

  afterEach(() => db.close())
  afterAll(() => rmSync(testHome, { recursive: true, force: true }))

  it('skips importing sessions when the local database already has a session', async () => {
    db.prepare(`
      INSERT INTO sessions (id, profile, source, model, title, started_at, last_active)
      VALUES ('test-session', 'default', 'api_server', 'model', 'Test Session', 1000, 1000)
    `).run()

    await syncAllHermesSessionsOnStartup()

    expect(listSessionSummaries).not.toHaveBeenCalled()
    expect(db.prepare('SELECT id FROM sessions').all()).toEqual([{ id: 'test-session' }])
  })

  it('checks the default Hermes profile when the local database is empty', async () => {
    await syncAllHermesSessionsOnStartup()

    expect(listSessionSummaries).toHaveBeenCalledExactlyOnceWith('api_server', 10000, 'default')
    expect(db.prepare('SELECT id FROM sessions').all()).toEqual([])
  })

  it('skips importing when SQLite is unavailable', async () => {
    vi.mocked(getDb).mockReturnValue(null)

    await syncAllHermesSessionsOnStartup()

    expect(listSessionSummaries).not.toHaveBeenCalled()
  })
})
