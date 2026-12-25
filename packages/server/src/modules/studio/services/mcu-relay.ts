import { randomBytes, timingSafeEqual } from 'node:crypto'
import { io } from 'socket.io-client'
import type { Socket } from 'socket.io-client'
import { SpeechError } from '../../speech/errors'
import { readPromptAudio, promptUrl } from '../../speech/mcu-prompts'
import { mcuInboundEvents } from '../../speech/mcu-turns'
import type { McuEvent, McuPeer, McuTurns } from '../../speech/mcu-turns'
import { accessibleProfiles, currentProfile } from '../middleware/account-auth'
import type { Account } from '../repositories/accounts'
import { currentLoginIdentity, recordLoginActivity, trackRealtimeSession } from './login-sessions'
import type { LoginIdentity } from './login-sessions'

const handshakeTimeout = 4000
const maxRelayHttpBodyBytes = 16 * 1024

export type McuCredentialVerifier = (
  username: unknown,
  password: unknown,
  ip: string,
) => Promise<{ ok: true; account: Account } | { ok: false; status: number; error: string }>

interface RelayBinding {
  userId: number
  token: string
}

interface RelayConnection {
  code: string
  identity: LoginIdentity
  abort: AbortController
  result: Promise<number>
  socket?: Socket
  peer?: McuPeer
  voiceToken?: string
  audioUploadToken?: string
  audioUploadUrl?: string
  untrack?: () => void
}

interface RelayHttpRequest {
  id?: string
  method?: string
  path?: string
  body?: unknown
  bodyBase64?: string
}

interface RelayHttpResponse {
  id?: string
  status: number
  headers: Record<string, string>
  body: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function tokenEquals(provided: unknown, expected: string | undefined): boolean {
  if (typeof provided !== 'string' || !expected) return false
  const trimmed = provided.trim()
  const raw = trimmed.toLowerCase().startsWith('bearer ') ? trimmed.slice(7).trim() : trimmed
  const a = Buffer.from(raw, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function parseRelayHttpBody(request: RelayHttpRequest): { ok: true; body: Record<string, unknown> } | { ok: false; status: number; code: string; message: string } {
  let rawText: string | undefined
  if (typeof request.bodyBase64 === 'string') {
    if (Buffer.byteLength(request.bodyBase64, 'base64') > maxRelayHttpBodyBytes) {
      return { ok: false, status: 413, code: 'payload_too_large', message: 'Relay request body is too large' }
    }
    rawText = Buffer.from(request.bodyBase64, 'base64').toString('utf8')
  } else if (typeof request.body === 'string') {
    if (Buffer.byteLength(request.body, 'utf8') > maxRelayHttpBodyBytes) {
      return { ok: false, status: 413, code: 'payload_too_large', message: 'Relay request body is too large' }
    }
    rawText = request.body
  } else if (isRecord(request.body)) {
    const serialized = JSON.stringify(request.body)
    if (Buffer.byteLength(serialized, 'utf8') > maxRelayHttpBodyBytes) {
      return { ok: false, status: 413, code: 'payload_too_large', message: 'Relay request body is too large' }
    }
    return { ok: true, body: request.body }
  } else {
    return { ok: false, status: 400, code: 'invalid_body', message: 'Relay request body must be a JSON object' }
  }
  try {
    const parsed = JSON.parse(rawText) as unknown
    if (!isRecord(parsed)) return { ok: false, status: 400, code: 'invalid_body', message: 'Relay request body must be a JSON object' }
    return { ok: true, body: parsed }
  } catch {
    return { ok: false, status: 400, code: 'invalid_json', message: 'Relay request body must be valid JSON' }
  }
}

export class McuRelay {
  private readonly connections = new Map<string, RelayConnection>()

  static fromEnvironment(turns?: McuTurns, verifyCredentials?: McuCredentialVerifier): McuRelay {
    const origin = process.env.QUANT_MCU_RELAY_ORIGIN
    if (!origin) return new McuRelay(undefined, new Map(), turns, verifyCredentials)
    const url = URL.parse(origin)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('QUANT_MCU_RELAY_ORIGIN must be an HTTPS origin')
    }
    const bindings = new Map<string, RelayBinding>()
    let input: unknown
    try {
      input = JSON.parse(process.env.QUANT_MCU_RELAY_BINDINGS || '{}')
    } catch {
      throw new Error('Invalid QUANT_MCU_RELAY_BINDINGS')
    }
    if (!isRecord(input)) {
      throw new Error('Invalid QUANT_MCU_RELAY_BINDINGS')
    }
    for (const [code, binding] of Object.entries(input)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(code) || !isRecord(binding) ||
          !Number.isSafeInteger(binding.userId) || (binding.userId as number) < 1 ||
          typeof binding.token !== 'string' || !binding.token.trim() || binding.token.length > 4096) {
        throw new Error('Invalid QUANT_MCU_RELAY_BINDINGS entry')
      }
      bindings.set(code, { userId: binding.userId as number, token: binding.token })
    }
    return new McuRelay(url.origin, bindings, turns, verifyCredentials)
  }

  constructor(
    private readonly origin?: string,
    private readonly bindings: ReadonlyMap<string, RelayBinding> = new Map(),
    private readonly turns?: McuTurns,
    private readonly verifyCredentials?: McuCredentialVerifier,
  ) {}

  eligible(userId: number, code: string): boolean {
    return this.bindings.get(code)?.userId === userId
  }

  connected(userId: number, code: string): boolean {
    return this.eligible(userId, code) && this.connections.get(code)?.socket?.connected === true
  }

  issueVoiceToken(userId: number, code: string): string | null {
    const connection = this.connections.get(code)
    if (!connection || connection.identity.user.id !== userId || !connection.socket?.connected) return null
    const token = randomBytes(32).toString('base64url')
    connection.voiceToken = token
    return token
  }

  async connect(identity: LoginIdentity, code: string): Promise<number> {
    if (!this.origin) return 503
    const binding = this.bindings.get(code)
    if (!binding || binding.userId !== identity.user.id) return 403
    if (!currentLoginIdentity(identity)) return 401
    const existing = this.connections.get(code)
    if (existing) return existing.result
    const abort = new AbortController()
    const connection: RelayConnection = { code, identity, abort, result: Promise.resolve(502) }
    connection.result = this.open(connection, binding.token)
    this.connections.set(code, connection)
    connection.untrack = trackRealtimeSession(identity, () => this.disconnect(identity.user.id, code),
      () => Boolean(currentLoginIdentity(identity)))
    const status = await connection.result
    if (status !== 200 && this.connections.get(code) === connection) this.stop(code)
    return status
  }

  disconnect(userId: number, code: string): void {
    if (this.eligible(userId, code)) this.stop(code)
  }

  close(): void {
    for (const code of this.connections.keys()) this.stop(code)
  }

  private stop(code: string): void {
    const connection = this.connections.get(code)
    if (!connection) return
    this.connections.delete(code)
    connection.voiceToken = undefined
    connection.audioUploadToken = undefined
    connection.audioUploadUrl = undefined
    connection.untrack?.()
    connection.abort.abort()
    if (connection.peer) this.turns?.disconnect(connection.peer)
    connection.socket?.disconnect()
  }

  private async open(connection: RelayConnection, token: string): Promise<number> {
    const { code, abort: { signal } } = connection
    try {
      const response = await fetch(`${this.origin}/global-agent/device/${encodeURIComponent(code)}`, {
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(handshakeTimeout)]),
      })
      await response.body?.cancel()
      if (response.status === 404 || response.status === 403) return 403
      if (!response.ok) return 502
      signal.throwIfAborted()
      const socket = io(`${this.origin}/global-agent`, {
        autoConnect: false, forceNew: true, reconnection: false, transports: ['websocket'], timeout: handshakeTimeout,
        auth: {
          token, instanceId: `mcu-device:${code}`, deviceCode: code, device_code: code,
          role: 'hermes-studio', clientRole: 'web', relayRole: 'web',
        },
      })
      connection.socket = socket
      const release = () => {
        if (this.connections.get(code) === connection) this.stop(code)
      }
      socket.on('disconnect', release)
      socket.on('relay.replaced', release)
      this.wireSocket(connection, socket)
      const status = await new Promise<number>(resolve => {
        const finish = (codeStatus: number) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', cancelled)
          socket.off('connect_error', failed)
          socket.off('connect', connected)
          resolve(codeStatus)
        }
        const cancelled = () => finish(409)
        const failed = () => finish(502)
        const connected = () => finish(200)
        const timer = setTimeout(failed, handshakeTimeout)
        signal.addEventListener('abort', cancelled, { once: true })
        socket.once('connect_error', failed)
        socket.once('connect', connected)
        socket.connect()
      })
      if (status === 200 && this.connections.get(code) === connection && this.turns) {
        const profile = currentProfile(connection.identity.user) || 'default'
        const peer: McuPeer = {
          userId: connection.identity.user.id,
          session: connection.identity.sessionId,
          profile,
          device: code,
          instance: `mcu-device:${code}`,
          remote: true,
          emit: (event, payload, turnSignal) => {
            void this.emitToRelay(connection, event, payload, turnSignal)
          },
        }
        connection.peer = peer
        this.turns.register(peer)
      }
      return status
    } catch {
      return signal.aborted ? 409 : 502
    }
  }

  private wireSocket(connection: RelayConnection, socket: Socket): void {
    socket.on('mcu.auth.ok', (payload: unknown) => {
      if (!isRecord(payload) || !isRecord(payload.audioUpload)) return
      const uploadToken = typeof payload.audioUpload.token === 'string' ? payload.audioUpload.token.trim() : ''
      const rawUrl = typeof payload.audioUpload.url === 'string' && payload.audioUpload.url.trim()
        ? payload.audioUpload.url.trim() : '/global-agent/audio'
      const parsed = this.origin ? URL.parse(rawUrl, this.origin) : null
      if (!uploadToken || !parsed || parsed.origin !== this.origin) return
      connection.audioUploadToken = uploadToken
      connection.audioUploadUrl = parsed.toString()
    })

    socket.on('http.request', (request: RelayHttpRequest, ack?: (response: RelayHttpResponse) => void) => {
      void this.handleHttpRequest(connection, request).then(response => {
        if (typeof ack === 'function') ack(response)
        else socket.emit('http.response', response)
      })
    })

    for (const name of mcuInboundEvents) {
      socket.on(name, (input: unknown, reply?: (answer: McuEvent) => void) => {
        this.handleInboundEvent(connection, name, input, reply)
      })
    }
  }

  private async handleHttpRequest(connection: RelayConnection, request: RelayHttpRequest): Promise<RelayHttpResponse> {
    const json = (status: number, payload: Record<string, unknown>): RelayHttpResponse => ({
      id: request?.id, status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    })
    const method = String(request?.method || '').trim().toUpperCase()
    if (method !== 'POST') return json(405, { error: 'Relay request method is not allowed' })
    const rawPath = String(request?.path || '').trim()
    if (rawPath !== '/api/auth/mcu-login') return json(403, { error: 'MCU relay only allows the MCU login endpoint' })
    if (!this.verifyCredentials) return json(503, { error: 'MCU login verifier is not configured' })
    const parsed = parseRelayHttpBody(request)
    if (!parsed.ok) return json(parsed.status, { error: parsed.message })

    const { account, password, id, device_code: deviceCode } = parsed.body
    const requestedCode = typeof deviceCode === 'string' ? deviceCode.trim() : ''
    if (requestedCode && requestedCode !== connection.code) {
      return json(403, { error: 'The device is not authorized for this relay' })
    }
    const checked = await this.verifyCredentials(account, password, `relay:${connection.code}`)
    if (!checked.ok) return json(checked.status, { error: checked.error })
    if (checked.account.id !== connection.identity.user.id || !this.eligible(checked.account.id, connection.code) ||
        !currentLoginIdentity(connection.identity)) {
      return json(403, { error: 'The device is not authorized for this relay' })
    }
    const voiceToken = this.issueVoiceToken(checked.account.id, connection.code)
    if (!voiceToken) return json(409, { error: 'Remote relay is not connected' })
    const connectionId = typeof id === 'string' && id.trim() ? id.trim().slice(0, 128) : connection.code
    return json(200, {
      token: voiceToken,
      profiles: accessibleProfiles(checked.account),
      relay: { connected: true, remote: true, id: connectionId, device_code: connection.code },
    })
  }

  private handleInboundEvent(
    connection: RelayConnection,
    name: string,
    input: unknown,
    reply?: (answer: McuEvent) => void,
  ): void {
    const payload = isRecord(input) ? input as McuEvent : undefined
    const peer = connection.peer
    const current = currentLoginIdentity(connection.identity)
    const supplied = payload ? (payload.apiToken ?? payload.api_token ?? payload.authorization) : undefined
    if (!peer || !current || !payload || !tokenEquals(supplied, connection.voiceToken) ||
        !accessibleProfiles(current.user).includes(peer.profile) ||
        (payload.profile !== undefined && payload.profile !== peer.profile)) {
      void this.emitTokenInvalid(connection, name, payload)
      if (typeof reply === 'function') reply({ ok: false, error: 'Unauthorized MCU request' })
      return
    }
    recordLoginActivity(current)
    try {
      if (payload.agentRuntime !== undefined && payload.agentRuntime !== 'hermes') {
        throw new SpeechError(400, 'MCU runtime is not configured')
      }
      this.turns?.handle(peer, name, payload)
      if (typeof reply === 'function') reply({ ok: true })
    } catch (err) {
      const error = err instanceof SpeechError ? err.message : 'MCU request failed'
      const response = { interactionId: payload.interactionId, seq: payload.seq, ok: false, error }
      if (name === 'voice.stream.chunk') connection.socket?.emit('voice.stream.chunk.ack', response)
      else connection.socket?.emit('mcu.error', response)
      if (typeof reply === 'function') reply(response)
    }
  }

  private async emitTokenInvalid(connection: RelayConnection, eventName: string, payload?: McuEvent): Promise<void> {
    if (this.connections.get(connection.code) !== connection || !connection.socket?.connected) return
    let url = promptUrl('token-invalid')
    if (connection.audioUploadToken && connection.audioUploadUrl) {
      const bytes = readPromptAudio('token-invalid-24k.s16le.pcm')
      if (bytes) {
        const uploaded = await this.uploadAudio(connection, bytes, 'audio/x-pcm', 24_000, 1, connection.abort.signal).catch(() => '')
        if (uploaded) url = uploaded
      }
    }
    if (this.connections.get(connection.code) !== connection || !connection.socket?.connected) return
    connection.socket.emit('auth.invalid', {
      type: 'auth.invalid',
      event: eventName,
      interactionId: typeof payload?.interactionId === 'string' ? payload.interactionId : undefined,
      url,
      mimeType: 'audio/x-pcm',
      channels: 1,
      sampleRate: 24_000,
    })
  }

  private async emitToRelay(
    connection: RelayConnection,
    event: string,
    payload: McuEvent,
    turnSignal?: AbortSignal,
  ): Promise<void> {
    if (this.connections.get(connection.code) !== connection || !connection.socket?.connected) return
    if (event === 'audio.enqueue' && typeof payload.url === 'string' &&
        connection.audioUploadToken && connection.audioUploadUrl) {
      const signal = turnSignal ? AbortSignal.any([connection.abort.signal, turnSignal]) : connection.abort.signal
      if (signal.aborted) return
      const match = /^\/api\/studio\/mcu\/audio\/([A-Za-z0-9._-]+)$/.exec(payload.url)
      const filename = match?.[1]
      const audio = filename ? (this.turns?.getAudio(filename) ?? readPromptAudio(filename)) : undefined
      if (!audio) {
        if (connection.peer) this.turns?.failPlayback(connection.peer, payload.interactionId, payload.segmentId)
        return
      }
      const mimeType = typeof payload.mimeType === 'string' && payload.mimeType ? payload.mimeType : 'audio/wav'
      const sampleRate = Number.isFinite(Number(payload.sampleRate)) ? Number(payload.sampleRate) : 24_000
      const channels = Number(payload.channels) === 2 ? 2 : 1
      try {
        const remoteUrl = await this.uploadAudio(connection, audio, mimeType, sampleRate, channels, signal)
        if (signal.aborted || this.connections.get(connection.code) !== connection || !connection.socket?.connected) return
        connection.socket.emit('audio.enqueue', { ...payload, type: 'audio.enqueue', url: remoteUrl })
      } catch {
        if (!signal.aborted && connection.peer) {
          this.turns?.failPlayback(connection.peer, payload.interactionId, payload.segmentId)
        }
      }
      return
    }
    connection.socket.emit(event, { ...payload, type: event })
  }

  private async uploadAudio(
    connection: RelayConnection,
    audio: Buffer,
    mimeType: string,
    sampleRate: number,
    channels: number,
    signal: AbortSignal,
  ): Promise<string> {
    const response = await fetch(connection.audioUploadUrl!, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        Authorization: `Bearer ${connection.audioUploadToken}`,
        'Content-Type': mimeType,
        'X-Device-Code': connection.code,
        'X-Audio-Sample-Rate': String(sampleRate),
        'X-Audio-Channels': String(channels),
      },
      body: new Uint8Array(audio),
    })
    const parsed = await response.json().catch(() => null) as Record<string, unknown> | null
    if (!response.ok || !parsed || parsed.ok === false) {
      throw new Error(typeof parsed?.error === 'string' ? parsed.error : `Relay audio upload failed: ${response.status}`)
    }
    const raw = typeof parsed.url === 'string' && parsed.url.trim()
      ? parsed.url.trim()
      : typeof parsed.path === 'string' ? parsed.path.trim() : ''
    const resolved = raw && this.origin ? URL.parse(raw, this.origin) : null
    if (!resolved || resolved.origin !== this.origin) {
      throw new Error('Relay audio upload returned an invalid URL')
    }
    return resolved.toString()
  }
}
