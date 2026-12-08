import Router from '@koa/router'
import * as ctrl from '../controllers/health'

export const healthRoutes = new Router()

healthRoutes.get('/health', ctrl.healthCheck)
healthRoutes.get('/livez', ctrl.livenessCheck)

export { startVersionCheck } from '../controllers/health'
