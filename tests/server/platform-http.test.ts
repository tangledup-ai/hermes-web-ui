import { once } from 'node:events'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { TLSSocket } from 'node:tls'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

vi.mock('../../packages/server/src/routes/hermes/proxy-handler', () => ({
  proxy: (ctx: { body: unknown }) => { ctx.body = { handledBy: 'gateway' } },
}))

it('keeps health public, gates local and gateway APIs, and scopes the SPA and CORS', { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'quant-http-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(root, 'state'))
  vi.stubEnv('CORS_ORIGINS', 'https://studio.example, https://second.example')
  const client = join(root, 'client')
  await mkdir(join(client, 'api'), { recursive: true })
  await writeFile(join(client, 'index.html'), '<title>Studio fixture</title>')
  await writeFile(join(client, 'api', 'unknown'), 'reserved namespace')

  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const server = createHttpApp('fixture-token', client).listen(0, '127.0.0.1')
  const noAuthServer = createHttpApp(null, client).listen(0, '127.0.0.1')
  try {
    await Promise.all([once(server, 'listening'), once(noAuthServer, 'listening')])
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    const base = `http://127.0.0.1:${address.port}`
    const headers = { authorization: 'Bearer fixture-token' }

    const noAuthAddress = noAuthServer.address()
    if (!noAuthAddress || typeof noAuthAddress === 'string') throw new Error('Missing test listener')
    const setup = await fetch(`http://127.0.0.1:${noAuthAddress.port}/api/auth/setup`, { method: 'POST' })
    expect(setup.status).toBe(403)
    expect(await setup.json()).toEqual({ error: 'Initial account setup requires a deployment token' })
    const weakSetup = await fetch(`${base}/api/auth/setup`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'first-owner', password: '12345678' }),
    })
    expect(weakSetup.status).toBe(400)
    expect(await weakSetup.json()).toEqual({ error: 'Choose a stronger password' })

    const live = await fetch(`${base}/livez`, { headers: { origin: 'https://second.example' } })
    expect(live.status).toBe(200)
    expect(live.headers.get('access-control-allow-origin')).toBe('https://second.example')
    expect(await live.json()).toEqual({ status: 'ok' })

    const foreignOrigin = await fetch(`${base}/livez`, { headers: { origin: 'https://unlisted.example' } })
    expect(foreignOrigin.headers.get('access-control-allow-origin')).toBeNull()
    await foreignOrigin.body?.cancel()

    const unauthenticated = await fetch(`${base}/api/hermes/tts`, { method: 'POST' })
    expect(unauthenticated.status).toBe(401)
    expect(await unauthenticated.json()).toEqual({ error: 'Unauthorized' })

    const local = await fetch(`${base}/api/hermes/tts`, { method: 'POST', headers })
    expect(local.status).toBe(400)
    expect(await local.json()).toHaveProperty('error')

    const gateway = await fetch(`${base}/api/hermes/unmatched`, { headers })
    expect(await gateway.json()).toEqual({ handledBy: 'gateway' })

    const unknownApi = await fetch(`${base}/api/unknown`, { headers })
    expect(unknownApi.status).toBe(404)
    expect(await unknownApi.text()).not.toContain('reserved namespace')

    const spa = await fetch(`${base}/settings`)
    expect(await spa.text()).toContain('Studio fixture')
    expect((await fetch(`${base}/settings`, { method: 'POST' })).status).toBe(404)

    const { canonicalPathForLegacy } = await import('../../packages/server/src/modules/studio/middleware/legacy-paths')
    expect(canonicalPathForLegacy('/api/hermes/sessions/count')).toBe('/api/studio/sessions/count')
    expect(canonicalPathForLegacy('/api/hermes/profiles')).toBeUndefined()
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await new Promise<void>((resolve, reject) => noAuthServer.close(error => error ? reject(error) : resolve()))
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('applies the realtime origin rules to direct TLS and native requests', async () => {
  vi.resetModules()
  vi.stubEnv('CORS_ORIGINS', '')
  const { acceptsRealtimeOrigin, realtimeRequestUrl } = await import('../../packages/server/src/modules/studio/middleware/client-origin')
  const socket = new TLSSocket(new Socket())
  try {
    const req = new IncomingMessage(socket)
    expect(acceptsRealtimeOrigin(req)).toBe(true)
    req.headers.origin = 'https://studio.example'
    expect(acceptsRealtimeOrigin(req)).toBe(false)
    req.headers.host = 'studio.example'
    expect(acceptsRealtimeOrigin(req)).toBe(true)
    req.headers.origin = 'http://studio.example'
    expect(acceptsRealtimeOrigin(req)).toBe(false)
    expect(realtimeRequestUrl(req)).toBeNull()
    req.url = '/api/hermes/terminal?mode=interactive'
    expect(realtimeRequestUrl(req)?.pathname).toBe('/api/hermes/terminal')
    req.url = 'http://studio.example/api/hermes/terminal'
    expect(realtimeRequestUrl(req)).toBeNull()
  } finally {
    socket.destroy()
    vi.unstubAllEnvs()
  }
})

it('requires a valid token on the chat namespace when AUTH_DISABLED is false', { timeout: 15000 }, async () => {
  vi.resetModules()
  const root = await mkdtemp(join(tmpdir(), 'quant-chat-auth-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', root)
  vi.stubEnv('AUTH_DISABLED', 'false')
  vi.stubEnv('AUTH_TOKEN', 'fixture-token')
  vi.stubEnv('CORS_ORIGINS', 'https://approved.example')
  const { createServer } = await import('node:http')
  const { io } = await import('socket.io-client')
  const { ChatRunSocket } = await import('../../packages/server/src/services/hermes/chat-run-socket')
  const { GroupChatServer } = await import('../../packages/server/src/services/hermes/group-chat')
  const { initAllStores } = await import('../../packages/server/src/db/hermes/init')
  const { closeDb } = await import('../../packages/server/src/db')
  initAllStores()
  const http = createServer()
  const socketServer = new GroupChatServer(http).getIO()
  const chat = new ChatRunSocket(socketServer, null)
  chat.init()
  try {
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    const address = http.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    const base = `http://127.0.0.1:${address.port}`
    const namespace = `${base}/chat-run`
    const browserPolling = (origin: string) => fetch(`${base}/socket.io/?EIO=4&transport=polling`, { headers: { origin } })
    const sameOrigin = await browserPolling(base)
    expect(sameOrigin.status).toBe(200)
    await sameOrigin.body?.cancel()
    const approved = await browserPolling('https://approved.example')
    expect(approved.headers.get('access-control-allow-origin')).toBe('https://approved.example')
    expect(approved.status).toBe(200)
    await approved.body?.cancel()
    const foreign = await browserPolling('https://other.example')
    expect(foreign.status).toBe(403)
    await foreign.body?.cancel()

    const foreignSocket = io(namespace, {
      forceNew: true, reconnection: false, transports: ['websocket'],
      auth: { token: 'fixture-token' }, extraHeaders: { Origin: 'https://other.example' },
    })
    try {
      await expect(new Promise((resolve, reject) => {
        foreignSocket.once('connect_error', resolve)
        foreignSocket.once('connect', () => reject(new Error('Accepted an unlisted browser origin')))
      })).resolves.toHaveProperty('message', 'websocket error')
    } finally {
      foreignSocket.disconnect()
    }
    const noToken = io(namespace, { forceNew: true, reconnection: false })
    try {
      await expect(new Promise((resolve, reject) => {
        noToken.once('connect_error', resolve)
        noToken.once('connect', () => reject(new Error('Accepted an unauthenticated connection')))
      })).resolves.toHaveProperty('message', 'Authentication failed')
    } finally {
      noToken.disconnect()
    }

    const authorized = io(namespace, { forceNew: true, reconnection: false, auth: { token: 'fixture-token' } })
    try {
      await new Promise<void>((resolve, reject) => {
        authorized.once('connect', resolve)
        authorized.once('connect_error', reject)
      })
      expect(authorized.connected).toBe(true)
    } finally {
      authorized.disconnect()
    }
  } finally {
    chat.close()
    await socketServer.close()
    closeDb()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
