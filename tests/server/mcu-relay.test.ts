import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Server } from 'socket.io'
import type { Socket } from 'socket.io'
import { expect, it, vi } from 'vitest'

it('binds and revokes real outbound Relay sockets by Studio account and device', async () => {
  const home = await mkdtemp(join(tmpdir(), 'quant-mcu-relay-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { McuRelay } = await import('../../packages/server/src/modules/studio/services/mcu-relay')
  const { closeDb, getStoragePath } = await import('../../packages/server/src/db')
  expect(getStoragePath()).toBe(join(home, 'studio', 'hermes-web-ui.db'))
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { authenticateLoginToken, issueLoginSession, revokeLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const user = (username: string) => createAccount({
    username, salt: 'fixture', password_hash: 'fixture', created_at: Date.now(),
  }, 'admin', 'active', ['default'], 'default')
  const owner = user('relay-owner')
  const outsider = user('relay-outsider')
  const [token, backup, otherToken] = await Promise.all([issueLoginSession(owner), issueLoginSession(owner), issueLoginSession(outsider)])

  const checks: Array<{ path: string | undefined; authorization: string | undefined }> = []
  let checkStatus = 200
  let holdVerification = false
  const upstream = createServer((req, res) => {
    checks.push({ path: req.url, authorization: req.headers.authorization })
    if (holdVerification) return
    res.writeHead(checkStatus, { Location: '/unexpected-redirect' }).end()
  }).listen(0, '127.0.0.1')
  const io = new Server(upstream)
  const peers: Socket[] = []
  const namespace = io.of('/global-agent')
  let acceptHandshake = true
  namespace.use((_socket, next) => next(acceptHandshake ? undefined : new Error('fixture rejected')))
  namespace.on('connection', socket => peers.push(socket))
  await once(upstream, 'listening')
  const origin = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`
  const relay = new McuRelay(origin, new Map([['MCU-01', { userId: owner.id, token: 'fixture-relay-only' }]]))
  const app = createHttpApp('fixture-service', home, undefined, undefined, undefined, undefined, relay)
  const server = app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const path = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/mcu-devices`
    const request = (suffix: string, method: string, bearer = token, body?: object) => fetch(path + suffix, {
      method, headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    const add = async (bearer = token, code = 'MCU-01') => {
      const response = await request('', 'POST', bearer, { name: '台架', device_code: code })
      expect(response.status).toBe(200)
      return (await response.json()).devices[0]
    }
    const device = await add()
    const other = await add(otherToken)
    const unbound = await add(token, 'unbound')
    const connect = '/' + device.id + '/remote-connect'
    const disconnect = '/' + device.id + '/remote-disconnect'
    expect(device).toMatchObject({ is_official: true, lan_connected: false, remote_connected: false })
    expect(other).toMatchObject({ is_official: false, remote_connected: false })
    expect((await request(connect, 'POST', 'fixture-service')).status).toBe(401)
    expect((await request('/zero/remote-connect', 'POST')).status).toBe(400)
    expect((await request(connect, 'POST', otherToken)).status).toBe(404)
    expect((await request(disconnect, 'POST', otherToken)).status).toBe(404)
    expect((await request('/' + unbound.id + '/remote-connect', 'POST')).status).toBe(403)
    expect(checks).toEqual([])

    checkStatus = 404
    expect((await request(connect, 'POST')).status).toBe(403)
    checkStatus = 500
    expect((await request(connect, 'POST')).status).toBe(502)
    checkStatus = 302
    expect((await request(connect, 'POST')).status).toBe(502)
    expect(checks.every(check => check.path === '/global-agent/device/MCU-01' && !check.authorization)).toBe(true)
    checkStatus = 200
    acceptHandshake = false
    expect((await request(connect, 'POST')).status).toBe(502)
    acceptHandshake = true
    const [first, repeat] = await Promise.all([request(connect, 'POST'), request(connect, 'POST')])
    expect(first.status).toBe(200)
    expect(repeat.status).toBe(200)
    expect(await first.json()).toMatchObject({ device: { id: device.id, remote_connected: true } })
    expect(peers).toHaveLength(1)
    expect(peers[0].handshake.auth).toMatchObject({ token: 'fixture-relay-only', deviceCode: 'MCU-01', role: 'hermes-studio' })
    expect(peers[0].handshake.auth).not.toHaveProperty('apiToken')
    const listed = await (await request('', 'GET', otherToken)).json()
    expect(listed.devices).toEqual([other])
    peers[0].emit('relay.replaced')
    await vi.waitFor(() => expect(peers[0].connected).toBe(false))
    expect(relay.connected(owner.id, 'MCU-01')).toBe(false)

    holdVerification = true
    const previousChecks = checks.length
    const pending = request(connect, 'POST')
    await vi.waitFor(() => expect(checks).toHaveLength(previousChecks + 1))
    const cancel = await request(disconnect, 'POST')
    expect(await cancel.json()).toMatchObject({ device: { remote_connected: false } })
    expect((await pending).status).toBe(409)
    holdVerification = false

    expect((await request(connect, 'POST')).status).toBe(200)
    expect(await (await request(disconnect, 'POST')).json()).toMatchObject({ device: { remote_connected: false } })
    await vi.waitFor(() => expect(peers[1].connected).toBe(false))
    expect((await request(connect, 'POST')).status).toBe(200)
    expect((await request('/' + device.id, 'DELETE')).status).toBe(200)
    await vi.waitFor(() => expect(peers[2].connected).toBe(false))

    const fresh = await add()
    expect((await request('/' + fresh.id + '/remote-connect', 'POST')).status).toBe(200)
    revokeLoginSession((await authenticateLoginToken(token!))!)
    await vi.waitFor(() => expect(peers[3].connected).toBe(false))
    const after = await (await request('', 'GET', backup)).json()
    expect(after.devices.find((item: { id: number }) => item.id === fresh.id)).toMatchObject({ remote_connected: false })
    expect((await request('/' + fresh.id + '/remote-connect', 'POST', backup)).status).toBe(200)
    peers[4].disconnect(true)
    await vi.waitFor(() => expect(relay.connected(owner.id, 'MCU-01')).toBe(false))
    expect((await request('/' + fresh.id + '/remote-connect', 'POST', backup)).status).toBe(200)
    relay.close()
    await vi.waitFor(() => expect(peers[5].connected).toBe(false))
  } finally {
    relay.close()
    await Promise.all([io.close(), new Promise<void>(resolve => server.close(() => resolve()))])
    closeDb()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
}, 15_000)

it('loads only explicitly bound devices from a configured HTTPS origin', async () => {
  const { McuRelay } = await import('../../packages/server/src/modules/studio/services/mcu-relay')
  try {
    vi.stubEnv('QUANT_MCU_RELAY_ORIGIN', '')
    expect(McuRelay.fromEnvironment().eligible(1, 'fixture')).toBe(false)
    vi.stubEnv('QUANT_MCU_RELAY_ORIGIN', 'http://relay.example')
    expect(() => McuRelay.fromEnvironment()).toThrow('HTTPS origin')
    vi.stubEnv('QUANT_MCU_RELAY_ORIGIN', 'https://relay.example')
    vi.stubEnv('QUANT_MCU_RELAY_BINDINGS', '{')
    expect(() => McuRelay.fromEnvironment()).toThrow('Invalid QUANT_MCU_RELAY_BINDINGS')
    vi.stubEnv('QUANT_MCU_RELAY_BINDINGS', '[]')
    expect(() => McuRelay.fromEnvironment()).toThrow('Invalid QUANT_MCU_RELAY_BINDINGS')
    vi.stubEnv('QUANT_MCU_RELAY_BINDINGS', '{"fixture":{"userId":0,"token":"fixture"}}')
    expect(() => McuRelay.fromEnvironment()).toThrow('Invalid QUANT_MCU_RELAY_BINDINGS entry')
    vi.stubEnv('QUANT_MCU_RELAY_BINDINGS', '{"fixture":{"userId":1,"token":"fixture"}}')
    expect(McuRelay.fromEnvironment().eligible(1, 'fixture')).toBe(true)
  } finally {
    vi.unstubAllEnvs()
  }
})
