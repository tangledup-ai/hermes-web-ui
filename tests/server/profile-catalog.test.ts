import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from 'koa'
import { expect, it, vi } from 'vitest'

const execFile = vi.hoisted(() => vi.fn())
vi.mock('child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile,
}))
vi.mock('../../packages/server/src/services/gateway-bootstrap', () => ({
  getGatewayManagerInstance: () => ({ detectStatus: async (name: string) => ({ running: name === 'sales' }) }),
}))

it('shares a slow CLI refresh and serves the last snapshot until fresh metadata arrives', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quant-profile-catalog-'))
  vi.stubEnv('HERMES_HOME', root)
  vi.stubEnv('HERMES_WEB_UI_HOME', join(root, 'studio'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.resetModules()
  const complete: Array<(error: Error | null, result: { stdout: string }) => void> = []
  execFile.mockImplementation((_bin, _args, _options, callback) => { complete.push(callback) })

  try {
    const { listProfiles } = await import('../../packages/server/src/services/hermes/hermes-cli')
    const first = listProfiles()
    vi.setSystemTime(Date.now() + 4500)
    const second = listProfiles()
    expect(execFile).toHaveBeenCalledTimes(1)
    const row = ' ◆default  claude     running    —          managed\n'
    complete[0](null, { stdout: ' Profile  Model  Gateway  Alias  Distribution\n' + row })
    const expected = { name: 'default', active: true, model: 'claude', gateway: 'running', alias: '' }
    expect(await first).toEqual([expected])
    expect(await second).toEqual([expected])

    vi.setSystemTime(Date.now() + 3500)
    expect(await listProfiles()).toEqual([expected])
    vi.setSystemTime(Date.now() + 4500)
    expect(await listProfiles()).toEqual([expected])
    expect(execFile).toHaveBeenCalledTimes(2)
    complete[1](null, { stdout: ' Profile  Model  Gateway  Alias\n' + row.replace('claude', 'updated') })

    await mkdir(join(root, 'profiles', 'sales'), { recursive: true })
    const afterCreate = listProfiles()
    expect(execFile).toHaveBeenCalledTimes(3)
    complete[2](null, { stdout: ' Profile  Model  Gateway  Alias\n' + row + ' sales     claude    stopped    sales\n' })
    expect(await afterCreate).toEqual([expected, { name: 'sales', active: false, model: 'claude', gateway: 'stopped', alias: 'sales' }])

    vi.stubEnv('HERMES_GATEWAY_HOST', 'hermes-agent')
    const { list } = await import('../../packages/server/src/controllers/hermes/profiles')
    const ctx = { state: {}, body: undefined } as Context
    await list(ctx)
    expect(ctx.body).toMatchObject({ profiles: [
      { name: 'default', gateway: 'stopped' }, { name: 'sales', gateway: 'running' },
    ] })
  } finally {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
