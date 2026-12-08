import Router from '@koa/router'
import * as ctrl from '../controllers/realtime'
import { requireSuperAdmin } from '../modules/studio/middleware/account-auth'

export const realtimeRoutes = new Router()

realtimeRoutes.get('/api/studio/realtime-model/settings', ctrl.readRealtimeModelSettings)
realtimeRoutes.put('/api/studio/realtime-model/settings', requireSuperAdmin, ctrl.updateRealtimeModelSettings)
realtimeRoutes.delete('/api/studio/realtime-model/settings', requireSuperAdmin, ctrl.deleteRealtimeModelSettings)

realtimeRoutes.post('/api/studio/realtime/agent-query', ctrl.queryRealtimeAgent)
realtimeRoutes.post('/api/studio/realtime/terminal-command', ctrl.runRealtimeDiagnostic)
