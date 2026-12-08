import Router from '@koa/router'
import type { Context, Middleware } from 'koa'
import { loginIdentity } from '../modules/studio/middleware/account-auth'
import { listMcuDevices, registerMcuDevice, removeMcuDevice, renameMcuDevice } from '../modules/studio/repositories/mcu-devices'
import type { McuTurns } from '../modules/speech/mcu-turns'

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

function accountRoute(action: (ctx: Context, userId: number) => void): Middleware {
  return ctx => {
    ctx.set('Cache-Control', 'no-store')
    const user = loginIdentity(ctx)?.user
    if (!user) return reject(ctx, 401, 'A Studio login session is required')
    action(ctx, user.id)
  }
}

function deviceRoute(action: (ctx: Context, userId: number, id: number) => void): Middleware {
  return accountRoute((ctx, userId) => {
    const raw = ctx.params.id
    const id = Number(raw)
    if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) {
      return reject(ctx, 400, 'Invalid MCU device ID')
    }
    action(ctx, userId, id)
  })
}

function respond(ctx: Context, userId: number) {
  const online = (ctx.state.mcuTurns as McuTurns).onlineDeviceCodes(userId)
  ctx.body = { devices: listMcuDevices(userId).map(device => ({
    ...device, lan_connected: typeof device.device_code === 'string' && online.has(device.device_code),
  })) }
}

mcuDeviceRoutes.get(collection, accountRoute(respond))
mcuDeviceRoutes.post(collection, accountRoute((ctx, userId) => {
  const body = ctx.request.body as Record<string, unknown> | undefined
  const name = field(body?.name)
  const code = field(body?.device_code)
  if (!ctx.is('application/json') || name === undefined || !code) return reject(ctx, 400, 'Invalid MCU device name or code')
  registerMcuDevice(userId, name, code)
  respond(ctx, userId)
}))
mcuDeviceRoutes.patch(collection + '/:id', deviceRoute((ctx, userId, id) => {
  const name = field((ctx.request.body as Record<string, unknown> | undefined)?.name)
  if (!ctx.is('application/json') || name === undefined) return reject(ctx, 400, 'Invalid MCU device name')
  if (!renameMcuDevice(userId, id, name)) return reject(ctx, 404, 'MCU device not found')
  respond(ctx, userId)
}))
mcuDeviceRoutes.delete(collection + '/:id', deviceRoute((ctx, userId, id) => {
  removeMcuDevice(userId, id)
  respond(ctx, userId)
}))
