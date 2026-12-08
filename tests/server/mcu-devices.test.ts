import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

it('persists the MCU registry and confines every operation to its login account', async () => {
  const home = await mkdtemp(join(tmpdir(), 'quant-mcu-registry-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const database = await import('../../packages/server/src/db')
  const { closeDb } = database
  const { listMcuDevices } = await import('../../packages/server/src/modules/studio/repositories/mcu-devices')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const newUser = (username: string) => issueLoginSession(createAccount({
    username, salt: 'fixture', password_hash: 'fixture', created_at: Date.now(),
  }, 'admin', 'active', ['default'], 'default'))
  const server = createHttpApp('fixture-service', home).listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/mcu-devices`
    const bootstrap = () => fetch(url, { headers: { Authorization: 'Bearer fixture-service' } })
    expect((await bootstrap()).status).toBe(401)
    const first = (await newUser('device-owner'))!
    const second = (await newUser('other-owner'))!
    function send(method = 'GET', suffix = '', token = first, body?: unknown) {
      return fetch(url + suffix, { method, headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      }, body: body === undefined ? undefined : JSON.stringify(body) })
    }
    expect((await bootstrap()).status).toBe(401)
    const input = { name: '台架设备', device_code: 'MCU-01' }
    expect((await send('POST', '', first, { ...input, device_code: '' })).status).toBe(400)
    const response = await send('POST', '', first, input)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const { devices: [device] } = await response.json()
    expect(device).toMatchObject({ ...input, id: expect.any(Number), is_official: false })
    expect(await (await send('POST', '', first, input)).json()).toEqual({ devices: [device] })
    expect(await (await send('GET', '', second)).json()).toEqual({ devices: [] })
    const item = '/' + device.id
    expect((await send('POST', item + '/remote-connect')).status).toBe(503)
    expect((await send('PATCH', item, second, { name: 'outside owner' })).status).toBe(404)
    expect((await send('PATCH', item, first, { name: 'x'.repeat(129) })).status).toBe(400)
    expect(await (await send('DELETE', item, second)).json()).toEqual({ devices: [] })
    expect((await send('PATCH', '/01', first, { name: 'bad ID' })).status).toBe(400)
    expect(await (await send('PATCH', item, first, { name: '会议室' })).json())
      .toEqual({ devices: [{ ...device, name: '会议室' }] })
    closeDb()
    expect(await (await send()).json()).toEqual({ devices: [{ ...device, name: '会议室' }] })
    expect(await (await send('DELETE', item)).json()).toEqual({ devices: [] })
    expect(await (await send('DELETE', item)).json()).toEqual({ devices: [] })
    const db = vi.spyOn(database, 'getDb').mockReturnValueOnce(null)
    try {
      expect(() => listMcuDevices(1)).toThrow('requires SQLite')
    } finally {
      db.mockRestore()
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    closeDb()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
