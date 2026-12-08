import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

it('publishes one complete bootstrap token during concurrent first requests', async () => {
  const home = await mkdtemp(join(tmpdir(), 'quant-token-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', home)
  vi.stubEnv('AUTH_TOKEN', '')
  vi.stubEnv('AUTH_DISABLED', '')
  vi.resetModules()
  try {
    const { getToken } = await import('../../packages/server/src/services/auth')
    const tokens = await Promise.all(Array.from({ length: 12 }, () => getToken()))
    const value = await readFile(join(home, '.token'), 'utf8')
    expect(value).toMatch(/^[a-f0-9]{64}\n$/)
    expect(new Set(tokens)).toEqual(new Set([value.trim()]))
    expect(await readdir(home)).toEqual(['.token'])
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})

it('isolates tokens, database writes and user files by configured instance home', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'quant-state-'))
  vi.stubEnv('AUTH_TOKEN', '')
  vi.stubEnv('AUTH_DISABLED', '')

  async function useInstance(home: string, useLegacyAlias: boolean) {
    vi.stubEnv('HERMES_WEB_UI_HOME', useLegacyAlias ? '' : home)
    vi.stubEnv('HERMES_WEBUI_STATE_DIR', useLegacyAlias ? home : '')
    vi.resetModules()
    const { config } = await import('../../packages/server/src/config')
    const { getToken } = await import('../../packages/server/src/services/auth')
    const { getDb, closeDb } = await import('../../packages/server/src/db')
    const { getCredentials, setCredentials } = await import('../../packages/server/src/services/credentials')
    const { readAppConfig, writeAppConfig } = await import('../../packages/server/src/services/app-config')
    const token = await getToken()
    const db = getDb()!
    return { config, token, db, closeDb, getCredentials, setCredentials, readAppConfig, writeAppConfig }
  }

  try {
    const first = await useInstance(join(workspace, 'first'), false)
    try {
      first.db.exec('CREATE TABLE fixture (value TEXT); INSERT INTO fixture VALUES (\'first\')')
      await first.setCredentials('fixture-user', 'fixture-password')
      await first.writeAppConfig({ copilotEnabled: true })

      const second = await useInstance(join(workspace, 'second'), true)
      try {
        expect(second.token).not.toBe(first.token)
        expect(second.config.uploadDir).toBe(join(workspace, 'second', 'upload'))
        expect(second.config.logFile).toBe(join(workspace, 'second', 'logs', 'server.log'))
        expect(second.db.prepare("SELECT name FROM sqlite_master WHERE name = 'fixture'").all()).toEqual([])
        expect(await second.getCredentials()).toBeNull()
        expect(await second.readAppConfig()).toEqual({})
        expect((await stat(join(workspace, 'second', '.token'))).mode & 0o777).toBe(0o600)
      } finally {
        second.closeDb()
      }
    } finally {
      first.closeDb()
    }

    const restarted = await useInstance(join(workspace, 'first'), false)
    try {
      expect(restarted.db.prepare('SELECT value FROM fixture').all()).toEqual([{ value: 'first' }])
      expect(await restarted.getCredentials()).toHaveProperty('username', 'fixture-user')
      expect(await restarted.readAppConfig()).toEqual({ copilotEnabled: true })
    } finally {
      restarted.closeDb()
    }
  } finally {
    vi.unstubAllEnvs()
    await rm(workspace, { recursive: true, force: true })
  }
})
