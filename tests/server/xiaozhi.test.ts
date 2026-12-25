import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

function minimalJpeg(width = 64, height = 48): Buffer {
  const soi = Buffer.from([0xff, 0xd8])
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ])
  const eoi = Buffer.from([0xff, 0xd9])
  return Buffer.concat([soi, sof0, eoi])
}

it('provisions XiaoZhi OTA, enforces auth on status/upload, and stores validated camera JPEGs', async () => {
  const home = await mkdtemp(join(tmpdir(), 'quant-xiaozhi-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { closeDb } = await import('../../packages/server/src/db')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const { describeXiaozhiFrame } = await import('../../packages/server/src/modules/studio/services/xiaozhi-camera')

  const owner = createAccount({
    username: 'xz-owner', salt: 'fixture', password_hash: 'fixture', created_at: Date.now(),
  }, 'super_admin', 'active', ['default'], 'default')
  const admin = createAccount({
    username: 'xz-admin', salt: 'fixture', password_hash: 'fixture', created_at: Date.now(),
  }, 'admin', 'active', ['default'], 'default')
  const [ownerToken, adminToken] = await Promise.all([issueLoginSession(owner), issueLoginSession(admin)])

  const setupCode = 'setup-code-12345678901234567890'
  const deviceToken = 'device-token-123456789012345678'
  const devicesDir = join(home, 'studio', 'devices')
  await mkdir(devicesDir, { recursive: true })
  await writeFile(join(devicesDir, 'xiaozhi.json'), JSON.stringify({
    deviceId: 'aa:bb:cc:dd:ee:ff',
    setupCode,
    deviceToken,
    websocketUrl: 'ws://127.0.0.1:8765/xiaozhi/v1/',
  }))

  const app = createHttpApp('fixture-service', home)
  const server = app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    // OTA provisioning
    const badCode = await fetch(`${base}/api/studio/xiaozhi/ota/wrong-code`, {
      headers: { 'device-id': 'aa:bb:cc:dd:ee:ff' },
    })
    expect(badCode.status).toBe(404)

    const otaRes = await fetch(`${base}/api/xiaozhi/ota/${setupCode}`, {
      method: 'POST',
      headers: { 'device-id': 'AA:BB:CC:DD:EE:FF' },
    })
    expect(otaRes.status).toBe(200)
    expect(await otaRes.json()).toMatchObject({
      websocket: { token: deviceToken, version: 1 },
    })

    // Status requires super_admin
    expect((await fetch(`${base}/api/studio/xiaozhi/status`)).status).toBe(401)
    expect((await fetch(`${base}/api/studio/xiaozhi/status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })).status).toBe(403)
    const statusRes = await fetch(`${base}/api/studio/xiaozhi/status`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    })
    expect(statusRes.status).toBe(200)
    expect(await statusRes.json()).toMatchObject({
      configured: true,
      deviceId: 'aa:bb:cc:dd:ee:ff',
      gatewayOnline: false,
      sessions: 0,
    })

    // Camera upload requires valid device token & valid JPEG
    const badUpload = await fetch(`${base}/api/studio/xiaozhi/camera/upload`, {
      method: 'POST',
      headers: { 'device-id': 'aa:bb:cc:dd:ee:ff', Authorization: 'Bearer wrong' },
    })
    expect(badUpload.status).toBe(401)

    const form = new FormData()
    form.append('file', new Blob([minimalJpeg(128, 96)], { type: 'image/jpeg' }), 'frame.jpg')
    const uploadRes = await fetch(`${base}/api/xiaozhi/camera/upload`, {
      method: 'POST',
      headers: { 'device-id': 'aa:bb:cc:dd:ee:ff', Authorization: `Bearer ${deviceToken}` },
      body: form,
    })
    expect(uploadRes.status).toBe(200)
    const uploaded = await uploadRes.json() as { id: string; width: number; height: number; url: string }
    expect(uploaded).toMatchObject({ width: 128, height: 96 })

    const photoJson = await fetch(`${base}${uploaded.url}?format=json`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    })
    expect(photoJson.status).toBe(200)
    expect((await photoJson.json()).base64).toBe(minimalJpeg(128, 96).toString('base64'))

    // Vision description helper
    const answer = await describeXiaozhiFrame(minimalJpeg(), 'What is on the desk?', {
      resolveVisionConfig: async () => ({ apiKey: 'test-key', baseUrl: 'https://vision.example/v1', model: 'qwen3.5-omni-plus' }),
      fetchImpl: async () => new Response(
        'data: {"choices":[{"delta":{"content":"A notebook."}}]}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    })
    expect(answer).toBe('A notebook.')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    closeDb()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
}, 15_000)
