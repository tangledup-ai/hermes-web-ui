import Busboy from '@fastify/busboy'
import type { Context } from 'koa'
import { SpeechError } from '../modules/speech/errors'
import { getXiaozhiProvisioning, getXiaozhiStatus } from '../modules/studio/services/xiaozhi-provisioning'
import { analyzeCameraPhoto, authorizeCameraUpload, captureXiaozhiPhoto, readCameraPhoto, saveCameraPhoto } from '../modules/studio/services/xiaozhi-camera'

const maxCameraBytes = 3 * 1024 * 1024

function readCameraUpload(ctx: Context): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const parser = Busboy({
      headers: { ...ctx.headers, 'content-type': ctx.get('content-type') },
      limits: { files: 1, fields: 4, fileSize: maxCameraBytes },
    })
    let fileBuffer: Buffer | null = null
    let oversized = false
    parser.on('file', (name, stream) => {
      if (name !== 'file') {
        stream.resume()
        return
      }
      const chunks: Buffer[] = []
      stream.on('data', chunk => chunks.push(chunk))
      stream.on('limit', () => {
        oversized = true
        stream.resume()
      })
      stream.on('end', () => {
        if (!oversized) fileBuffer = Buffer.concat(chunks)
      })
    })
    parser.on('finish', () => {
      if (oversized) reject(new SpeechError(413, 'Camera JPEG exceeds 3MB limit'))
      else resolve(fileBuffer)
    })
    parser.on('error', () => reject(new SpeechError(400, 'Invalid multipart camera upload')))
    ctx.req.pipe(parser)
  })
}

export async function provision(ctx: Context) {
  ctx.set('Cache-Control', 'no-store')
  const result = await getXiaozhiProvisioning(ctx.get('device-id'), String(ctx.params.code || ''), ctx.req.socket.localAddress, ctx.get('host'))
  if (!result) {
    ctx.status = 404
    return
  }
  ctx.body = result
}

export async function status(ctx: Context) {
  ctx.set('Cache-Control', 'no-store')
  ctx.body = await getXiaozhiStatus(ctx.req.socket.localAddress, ctx.get('host'))
}

export async function uploadCameraPhoto(ctx: Context) {
  ctx.set('Cache-Control', 'no-store')
  if (!await authorizeCameraUpload(ctx.get('device-id'), ctx.get('authorization').replace(/^Bearer\s+/i, ''))) {
    ctx.status = 401
    return
  }
  if (!ctx.get('content-type').toLowerCase().startsWith('multipart/form-data')) {
    ctx.status = 400
    return
  }
  try {
    const file = await readCameraUpload(ctx)
    if (!file) {
      ctx.status = 400
      ctx.body = { error: 'Camera JPEG missing' }
      return
    }
    ctx.body = await saveCameraPhoto(file, ctx.get('device-id'))
  } catch (err) {
    if (err instanceof SpeechError) {
      ctx.status = err.status
      ctx.body = { error: err.message }
      return
    }
    ctx.status = 400
    ctx.body = { error: 'Invalid camera JPEG' }
  }
}

export async function analyzeCameraFrame(ctx: Context) {
  ctx.set('Cache-Control', 'no-store')
  const deviceId = ctx.get('device-id')
  if (!await authorizeCameraUpload(deviceId, ctx.get('authorization').replace(/^Bearer\s+/i, ''))) {
    ctx.status = 401
    return
  }
  const body = ctx.request.body as Record<string, unknown> | undefined
  if (typeof body?.id !== 'string' || typeof body.question !== 'string' || !body.question.trim() || body.question.length > 1000) {
    ctx.status = 400
    return
  }
  try {
    ctx.body = await analyzeCameraPhoto(body.id, deviceId, body.question)
  } catch (err) {
    ctx.status = 502
    ctx.body = { error: err instanceof Error ? err.message : 'Camera vision failed' }
  }
}

export async function captureCameraPhoto(ctx: Context) {
  ctx.set('Cache-Control', 'no-store')
  try {
    ctx.body = await captureXiaozhiPhoto()
  } catch (err) {
    ctx.status = 503
    ctx.body = { error: err instanceof Error ? err.message : 'Camera capture failed' }
  }
}

export async function getCameraPhoto(ctx: Context) {
  ctx.set('Cache-Control', 'no-store')
  const photo = await readCameraPhoto(String(ctx.params.id || ''))
  if (!photo) {
    ctx.status = 404
    return
  }
  if (ctx.query.format === 'json') {
    ctx.body = { base64: photo.toString('base64') }
    return
  }
  ctx.type = 'image/jpeg'
  ctx.body = photo
}
