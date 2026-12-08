import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

it('uses the health endpoint for an externally managed gateway and preserves its config', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quant-remote-gateway-'))
  vi.stubEnv('HERMES_HOME', root)
  vi.stubEnv('HERMES_WEB_UI_HOME', join(root, 'studio'))
  vi.stubEnv('HERMES_BIN', join(root, 'no-local-cli'))
  vi.stubEnv('HERMES_GATEWAY_HOST', 'hermes-agent')
  vi.stubEnv('API_SERVER_PORT', '8651')
  vi.stubEnv('API_SERVER_KEY', 'gateway-fixture-key')
  const releaseHealthBody = vi.fn()
  const fetchMock = vi.fn(async () => new Response(new ReadableStream({ cancel: releaseHealthBody }), { status: 200 }))
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  vi.stubGlobal('fetch', fetchMock)
  vi.resetModules()

  try {
    const file = join(root, 'config.yaml')
    const settings = 'platforms:\n  api_server:\n    enabled: true\n    cors_origins: [https://studio.example]\n    extra:\n      host: 0.0.0.0\n'
    await writeFile(file, settings)
    const { GatewayManager } = await import('../../packages/server/src/services/hermes/gateway-manager')
    const manager = new GatewayManager('default')

    expect(await manager.detectStatus('default')).toEqual({
      profile: 'default', host: 'hermes-agent', port: 8651, url: 'http://hermes-agent:8651', running: true,
    })
    expect(fetchMock).toHaveBeenCalledWith('http://hermes-agent:8651/health', expect.any(Object))
    expect(timeout).toHaveBeenCalledWith(5000)
    expect(releaseHealthBody).toHaveBeenCalledOnce()
    expect(manager.getApiKey()).toBe('gateway-fixture-key')
    await manager.startAll()
    await expect(manager.start('default')).resolves.toHaveProperty('running', true)
    await expect(manager.stop('default')).rejects.toThrow('Remote gateway is managed by its deployment')

    fetchMock.mockImplementation(async () => new Response(null, { status: 503 }))
    await expect(manager.start('default')).rejects.toThrow('Remote gateway is managed by its deployment')
    expect(await readFile(file, 'utf8')).toBe(settings)
  } finally {
    timeout.mockRestore()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})


it('reads both nested and legacy API server addresses for assigned Profiles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quant-profile-gateway-'))
  vi.stubEnv('HERMES_HOME', root)
  vi.stubEnv('HERMES_WEB_UI_HOME', join(root, 'studio'))
  vi.stubEnv('HERMES_GATEWAY_HOST', '')
  vi.resetModules()
  try {
    await mkdir(join(root, 'profiles', 'operations'), { recursive: true })
    await writeFile(join(root, 'config.yaml'), 'gateway:\n  api_server:\n    host: 127.0.0.1\n    port: 18543\n')
    await writeFile(join(root, 'profiles', 'operations', 'config.yaml'),
      'platforms:\n  api_server:\n    enabled: true\n    extra:\n      host: 127.0.0.2\n      port: 18544\n')
    const { GatewayManager } = await import('../../packages/server/src/services/hermes/gateway-manager')
    const manager = new GatewayManager('default')
    expect(manager.getUpstream('default')).toBe('http://127.0.0.1:18543')
    expect(manager.getUpstream('operations')).toBe('http://127.0.0.2:18544')
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
