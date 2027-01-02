import { expect, it } from 'vitest'
import { updateRoutes } from '../../packages/server/src/modules/studio/routes/update'
import { requireSuperAdmin } from '../../packages/server/src/modules/studio/middleware/super-admin'

it('keeps the Quant update and recovery routes with protected preview operations', () => {
  const routes = updateRoutes.stack
  for (const [method, suffix] of [
    ['POST', ''], ['GET', '/status'], ['GET', '/identity'], ['POST', '/identity/repair'],
    ['POST', '/reconcile'], ['GET', '/environment'], ['GET', '/capabilities'],
  ]) {
    expect(routes.some(route => route.path === '/api/studio/update' + suffix && route.methods.includes(method))).toBe(true)
  }
  const preview = routes.filter(route => String(route.path).startsWith('/api/studio/update/preview'))
  expect(preview).toHaveLength(6)
  for (const route of preview) expect(route.stack[0]).toBe(requireSuperAdmin)
})
