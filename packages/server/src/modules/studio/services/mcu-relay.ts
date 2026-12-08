import { io } from 'socket.io-client'
import type { Socket } from 'socket.io-client'
import { currentLoginIdentity, trackRealtimeSession } from './login-sessions'
import type { LoginIdentity } from './login-sessions'

const handshakeTimeout = 4000

interface RelayBinding {
  userId: number
  token: string
}

interface RelayConnection {
  abort: AbortController
  result: Promise<number>
  socket?: Socket
  untrack?: () => void
}

export class McuRelay {
  private readonly connections = new Map<string, RelayConnection>()

  static fromEnvironment(): McuRelay {
    const origin = process.env.QUANT_MCU_RELAY_ORIGIN
    if (!origin) return new McuRelay()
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
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new Error('Invalid QUANT_MCU_RELAY_BINDINGS')
    }
    for (const [code, binding] of Object.entries(input)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(code) || !binding ||
          !Number.isSafeInteger(binding.userId) || binding.userId < 1 ||
          typeof binding.token !== 'string' || !binding.token.trim() || binding.token.length > 4096) {
        throw new Error('Invalid QUANT_MCU_RELAY_BINDINGS entry')
      }
      bindings.set(code, { userId: binding.userId, token: binding.token })
    }
    return new McuRelay(url.origin, bindings)
  }

  constructor(
    private readonly origin?: string,
    private readonly bindings: ReadonlyMap<string, RelayBinding> = new Map(),
  ) {}

  eligible(userId: number, code: string): boolean {
    return this.bindings.get(code)?.userId === userId
  }

  connected(userId: number, code: string): boolean {
    return this.eligible(userId, code) && this.connections.get(code)?.socket?.connected === true
  }

  async connect(identity: LoginIdentity, code: string): Promise<number> {
    if (!this.origin) return 503
    const binding = this.bindings.get(code)
    if (!binding || binding.userId !== identity.user.id) return 403
    if (!currentLoginIdentity(identity)) return 401
    const existing = this.connections.get(code)
    if (existing) return existing.result
    const abort = new AbortController()
    const result = this.open(code, binding.token, abort.signal)
    const connection: RelayConnection = { abort, result }
    this.connections.set(code, connection)
    connection.untrack = trackRealtimeSession(identity, () => this.disconnect(identity.user.id, code),
      () => Boolean(currentLoginIdentity(identity)))
    const status = await result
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
    connection.untrack?.()
    connection.abort.abort()
    connection.socket?.disconnect()
  }

  private async open(code: string, token: string, signal: AbortSignal): Promise<number> {
    try {
      const response = await fetch(`${this.origin}/global-agent/device/${encodeURIComponent(code)}`, {
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(handshakeTimeout)]),
      })
      await response.body?.cancel()
      if (response.status === 404 || response.status === 403) return 403
      if (!response.ok) return 502
      signal.throwIfAborted()
      const connection = this.connections.get(code)!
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
      return await new Promise<number>(resolve => {
        const finish = (status: number) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', cancelled)
          socket.off('connect_error', failed)
          socket.off('connect', connected)
          resolve(status)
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
    } catch {
      return signal.aborted ? 409 : 502
    }
  }
}
