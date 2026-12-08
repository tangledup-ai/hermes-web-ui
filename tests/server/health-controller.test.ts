import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

function readRootPackage() {
  return JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf-8')) as {
    name: string
    version: string
  }
}

async function loadHealthControllerWithoutInjectedVersion() {
  vi.resetModules()
  delete (globalThis as any).__APP_VERSION__

  vi.doMock('../../packages/server/src/services/hermes/hermes-cli', () => ({
    getVersion: vi.fn().mockResolvedValue('Hermes Agent v0.11.0\n'),
  }))

  vi.doMock('../../packages/server/src/services/gateway-bootstrap', () => ({
    getGatewayManagerInstance: vi.fn(() => ({
      getUpstream: () => 'http://127.0.0.1:9999',
    })),
  }))

  return import('../../packages/server/src/controllers/health')
}

async function loadHealthControllerWithInjectedVersion(version: string) {
  vi.resetModules()
  ;(globalThis as any).__APP_VERSION__ = version

  vi.doMock('../../packages/server/src/services/hermes/hermes-cli', () => ({
    getVersion: vi.fn().mockResolvedValue('Hermes Agent v0.11.0\n'),
  }))

  vi.doMock('../../packages/server/src/services/gateway-bootstrap', () => ({
    getGatewayManagerInstance: vi.fn(() => ({
      getUpstream: () => 'http://127.0.0.1:9999',
    })),
  }))

  return import('../../packages/server/src/controllers/health')
}

function createMockCtx() {
  return {
    body: null as any,
  }
}

describe('health controller version metadata', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.doUnmock('fs')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.resetModules()
    ;(globalThis as any).__APP_VERSION__ = 'test'
  })

  it('reads the root package version in ts-node/dev mode instead of falling back to 0.0.0', async () => {
    const pkg = readRootPackage()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))

    const { healthCheck } = await loadHealthControllerWithoutInjectedVersion()
    const ctx = createMockCtx()

    await healthCheck(ctx)

    expect(ctx.body.webui_version).toBe(pkg.version)
    expect(ctx.body.webui_version).not.toBe('0.0.0')
  })

  it('uses the injected build version when available', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))

    const { healthCheck } = await loadHealthControllerWithInjectedVersion('9.9.9-test')
    const ctx = createMockCtx()

    await healthCheck(ctx)

    expect(ctx.body.webui_version).toBe('9.9.9-test')
  })

  it('shares a cold version lookup while checking gateway health on every request', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const gateway = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', gateway)
    const { healthCheck } = await loadHealthControllerWithoutInjectedVersion()
    const { getVersion } = await import('../../packages/server/src/services/hermes/hermes-cli')
    const version = vi.mocked(getVersion)
    const pending = Promise.withResolvers<string>()
    version.mockReturnValueOnce(pending.promise)
    const first = createMockCtx()
    const second = createMockCtx()
    const firstCheck = healthCheck(first)
    const secondCheck = healthCheck(second)

    expect(version).toHaveBeenCalledTimes(1)
    expect(gateway).toHaveBeenCalledTimes(2)
    pending.resolve('Hermes Agent 1.2.3\n')
    await Promise.all([firstCheck, secondCheck])
    expect(first.body).toMatchObject({ version: '1.2.3', gateway: 'running' })
    expect(second.body).toEqual(first.body)

    now.mockReturnValue(60_999)
    gateway.mockResolvedValueOnce({ ok: false })
    await healthCheck(first)
    expect(first.body).toMatchObject({ version: '1.2.3', gateway: 'stopped' })
    expect(version).toHaveBeenCalledTimes(1)

    now.mockReturnValue(61_000)
    await healthCheck(first)
    expect(first.body.version).toBe('v0.11.0')
    expect(version).toHaveBeenCalledTimes(2)
  })

  it('reports an unavailable gateway and retries a failed version lookup after five seconds', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const gateway = vi.fn().mockRejectedValueOnce(new Error('gateway unavailable')).mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', gateway)
    const { healthCheck } = await loadHealthControllerWithoutInjectedVersion()
    const { getVersion } = await import('../../packages/server/src/services/hermes/hermes-cli')
    const { getGatewayManagerInstance } = await import('../../packages/server/src/services/gateway-bootstrap')
    vi.mocked(getVersion).mockResolvedValueOnce('')
    vi.mocked(getGatewayManagerInstance).mockReturnValueOnce(null)
    const ctx = createMockCtx()

    await healthCheck(ctx)
    expect(ctx.body).toMatchObject({ version: '', status: 'error', gateway: 'stopped' })
    expect(gateway).not.toHaveBeenCalled()

    now.mockReturnValue(5_999)
    await healthCheck(ctx)
    expect(ctx.body).toMatchObject({ version: '', status: 'error', gateway: 'stopped' })
    expect(getVersion).toHaveBeenCalledTimes(1)

    now.mockReturnValue(6_000)
    await healthCheck(ctx)
    expect(ctx.body).toMatchObject({ version: 'v0.11.0', status: 'ok', gateway: 'running' })
    expect(getVersion).toHaveBeenCalledTimes(2)
  })

  it('warms the CLI version and uses the registry fallback when package metadata is absent', async () => {
    vi.useFakeTimers()
    vi.doMock('fs', () => ({ existsSync: () => false, readFileSync: vi.fn() }))
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ version: '99.99.99' }) })
      .mockResolvedValue({ ok: false })
    vi.stubGlobal('fetch', fetchMock)
    const { healthCheck, startVersionCheck } = await loadHealthControllerWithoutInjectedVersion()
    const { getVersion } = await import('../../packages/server/src/services/hermes/hermes-cli')

    startVersionCheck()
    expect(getVersion).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://registry.npmjs.org/hermes-web-ui/latest',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    const ctx = createMockCtx()
    await healthCheck(ctx)
    expect(ctx.body).toMatchObject({ webui_version: '', webui_latest: '99.99.99', webui_update_available: false })
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('checks npm latest using the root package name', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const pkg = readRootPackage()
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ version: '99.99.99' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const { checkLatestVersion, healthCheck } = await loadHealthControllerWithoutInjectedVersion()

    await checkLatestVersion()

    expect(fetchMock).toHaveBeenCalledWith(
      `https://registry.npmjs.org/${pkg.name}/latest`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    const ctx = createMockCtx()
    await healthCheck(ctx)

    expect(ctx.body.webui_latest).toBe('99.99.99')
    expect(ctx.body.webui_update_available).toBe(true)
  })

  it('does not throw when latest-version lookup fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))

    const { checkLatestVersion } = await loadHealthControllerWithoutInjectedVersion()

    await expect(checkLatestVersion()).resolves.toBeUndefined()
  })
})
