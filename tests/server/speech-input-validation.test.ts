import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { expect, it } from 'vitest'
import { identifyAudio, localPcm, pcmWave } from '../../packages/server/src/modules/speech/audio'
import { parseRecording, rawPcm, readRecordingBytes } from '../../packages/server/src/modules/speech/recording-request'
import { normalizeAudio } from '../../packages/server/src/modules/speech/providers/ffmpeg'
import { SpeechError } from '../../packages/server/src/modules/speech/errors'

const signal = new AbortController().signal
const pcm = Buffer.from([0x00, 0x80, 0xff, 0x7f])

it.each([
  ['OggS' + '\0'.repeat(23), 'application/ogg', 'ogg', 'audio/ogg'],
  ['\0\0\0\x10ftyp' + '\0'.repeat(8), 'video/mp4', 'm4a', 'audio/mp4'],
  ['\x1a\x45\xdf\xa3\0\0\0\0', 'video/webm', 'webm', 'audio/webm'],
  ['fLaC\0\0\0\0', 'audio/x-flac', 'flac', 'audio/flac'],
  ['ID3' + '\0'.repeat(9), 'audio/mp3', 'mp3', 'audio/mpeg'],
  ['\xff\xfb' + '\0'.repeat(8), '', 'mp3', 'audio/mpeg'],
])('identifies the %s container from its bytes', (header, mime, format, mediaType) => {
  const bytes = Buffer.from(header, 'latin1')
  expect(identifyAudio(bytes, mime)).toEqual({ bytes, format, mediaType })
})

it('accepts RIFF chunks with padding and rejects corrupt spans and ambiguous audio data', () => {
  const wav = pcmWave(pcm).bytes
  const extra = Buffer.from('JUNK\x01\0\0\0x\0', 'latin1')
  const rebuild = (chunks: Buffer[]) => {
    const buffer = Buffer.concat([wav.subarray(0, 12), ...chunks])
    buffer.writeUInt32LE(buffer.length - 8, 4)
    return buffer
  }
  const format = wav.subarray(12, 36)
  const data = wav.subarray(36)
  expect(localPcm(identifyAudio(rebuild([extra, format, data]), ' AUDIO/X-WAV; codecs=pcm '))).toEqual(pcm)
  const overrun = Buffer.from(extra)
  overrun.writeUInt32LE(0xffff, 4)
  for (const chunks of [
    [overrun, format, data], [format, format, data], [format, data, data], [data, extra, data],
    [format, extra, Buffer.alloc(8)], [format, data, Buffer.alloc(1)],
  ]) {
    expect(() => identifyAudio(rebuild(chunks), 'audio/wav')).toThrow('Invalid WAV recording')
  }
  const shortFormat = Buffer.concat([Buffer.from('fmt \0\0\0\0'), extra, data])
  expect(() => identifyAudio(rebuild([shortFormat]), 'audio/wav')).toThrow('Invalid WAV recording')
  for (const offset of [22, 24, 32]) {
    const invalid = Buffer.from(wav)
    invalid.writeUInt16LE(0, offset)
    expect(() => identifyAudio(invalid, 'audio/wav')).toThrow('Invalid WAV recording')
  }
  const misaligned = Buffer.from(wav)
  misaligned.writeUInt16LE(3, 32)
  expect(() => identifyAudio(misaligned, 'audio/wav')).toThrow('Invalid WAV recording')
  expect(() => identifyAudio(wav, 'audio/flac')).toThrow('Audio format does not match')
  expect(() => localPcm(identifyAudio(Buffer.from('fLaC\0\0\0\0'), 'audio/flac'))).toThrow('requires PCM WAV')
})

it.each([[20, 3], [22, 2], [24, 8000], [28, 16000], [32, 1], [34, 8]])(
  'enforces the PCM format field at byte %s', (offset, value) => {
    const recording = pcmWave(pcm)
    recording.bytes.writeUInt16LE(value, offset)
    expect(() => localPcm(recording)).toThrow('Local STT requires 16 kHz')
  },
)

function body(bytes: Buffer, headers: IncomingMessage['headers'] = {}): IncomingMessage {
  const message = new IncomingMessage(new Socket())
  message.headers = headers
  message.push(bytes)
  message.push(null)
  return message
}

it('enforces streaming byte limits, identity encoding and cancellation', async () => {
  await expect(readRecordingBytes(body(pcm, { 'content-encoding': 'gzip' }), 4, signal)).rejects.toMatchObject({ status: 415 })
  await expect(readRecordingBytes(body(pcm, { 'content-encoding': 'identity' }), 4, signal)).resolves.toEqual(pcm)
  await expect(readRecordingBytes(body(pcm), 3, signal)).rejects.toMatchObject({ status: 413 })
  const pending = new IncomingMessage(new Socket())
  const disconnected = new AbortController()
  const reading = readRecordingBytes(pending, 4, disconnected.signal)
  disconnected.abort()
  await expect(reading).rejects.toBeDefined()
  expect(pending.destroyed).toBe(true)
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(1)]) expect(() => rawPcm(bytes)).toThrow('Invalid PCM')
})

function multipart(parts: Array<[string, Buffer, string?]>, closed = true) {
  const contentType = 'multipart/form-data; boundary=quant-test'
  const chunks = parts.flatMap(([name, bytes, mime]) => {
    const file = mime ? `; filename="fixture"\r\nContent-Type: ${mime}` : ''
    return [Buffer.from(`--quant-test\r\nContent-Disposition: form-data; name="${name}"${file}\r\n\r\n`), bytes, Buffer.from('\r\n')]
  })
  if (closed) chunks.push(Buffer.from('--quant-test--\r\n'))
  return body(Buffer.concat(chunks), { 'content-type': contentType })
}

it('parses raw PCM in multipart and rejects missing, duplicate and truncated parts', async () => {
  const raw = await parseRecording(multipart([['audio', pcm, 'audio/pcm']]), signal)
  expect(localPcm(raw.recording)).toEqual(pcm)
  await expect(parseRecording(body(pcm), signal)).rejects.toThrow('Expected multipart')
  await expect(parseRecording(body(pcm, { 'content-type': 'multipart/form-data' }), signal)).rejects.toThrow('Invalid multipart boundary')
  await expect(parseRecording(multipart([['provider', Buffer.from('local')]]), signal)).rejects.toThrow('Audio is required')
  await expect(parseRecording(multipart([['audio', pcm]]), signal)).rejects.toThrow('Invalid multipart')
  await expect(parseRecording(multipart([['other', pcm, 'audio/pcm']]), signal)).rejects.toThrow('Invalid multipart')
  await expect(parseRecording(multipart([['audio', pcm, 'audio/pcm'], ['audio', pcm, 'audio/pcm']]), signal)).rejects.toThrow('Invalid multipart')
  await expect(parseRecording(multipart([['prompt', Buffer.alloc(4097, 1)], ['audio', pcm, 'audio/pcm']]), signal)).rejects.toThrow('Invalid multipart')
  await expect(parseRecording(multipart([['audio', pcm, 'audio/pcm']], false), signal)).rejects.toThrow('Invalid multipart')
})

it('reports a decoder rejection separately from an oversized decoded recording', async () => {
  const wav = pcmWave(Buffer.alloc(32000 * 121))
  await expect(normalizeAudio(wav, signal)).rejects.toMatchObject({ status: 413 } satisfies Partial<SpeechError>)
  await expect(normalizeAudio({ ...wav, bytes: Buffer.from('not a wav') }, signal)).rejects.toMatchObject({ status: 415 })
})
