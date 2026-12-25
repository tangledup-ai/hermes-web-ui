import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { Server } from 'socket.io'
import type { Socket } from 'socket.io'
import { expect, it, vi } from 'vitest'

function hadpFrame(): { data: string; bytes: number; crc32: number } {
  const header = Buffer.alloc(20)
  header.write('HADP', 0, 'ascii')
  header[4] = 1
  header[5] = 1
  header.writeUInt32LE(16_000, 8)
  header.writeUInt32LE(320, 12)
  header.writeInt16LE(0, 16)
  header[18] = 0
  const encoded = Buffer.concat([header, Buffer.alloc(Math.ceil((320 - 1) / 2))])
  return { data: encoded.toString('base64'), bytes: encoded.length, crc32: crc32(encoded) }
}

it('authenticates via Relay http.request, runs remote voice turns, and cancels in-flight uploads on revoke', async () => {
  const home = await mkdtemp(join(tmpdir(), 'quant-mcu-relay-voice-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { closeDb } = await import('../../packages/server/src/db')
  const { initLoginLimiter } = await import('../../packages/server/src/services/login-limiter')
  const { buildCredentials } = await import('../../packages/server/src/services/credentials')
  const { verifyAccountCredentials } = await import('../../packages/server/src/controllers/auth')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { authenticateLoginToken, issueLoginSession, revokeLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const { McuRelay } = await import('../../packages/server/src/modules/studio/services/mcu-relay')
  const { McuTurns } = await import('../../packages/server/src/modules/speech/mcu-turns')
  await initLoginLimiter()

  const ownerCreds = await buildCredentials('relay-voice-owner', 'CorrectHorseBattery1!')
  const otherCreds = await buildCredentials('relay-voice-other', 'CorrectHorseBattery2!')
  const owner = createAccount({ ...ownerCreds, created_at: Date.now() }, 'admin', 'active', ['default'], 'default')
  const other = createAccount({ ...otherCreds, created_at: Date.now() }, 'admin', 'active', ['default'], 'default')
  const ownerSession = (await issueLoginSession(owner))!
  const backupSession = (await issueLoginSession(owner))!

  let uploadMode: 'ok' | 'fail' | 'hold' = 'ok'
  let uploadAborted = false
  let uploadStarted = false
  const uploads: Array<{ auth: string | undefined; deviceCode: string | string[] | undefined; bytes: number }> = []
  const upstream = createServer((req, res) => {
    if (req.url === '/global-agent/device/MCU-VOICE-01') {
      res.writeHead(200).end()
      return
    }
    if (req.url === '/global-agent/audio') {
      const chunks: Buffer[] = []
      uploadStarted = true
      req.on('aborted', () => { uploadAborted = true })
      res.on('close', () => { if (!res.writableEnded) uploadAborted = true })
      req.on('data', chunk => chunks.push(chunk))
      req.on('end', () => {
        if (uploadMode === 'hold') return
        const body = Buffer.concat(chunks)
        uploads.push({ auth: req.headers.authorization, deviceCode: req.headers['x-device-code'], bytes: body.length })
        if (uploadMode === 'fail') {
          res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'upload failed' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, path: '/global-agent/audio/clip-1.wav' }))
      })
      return
    }
    res.writeHead(404).end()
  }).listen(0, '127.0.0.1')

  const io = new Server(upstream)
  const peers: Socket[] = []
  const relayEvents: Array<{ name: string; payload: any }> = []
  io.of('/global-agent').on('connection', socket => {
    peers.push(socket)
    socket.onAny((name, payload) => { relayEvents.push({ name, payload }) })
  })
  await once(upstream, 'listening')
  const origin = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`

  const backend = {
    recognize: vi.fn(async () => 'Hello device'),
    reply: vi.fn(async () => 'Hello from Hermes'),
    speak: vi.fn(async () => Buffer.from('RIFF-fixture-wav')),
  }
  const turns = new McuTurns(backend)
  const relay = new McuRelay(origin, new Map([['MCU-VOICE-01', { userId: owner.id, token: 'relay-secret' }]]), turns, verifyAccountCredentials)
  const app = createHttpApp('fixture-service', home, turns, undefined, undefined, undefined, relay)
  const server = app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const api = (suffix: string, method: string, bearer: string, body?: object) => fetch(`${base}/api/mcu-devices${suffix}`, {
      method, headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })

    const added = await (await api('', 'POST', ownerSession, { name: 'Voice Box', device_code: 'MCU-VOICE-01' })).json()
    const deviceId = added.devices[0].id as number
    expect((await api(`/${deviceId}/remote-connect`, 'POST', ownerSession)).status).toBe(200)
    await vi.waitFor(() => expect(peers).toHaveLength(1))

    // Cross-origin audioUpload URL is ignored; same-origin relative path is accepted
    peers[0].emit('mcu.auth.ok', { audioUpload: { token: 'upload-secret', url: 'https://evil.example/upload' } })
    peers[0].emit('mcu.auth.ok', { audioUpload: { token: 'upload-secret', url: '/global-agent/audio' } })

    const relayHttp = (req: object) => new Promise<any>(resolve => peers[0].emit('http.request', req, resolve))
    expect((await relayHttp({ id: '1', method: 'GET', path: '/api/auth/mcu-login' })).status).toBe(405)
    expect((await relayHttp({ id: '2', method: 'POST', path: '/api/hermes/sessions', body: {} })).status).toBe(403)
    expect((await relayHttp({ id: '3', method: 'POST', path: '/api/auth/mcu-login', body: 'x'.repeat(20_000) })).status).toBe(413)
    expect((await relayHttp({
      id: '4', method: 'POST', path: '/api/auth/mcu-login',
      body: { account: owner.username, password: 'CorrectHorseBattery1!', device_code: 'OTHER' },
    })).status).toBe(403)
    expect((await relayHttp({
      id: '5', method: 'POST', path: '/api/auth/mcu-login',
      body: { account: other.username, password: 'CorrectHorseBattery2!', device_code: 'MCU-VOICE-01' },
    })).status).toBe(403)
    expect((await relayHttp({
      id: '6', method: 'POST', path: '/api/auth/mcu-login',
      body: { account: owner.username, password: 'wrong-password', device_code: 'MCU-VOICE-01' },
    })).status).toBe(401)

    const loginRes = await relayHttp({
      id: '7', method: 'POST', path: '/api/auth/mcu-login',
      body: { id: 'esp-01', account: owner.username, password: 'CorrectHorseBattery1!', device_code: 'MCU-VOICE-01' },
    })
    expect(loginRes.status).toBe(200)
    const loginBody = JSON.parse(loginRes.body) as { token: string; relay: { remote: boolean; device_code: string } }
    expect(loginBody.relay).toMatchObject({ remote: true, device_code: 'MCU-VOICE-01' })
    // Studio JWT session token stays local: voice token must not verify as a Studio login token
    expect(await authenticateLoginToken(loginBody.token)).toBeNull()

    // Remote peer must be excluded from lan_connected and local HTTP voice-turn
    peers[0].emit('mcu.ready', { apiToken: loginBody.token, deviceConnected: true })
    await vi.waitFor(async () => {
      const list = await (await api('', 'GET', ownerSession)).json()
      expect(list.devices[0]).toMatchObject({ lan_connected: false, remote_connected: true })
    })
    const { pcmWave } = await import('../../packages/server/src/modules/speech/audio')
    const { authenticateLoginToken: decodeSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
    const ownerIdentity = (await decodeSession(ownerSession))!
    expect(() => turns.acceptHttp(ownerIdentity.sessionId, 'default', 'MCU-VOICE-01', pcmWave(Buffer.alloc(3200)), 'http-1', false))
      .toThrow('MCU voice destination is unavailable or ambiguous')

    // Invalid voice token triggers auth.invalid
    const invalidCountBefore = relayEvents.filter(e => e.name === 'auth.invalid').length
    peers[0].emit('voice.stream.start', { apiToken: 'wrong-token', interactionId: 'bad-1' })
    await vi.waitFor(() => expect(relayEvents.filter(e => e.name === 'auth.invalid').length).toBe(invalidCountBefore + 1))

    // Valid remote voice round-trip + Relay audio upload + audio.done
    const frame = hadpFrame()
    const streamOpts = {
      apiToken: loginBody.token, interactionId: 'turn-1',
      mimeType: 'audio/x-ima-adpcm', frameFormat: 'hadp-chunk-v1', sampleRate: 16_000, channels: 1, bitsPerSample: 16,
    }
    peers[0].emit('voice.stream.start', streamOpts)
    peers[0].emit('voice.stream.chunk', { apiToken: loginBody.token, interactionId: 'turn-1', seq: 0, offset: 0, ...frame })
    peers[0].emit('voice.stream.end', { apiToken: loginBody.token, interactionId: 'turn-1', bytes: frame.bytes })
    await vi.waitFor(() => expect(relayEvents.some(e => e.name === 'audio.enqueue' && e.payload.interactionId === 'turn-1')).toBe(true))
    const enqueued = relayEvents.find(e => e.name === 'audio.enqueue' && e.payload.interactionId === 'turn-1')!
    expect(enqueued.payload.url).toBe(`${origin}/global-agent/audio/clip-1.wav`)
    expect(uploads[0]).toMatchObject({ auth: 'Bearer upload-secret', deviceCode: 'MCU-VOICE-01' })

    peers[0].emit('audio.done', { apiToken: loginBody.token, interactionId: 'turn-1', segmentId: enqueued.payload.segmentId })
    await vi.waitFor(() => expect(relayEvents.some(e =>
      e.name === 'interaction.status' && e.payload.interactionId === 'turn-1' && e.payload.status === 'completed')).toBe(true))

    // Upload failure cleans up turn & releases playback audio
    uploadMode = 'fail'
    peers[0].emit('voice.stream.start', { ...streamOpts, interactionId: 'turn-fail' })
    peers[0].emit('voice.stream.chunk', { apiToken: loginBody.token, interactionId: 'turn-fail', seq: 0, offset: 0, ...frame })
    peers[0].emit('voice.stream.end', { apiToken: loginBody.token, interactionId: 'turn-fail', bytes: frame.bytes })
    await vi.waitFor(() => expect(relayEvents.some(e =>
      e.name === 'interaction.status' && e.payload.interactionId === 'turn-fail' && e.payload.status === 'failed')).toBe(true))
    expect(relayEvents.some(e => e.name === 'audio.enqueue' && e.payload.interactionId === 'turn-fail')).toBe(false)

    // Revoking Studio session aborts in-flight Relay audio upload
    uploadMode = 'hold'
    uploadStarted = false
    peers[0].emit('voice.stream.start', { ...streamOpts, interactionId: 'turn-abort' })
    peers[0].emit('voice.stream.chunk', { apiToken: loginBody.token, interactionId: 'turn-abort', seq: 0, offset: 0, ...frame })
    peers[0].emit('voice.stream.end', { apiToken: loginBody.token, interactionId: 'turn-abort', bytes: frame.bytes })
    await vi.waitFor(() => expect(uploadStarted).toBe(true))
    revokeLoginSession((await authenticateLoginToken(ownerSession))!)
    await vi.waitFor(() => expect(uploadAborted).toBe(true))
    expect(relayEvents.some(e => e.name === 'audio.enqueue' && e.payload.interactionId === 'turn-abort')).toBe(false)

    // Reconnect invalidates old voice token
    uploadMode = 'ok'
    expect((await api(`/${deviceId}/remote-connect`, 'POST', backupSession)).status).toBe(200)
    await vi.waitFor(() => expect(peers).toHaveLength(2))
    const prevInvalid = relayEvents.filter(e => e.name === 'auth.invalid').length
    peers[1].emit('voice.stream.start', { ...streamOpts, interactionId: 'stale-turn' })
    await vi.waitFor(() => expect(relayEvents.filter(e => e.name === 'auth.invalid').length).toBe(prevInvalid + 1))
  } finally {
    relay.close()
    await Promise.all([io.close(), new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => upstream.close(() => resolve()))])
    closeDb()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
}, 15_000)
