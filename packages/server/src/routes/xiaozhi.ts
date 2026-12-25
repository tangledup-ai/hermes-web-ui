import Router from '@koa/router'
import type { Middleware } from 'koa'
import { loginIdentity } from '../modules/studio/middleware/account-auth'
import { hasAccounts } from '../modules/studio/repositories/accounts'
import { analyzeCameraFrame, captureCameraPhoto, getCameraPhoto, provision, status, uploadCameraPhoto } from '../controllers/xiaozhi'

const requireAdminOrBootstrap: Middleware = async (ctx, next) => {
  if (!hasAccounts() || loginIdentity(ctx)?.user.role === 'super_admin') {
    await next()
    return
  }
  ctx.status = 403
  ctx.body = { error: 'Super administrator privileges are required' }
}

export const xiaozhiPublicRoutes = new Router()
xiaozhiPublicRoutes.get('/api/studio/xiaozhi/ota/:code', provision)
xiaozhiPublicRoutes.post('/api/studio/xiaozhi/ota/:code', provision)
xiaozhiPublicRoutes.post('/api/studio/xiaozhi/camera/upload', uploadCameraPhoto)
xiaozhiPublicRoutes.post('/api/studio/xiaozhi/camera/analyze', analyzeCameraFrame)

// Released firmware retains these provisioning/camera URLs across Studio upgrades.
xiaozhiPublicRoutes.get('/api/xiaozhi/ota/:code', provision)
xiaozhiPublicRoutes.post('/api/xiaozhi/ota/:code', provision)
xiaozhiPublicRoutes.post('/api/xiaozhi/camera/upload', uploadCameraPhoto)
xiaozhiPublicRoutes.post('/api/xiaozhi/camera/analyze', analyzeCameraFrame)

export const xiaozhiProtectedRoutes = new Router()
xiaozhiProtectedRoutes.get('/api/studio/xiaozhi/status', requireAdminOrBootstrap, status)
xiaozhiProtectedRoutes.post('/api/studio/xiaozhi/camera/capture', requireAdminOrBootstrap, captureCameraPhoto)
xiaozhiProtectedRoutes.get('/api/studio/xiaozhi/photos/:id', requireAdminOrBootstrap, getCameraPhoto)
