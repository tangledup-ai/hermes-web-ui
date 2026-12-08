import Router from '@koa/router'
import type { Context, Middleware } from 'koa'
import { loginIdentity } from '../modules/studio/middleware/account-auth'
import { listMcuDevices, mcuDeviceCode, registerMcuDevice, removeMcuDevice, renameMcuDevice } from '../modules/studio/repositories/mcu-devices'
import type { McuTurns } from '../modules/speech/mcu-turns'
import type { McuRelay } from '../modules/studio/services/mcu-relay'
import type { LoginIdentity } from '../modules/studio/services/login-sessions'

export const mcuDeviceRoutes = new Router()
const collection = '/api/mcu-devices'

function field(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) return
  return value.trim()
}

function reject(ctx: Context, status: number, error: string) {
  ctx.status = status
  ctx.body = { error }
}

function accountRoute(action: (ctx: Context, identity: LoginIdentity) => void | Promise<void>): Middleware {
  return ctx => {
    ctx.set('Cache-Control', 'no-store')
    const identity = loginIdentity(ctx)
    if (!identity) return reject(ctx, 401, 'A Studio login session is required')
    return action(ctx, identity)
  }
}

function deviceRoute(action: (ctx: Context, identity: LoginIdentity, id: number) => void | Promise<void>): Middleware {
  return accountRoute((ctx, identity) => {
    const raw = ctx.params.id
    const id = Number(raw)
    if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) {
      return reject(ctx, 400, 'Invalid MCU device ID')
    }
    return action(ctx, identity, id)
  })
}

function respond(ctx: Context, { user: { id: userId } }: LoginIdentity, selectedId?: number) {
  const online = (ctx.state.mcuTurns as McuTurns).onlineDeviceCodes(userId)
  const relay: McuRelay = ctx.state.mcuRelay
  const devices = listMcuDevices(userId).map(device => {
    const code = device.device_code as string
    return {
      ...device, lan_connected: online.has(code), is_official: relay.eligible(userId, code),
      remote_connected: relay.connected(userId, code),
    }
  })
  const device = devices.find(item => item.id === selectedId)
  ctx.body = device ? { device, devices } : { devices }
}

mcuDeviceRoutes.get(collection, accountRoute(respond))
mcuDeviceRoutes.post(collection, accountRoute((ctx, identity) => {
  const body = ctx.request.body as Record<string, unknown> | undefined
  const name = field(body?.name)
  const code = field(body?.device_code)
  if (!ctx.is('application/json') || name === undefined || !code) return reject(ctx, 400, 'Invalid MCU device name or code')
  registerMcuDevice(identity.user.id, name, code)
  respond(ctx, identity)
}))
mcuDeviceRoutes.patch(collection + '/:id', deviceRoute((ctx, identity, id) => {
  const name = field((ctx.request.body as Record<string, unknown> | undefined)?.name)
  if (!ctx.is('application/json') || name === undefined) return reject(ctx, 400, 'Invalid MCU device name')
  if (!renameMcuDevice(identity.user.id, id, name)) return reject(ctx, 404, 'MCU device not found')
  respond(ctx, identity)
}))
mcuDeviceRoutes.delete(collection + '/:id', deviceRoute((ctx, identity, id) => {
  const userId = identity.user.id
  const code = mcuDeviceCode(userId, id)
  removeMcuDevice(userId, id)
  if (code) (ctx.state.mcuRelay as McuRelay).disconnect(userId, code)
  respond(ctx, identity)
}))

const relayErrors: Record<number, string> = {
  401: 'A Studio login session is required',
  403: 'The device is not authorized for this relay',
  409: 'The remote connection was cancelled',
  502: 'Failed to connect remote relay',
  503: 'Remote relay is not configured',
}

mcuDeviceRoutes.post(collection + '/:id/remote-connect', deviceRoute(async (ctx, identity, id) => {
  const code = mcuDeviceCode(identity.user.id, id)
  if (!code) return reject(ctx, 404, 'MCU device not found')
  const status = await (ctx.state.mcuRelay as McuRelay).connect(identity, code)
  if (status !== 200) return reject(ctx, status, relayErrors[status])
  respond(ctx, identity, id)
}))

mcuDeviceRoutes.post(collection + '/:id/remote-disconnect', deviceRoute((ctx, identity, id) => {
  const code = mcuDeviceCode(identity.user.id, id)
  if (!code) return reject(ctx, 404, 'MCU device not found')
  const relay: McuRelay = ctx.state.mcuRelay
  relay.disconnect(identity.user.id, code)
  respond(ctx, identity, id)
}))
