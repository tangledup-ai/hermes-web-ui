import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pcmLimit, pcmWave } from '../../packages/server/src/modules/speech/audio'
import { McuTurns } from '../../packages/server/src/modules/speech/mcu-turns'

const match = { status: 409 }
const stream = { mimeType: 'audio/x-ima-adpcm', frameFormat: 'hadp-chunk-v1', sampleRate: 16000, channels: 1, bitsPerSample: 16 }
const wav = pcmWave(Buffer.alloc(3200, 1))
let turns: McuTurns
let peer: { userId: number; session: string; device: string; instance: string; profile: string; emit: ReturnType<typeof vi.fn> }
const backend = { recognize: vi.fn(), reply: vi.fn(), speak: vi.fn() }

beforeEach(() => {
  vi.resetAllMocks()
  backend.recognize.mockResolvedValue('recognized')
  backend.reply.mockResolvedValue('assistant text')
  backend.speak.mockResolvedValue(wav.bytes)
  turns = new McuTurns(backend)
  peer = { userId: 1, session: 'session', device: 'device', instance: 'instance', profile: 'default', emit: vi.fn() }
  turns.register(peer)
})

afterEach(() => {
  turns.disconnect(peer)
  vi.useRealTimers()
})

function call(name: string, fields: object) {
  turns.handle(peer, name, fields)
}

function http(id: string, speak = true) {
  return turns.acceptHttp(peer.session, peer.profile, peer.device, wav, id, speak)
}

function start(id: string) {
  call('voice.stream.start', { ...stream, interactionId: id })
}

function status(id: string, value: string, text?: string) {
  expect(peer.emit).toHaveBeenCalledWith('interaction.status', { interactionId: id, status: value, text })
}

async function playback() {
  return vi.waitFor(() => {
    const entry = peer.emit.mock.calls.find(([event]) => event === 'audio.enqueue')
    expect(entry).toBeDefined()
    return entry![1]
  }, { timeout: 1000 })
}

it('keeps ownership, invalidates playback on disconnect and prevents duplicate execution', async () => {
  expect(() => turns.acceptHttp('another', peer.profile, peer.device, wav, 'foreign', true)).toThrow('destination')
  expect(() => turns.acceptHttp(peer.session, 'private', peer.device, wav, 'foreign', true)).toThrow('destination')
  expect(() => turns.handle({ ...peer }, 'mcu.ready', {})).toThrow('connection is unavailable')
  expect(http('accepted')).toBe('accepted')
  const segment = await playback()
  const file = segment.url.split('/').at(-1)
  expect(turns.getAudio(file)).toEqual(wav.bytes)
  expect(() => http('accepted')).toThrow('already exists')
  for (const [type, data] of [
    ['audio.done', { interactionId: 'accepted', segmentId: 'foreign' }],
    ['voice.stream.chunk', { interactionId: 'accepted' }],
  ] as const) expect(() => call(type, data)).toThrow(expect.objectContaining(match))
  turns.disconnect(peer)
  expect(turns.getAudio(file)).toBeUndefined()
})

it.each([['audio.interrupted', 'aborted'], ['audio.dropped', 'failed']])(
  'settles a %s downlink exactly once', async (event, expected) => {
    http('playing')
    const segment = await playback()
    call(event, { interactionId: 'playing', segmentId: segment.segmentId })
    status('playing', expected)
    expect(turns.getAudio(segment.url.split('/').at(-1))).toBeUndefined()
    expect(() => call(event, { interactionId: 'playing', segmentId: segment.segmentId })).toThrow('turn not found')
  },
)

it('ignores stale interrupts, cancels on absent hardware and times out silent peers', async () => {
  vi.useFakeTimers()
  start('old')
  call('mcu.interrupt', { interactionId: 'foreign' })
  expect(peer.emit).not.toHaveBeenCalledWith('interaction.status', expect.anything())
  start('replacement')
  status('old', 'aborted')
  call('mcu.status', { deviceConnected: false })
  status('replacement', 'aborted')
  start('expire')
  await vi.advanceTimersByTimeAsync(120001)
  status('expire', 'failed')
  expect(() => call('voice.stream.end', { interactionId: 'expire', bytes: 0 })).toThrow('turn not found')
  expect(backend.recognize).not.toHaveBeenCalled()
})

it('does not let an interrupted provider result start an agent response', async () => {
  const delayed = Promise.withResolvers<string>()
  backend.recognize.mockReturnValueOnce(delayed.promise)
  http('cancel')
  call('voice.stream.abort', { interactionId: 'cancel' })
  delayed.resolve('late')
  await Promise.resolve()
  status('cancel', 'aborted')
  expect(backend.reply).not.toHaveBeenCalled()
  http('text-only', false)
  await vi.waitFor(() => status('text-only', 'completed', 'assistant text'))
  expect(backend.speak).not.toHaveBeenCalled()
})

it.each([
  ['recognize', true, true, 'stt-failed'],
  ['reply', true, true, undefined],
  ['reply', false, true, undefined],
  ['speak', true, true, 'tts-failed'],
  ['speak', false, true, 'tts-failed'],
  ['recognize', true, false, undefined],
] as const)('handles %s failure without leaking provider details', async (phase, rejection, loud, prompt) => {
  if (rejection) backend[phase].mockRejectedValueOnce(new Error('private provider detail'))
  else backend[phase].mockResolvedValueOnce('')
  http('bad-turn', loud)
  await vi.waitFor(() => status('bad-turn', 'failed'))
  if (prompt) {
    expect(peer.emit).toHaveBeenCalledWith('audio.enqueue', expect.objectContaining({ url: expect.stringContaining(prompt) }))
  } else {
    expect(peer.emit).not.toHaveBeenCalledWith('audio.enqueue', expect.anything())
  }
})

function frame(size: number) {
  const data = Buffer.alloc(20 + Math.ceil((size - 1) / 2))
  data.write('HADP')
  data[4] = data[5] = 1
  data.writeUInt32LE(16000, 8)
  data.writeUInt32LE(size, 12)
  return data
}

it('caps decoded audio and frame counts independent of compressed length', () => {
  for (const [count, id, limit] of [[48000, 'size', pcmLimit / (48000 * 2)], [1, 'frames', 3000]] as const) {
    start(id)
    const data = frame(count)
    const push = (i: number) => call('voice.stream.chunk', {
      interactionId: id, seq: i, offset: data.length * i, bytes: data.length, crc32: crc32(data), data: data.toString('base64'),
    })
    for (let i = 0; i < limit; i++) push(i)
    expect(() => push(limit)).toThrow('recording is too large')
    call('voice.stream.abort', { interactionId: id })
  }
})

it('limits simultaneous peers and retains a bounded replay window', () => {
  for (let i = 0; i < 15; i++) turns.register({ ...peer, session: String(i) })
  expect(() => turns.register({ ...peer })).toThrow('Too many MCU connections')
  start('empty')
  expect(() => call('voice.stream.end', { interactionId: 'empty', bytes: 0 })).toThrow('byte count')
  for (let i = 0; i < 65; i++) start('active-' + i)
  expect(() => call('unknown', { interactionId: 'active-64' })).toThrow('Unknown MCU event')
  expect(() => start('active-64')).toThrow('already exists')
  expect(() => start('empty')).not.toThrow()
})

it('keeps the upstream work quota until cancelled provider requests actually settle', async () => {
  const blocked = Promise.withResolvers<string>()
  backend.recognize.mockReturnValue(blocked.promise)
  for (let i = 0; i < 4; i++) {
    const other = { ...peer, device: 'other-' + i, session: 'session-' + i, emit: vi.fn() }
    turns.register(other)
    turns.acceptHttp(other.session, other.profile, other.device, wav, 'processing-' + i, true)
    turns.disconnect(other)
  }
  expect(() => http('limited')).toThrow('Too many active MCU voice requests')
  expect(peer.emit).not.toHaveBeenCalled()
  start('socket-limited')
  const data = frame(2)
  call('voice.stream.chunk', {
    interactionId: 'socket-limited', seq: 0, offset: 0, bytes: data.length, crc32: crc32(data), data: data.toString('base64'),
  })
  expect(() => call('voice.stream.end', { interactionId: 'socket-limited', bytes: data.length })).toThrow('Too many active')
  status('socket-limited', 'failed')
  expect(() => start('socket-limited')).not.toThrow()
  blocked.resolve('late')
  await vi.waitFor(() => expect(() => http('available')).not.toThrow())
  expect(backend.recognize).toHaveBeenCalledTimes(5)
})
