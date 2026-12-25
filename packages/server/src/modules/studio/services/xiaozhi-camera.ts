import { randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getWebUiHome } from '../../../config'
import { realtimeConfiguration } from '../../realtime/settings'
import { readXiaozhiConfig } from './xiaozhi-provisioning'

const photoDir = () => join(getWebUiHome(), 'devices', 'xiaozhi', 'photos')
export const validPhotoId = (id: string) =>
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)

function jpegDimensions(jpeg: Buffer): { width: number; height: number } | null {
  if (jpeg.length < 4 || jpeg.length > 3 * 1024 * 1024 ||
      jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg.at(-2) !== 0xff || jpeg.at(-1) !== 0xd9) {
    return null
  }
  let offset = 2
  while (offset + 3 < jpeg.length) {
    if (jpeg[offset] !== 0xff) return null
    while (offset < jpeg.length && jpeg[offset] === 0xff) offset += 1
    if (offset >= jpeg.length) break
    const marker = jpeg[offset++]
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 1 >= jpeg.length) return null
    const segmentLength = jpeg.readUInt16BE(offset)
    if (segmentLength < 2 || offset + segmentLength > jpeg.length) return null
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof && segmentLength >= 7) {
      const height = jpeg.readUInt16BE(offset + 3)
      const width = jpeg.readUInt16BE(offset + 5)
      if (!width || !height || width * height > 4_000_000) return null
      return { width, height }
    }
    offset += segmentLength
  }
  return null
}

export async function authorizeCameraUpload(deviceId: string, token: string): Promise<boolean> {
  const cfg = await readXiaozhiConfig()
  if (!cfg || ![cfg.deviceId, ...(cfg.deviceIds || [])].some(id => id.toLowerCase() === deviceId.toLowerCase())) {
    return false
  }
  const expected = Buffer.from(cfg.deviceToken)
  const actual = Buffer.from(token)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export async function saveCameraPhoto(jpeg: Buffer, deviceId: string) {
  const dimensions = jpegDimensions(jpeg)
  if (!dimensions) throw new Error('Invalid camera JPEG')
  const id = randomUUID()
  const directory = photoDir()
  await mkdir(directory, { recursive: true })
  const photo = {
    id,
    deviceId,
    width: dimensions.width,
    height: dimensions.height,
    createdAt: new Date().toISOString(),
    url: `/api/studio/xiaozhi/photos/${id}`,
  }
  await writeFile(join(directory, `${id}.jpg`), jpeg, { mode: 0o600 })
  await writeFile(join(directory, `${id}.json`), JSON.stringify(photo), { mode: 0o600 })
  return photo
}

export async function readCameraPhoto(id: string): Promise<Buffer | null> {
  if (!validPhotoId(id)) return null
  try {
    return await readFile(join(photoDir(), `${id}.jpg`))
  } catch {
    return null
  }
}

export async function describeXiaozhiFrame(
  jpeg: Buffer,
  question: string,
  deps: { fetchImpl?: typeof fetch; resolveVisionConfig?: () => Promise<{ apiKey: string; baseUrl: string; model: string }> } = {},
): Promise<string> {
  const vision = await (deps.resolveVisionConfig || (async () => {
    const cfg = await realtimeConfiguration('default')
    return {
      apiKey: cfg.apiKey,
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen3.5-omni-plus',
    }
  }))()
  if (!vision.apiKey) throw new Error('Camera vision API key is not configured')
  const response = await (deps.fetchImpl || fetch)(`${vision.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vision.apiKey}` },
    body: JSON.stringify({
      model: vision.model,
      stream: true,
      modalities: ['text'],
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: `请根据这张实际摄像头照片回答：${question.slice(0, 1000)}。回答简短，适合语音播报；看不清的内容明确说明，不要猜测。` },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } },
        ],
      }],
    }),
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
  })
  if (!response.ok || !response.body) throw new Error(`Camera vision request failed (HTTP ${response.status})`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  let answer = ''
  const consume = (line: string) => {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    const event = JSON.parse(data) as { error?: unknown; choices?: Array<{ delta?: { content?: unknown } }> }
    if (event.error) throw new Error('Camera vision model returned an error')
    const text = event.choices?.[0]?.delta?.content
    if (typeof text === 'string') answer += text
    else if (Array.isArray(text)) answer += text.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
    if (answer.length > 6000) throw new Error('Camera vision answer exceeded the limit')
  }
  try {
    while (true) {
      const { value, done } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      const lines = pending.split('\n')
      pending = lines.pop() || ''
      for (const line of lines) consume(line.trim())
      if (pending.length > 128_000) throw new Error('Invalid camera vision response')
      if (done) {
        consume(pending.trim())
        break
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (!answer.trim()) throw new Error('Camera vision model returned no description')
  return answer.trim()
}

export async function analyzeCameraPhoto(id: string, deviceId: string, question: string) {
  if (!validPhotoId(id)) throw new Error('Invalid camera photo')
  const metadata = JSON.parse(await readFile(join(photoDir(), `${id}.json`), 'utf8')) as { deviceId?: string }
  if (String(metadata.deviceId || '').toLowerCase() !== deviceId.toLowerCase()) {
    throw new Error('Camera photo belongs to another device')
  }
  const photo = await readCameraPhoto(id)
  if (!photo) throw new Error('Camera photo not found')
  return { id, analysis: await describeXiaozhiFrame(photo, question) }
}

export async function captureXiaozhiPhoto() {
  const cfg = await readXiaozhiConfig()
  if (!cfg?.gatewayMcpToken) throw new Error('Camera gateway is not configured')
  const rpc = async (method: string, params?: object) => {
    const response = await fetch('http://127.0.0.1:8766/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.gatewayMcpToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(25_000),
      redirect: 'error',
    })
    if (!response.ok) throw new Error('Camera gateway unavailable')
    const message = await response.json() as { error?: { message?: string }; result?: { isError?: boolean; tools?: Array<{ name: string }>; content?: Array<{ text?: string }> } }
    if (message.error || message.result?.isError) {
      throw new Error(message.error?.message || message.result?.content?.[0]?.text || 'Camera capture failed')
    }
    return message.result
  }
  const prefix = `device_${cfg.deviceId.toLowerCase().replace(/[^a-z0-9]+/g, '_')}__`
  const listing = await rpc('tools/list')
  const tool = listing?.tools?.find(entry => entry.name === `${prefix}self_camera_take_photo`)
  if (!tool) throw new Error('Camera device offline. Connect Wi-Fi and wake XiaoZhi first.')
  const result = await rpc('tools/call', { name: tool.name, arguments: { question: '拍摄一张照片并保存到本机。' } })
  const photo = JSON.parse(result?.content?.[0]?.text || '{}') as { id?: string }
  if (!validPhotoId(photo.id || '')) throw new Error('Camera did not return a saved photo')
  return photo
}
