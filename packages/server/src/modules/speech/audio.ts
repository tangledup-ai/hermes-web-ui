import { SpeechError } from './errors'

const formats = {
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg',
  webm: 'audio/webm', flac: 'audio/flac',
} as const

export interface Recording {
  bytes: Buffer
  format: keyof typeof formats
  mediaType: string
}

const mimeAliases: Record<string, string> = {
  'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/vnd.wave': 'audio/wav',
  'audio/mp3': 'audio/mpeg', 'audio/x-m4a': 'audio/mp4', 'video/mp4': 'audio/mp4',
  'video/webm': 'audio/webm', 'application/ogg': 'audio/ogg', 'audio/x-flac': 'audio/flac',
}

export const audioLimit = 24 * 1024 * 1024
export const pcmLimit = 120 * 16_000 * 2

function magic(bytes: Buffer, expected: string, offset = 0): boolean {
  return bytes.toString('latin1', offset, offset + expected.length) === expected
}

export function identifyAudio(bytes: Buffer, contentType: string): Recording {
  if (!bytes.length) throw new SpeechError(400, 'Audio is required')
  let format: Recording['format']
  if (magic(bytes, 'RIFF') && magic(bytes, 'WAVE', 8)) format = 'wav'
  else if (magic(bytes, 'OggS') && bytes.length >= 27) format = 'ogg'
  else if (magic(bytes, 'ftyp', 4) && bytes.length >= 16) format = 'm4a'
  else if (bytes.length >= 8 && bytes.readUInt32BE(0) === 0x1a45dfa3) format = 'webm'
  else if (magic(bytes, 'fLaC') && bytes.length >= 8) format = 'flac'
  else if (bytes.length >= 10 && (magic(bytes, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) format = 'mp3'
  else throw new SpeechError(415, 'Unsupported audio format')
  const declared = contentType.split(';')[0].trim().toLowerCase()
  const mediaType = formats[format]
  if (declared && declared !== 'application/octet-stream' && (mimeAliases[declared] ?? declared) !== mediaType) {
    throw new SpeechError(415, 'Audio format does not match its media type')
  }
  if (format === 'wav') waveChunks(bytes)
  return { bytes, format, mediaType }
}

function waveChunks(bytes: Buffer): { format: Buffer; pcm: Buffer } {
  const invalid = () => new SpeechError(400, 'Invalid WAV recording')
  if (bytes.length < 44 || bytes.readUInt32LE(4) + 8 !== bytes.length) throw invalid()
  let format: Buffer | undefined
  let pcm: Buffer | undefined
  let offset = 12
  while (offset + 8 <= bytes.length) {
    const end = offset + 8 + bytes.readUInt32LE(offset + 4)
    if (end > bytes.length) throw invalid()
    const payload = bytes.subarray(offset + 8, end)
    if (magic(bytes, 'fmt ', offset)) {
      if (format || payload.length < 16) throw invalid()
      format = payload
    } else if (magic(bytes, 'data', offset)) {
      if (pcm) throw invalid()
      pcm = payload
    }
    offset = end + (payload.length % 2)
  }
  if (!format || !pcm || offset !== bytes.length) throw invalid()
  const blockSize = format.readUInt16LE(12)
  if (!format.readUInt16LE(2) || !format.readUInt32LE(4) || !blockSize || pcm.length % blockSize) throw invalid()
  return { format, pcm }
}

export function localPcm(recording: Recording): Buffer {
  if (recording.format !== 'wav') throw new SpeechError(415, 'Local STT requires PCM WAV or raw PCM')
  const { format, pcm } = waveChunks(recording.bytes)
  if (format.readUInt16LE(0) !== 1 || format.readUInt16LE(2) !== 1 || format.readUInt32LE(4) !== 16_000 ||
      format.readUInt32LE(8) !== 32_000 || format.readUInt16LE(12) !== 2 || format.readUInt16LE(14) !== 16) {
    throw new SpeechError(415, 'Local STT requires 16 kHz mono signed 16-bit PCM')
  }
  return pcm
}

export function pcmWave(pcm: Buffer): Recording {
  const bytes = Buffer.allocUnsafe(44 + pcm.length)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(36 + pcm.length, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(16_000, 24)
  bytes.writeUInt32LE(32_000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(pcm.length, 40)
  pcm.copy(bytes, 44)
  return { bytes, format: 'wav', mediaType: formats.wav }
}

export function hasSignal(pcm: Buffer): boolean {
  // Skip digital silence while leaving speech detection to the recognizer.
  for (const byte of pcm) if (byte !== 0) return true
  return false
}
