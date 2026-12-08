import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ synthesize: vi.fn(), warn: vi.fn() }))
vi.mock('node-edge-tts', () => ({ EdgeTTS: class { ttsPromise = fixture.synthesize } }))
vi.mock('../../packages/server/src/services/logger', () => ({ logger: { warn: fixture.warn } }))

const server = createServer()
let address: string
let status: number
let retryAfter: string | undefined

beforeAll(async () => {
  server.on('upgrade', (_request, socket) => {
    const retry = retryAfter === undefined ? '' : `Retry-After: ${retryAfter}\r\n`
    socket.end(`HTTP/1.1 ${status} Test\r\n${retry}Content-Length: 0\r\nConnection: close\r\n\r\n`)
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const bound = server.address()
  if (!bound || typeof bound === 'string') throw new Error('Missing fixture address')
  address = `ws://127.0.0.1:${bound.port}`
})

beforeEach(() => {
  vi.resetModules()
  fixture.synthesize.mockReset()
  fixture.warn.mockReset()
  status = 429
  retryAfter = '0'
})

afterAll(() => new Promise<void>(resolve => server.close(() => resolve())))

function rejectedHandshake(): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(address)
    socket.once('error', reject)
    socket.once('open', () => { socket.close(); resolve() })
  })
}

it('honors a provider Retry-After before one successful retry', async () => {
  const { edgeTts } = await import('../../packages/server/src/services/hermes/tts')
  retryAfter = '1'
  const clock = performance.now()
  let retriedAt = 0
  fixture.synthesize.mockImplementationOnce(rejectedHandshake).mockImplementationOnce(async (_text, file) => {
    retriedAt = performance.now()
    await writeFile(file, 'fixture-audio')
  })
  expect(await edgeTts({ text: 'Fixture' })).toEqual(Buffer.from('fixture-audio'))
  expect(retriedAt - clock).toBeGreaterThanOrEqual(990)
  expect(fixture.synthesize).toHaveBeenCalledTimes(2)
  expect(fixture.warn).toHaveBeenCalledWith({ engine: 'edge', status: 429, attempt: 1 }, expect.any(String))
})

it('stops after the retry and leaves non-rate-limited errors unchanged', async () => {
  const { edgeTts } = await import('../../packages/server/src/services/hermes/tts')
  fixture.synthesize.mockImplementation(rejectedHandshake)
  await expect(edgeTts({ text: 'Fixture' })).rejects.toMatchObject({ status: 429 })
  expect(fixture.synthesize).toHaveBeenCalledTimes(2)
  status = 403
  await expect(edgeTts({ text: 'Fixture' })).rejects.toThrow('Unexpected server response: 403')
  expect(fixture.synthesize).toHaveBeenCalledTimes(3)
})

it('declines a cooldown longer than the request budget for new turns as well', async () => {
  const { edgeTts } = await import('../../packages/server/src/services/hermes/tts')
  retryAfter = new Date(Date.now() + 120_000).toUTCString()
  fixture.synthesize.mockImplementation(rejectedHandshake)
  await expect(edgeTts({ text: 'Fixture' })).rejects.toMatchObject({ status: 429 })
  await expect(edgeTts({ text: 'Second turn' })).rejects.toMatchObject({ status: 429 })
  expect(fixture.synthesize).toHaveBeenCalledTimes(1)
})

it.each(['2', undefined, 'invalid'])('cancels the retry wait with Retry-After %s', async header => {
  const { edgeTts } = await import('../../packages/server/src/services/hermes/tts')
  const controller = new AbortController()
  retryAfter = header
  fixture.synthesize.mockImplementation(rejectedHandshake)
  fixture.warn.mockImplementationOnce(() => { void delay(20).then(() => controller.abort()) })
  await expect(edgeTts({ text: 'Fixture', signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(fixture.synthesize).toHaveBeenCalledTimes(1)
})
