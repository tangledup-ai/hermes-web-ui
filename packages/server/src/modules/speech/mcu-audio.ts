import { crc32 } from 'node:zlib'
import { SpeechError } from './errors'

// IMA ADPCM step sizes and adaptation indices (IMA/DVI, RFC 3551 §4.5.1).
const steps = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55,
  60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
  337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552,
  1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484,
  7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385,
  24623, 27086, 29794, 32767,
]
const adjustments = [-1, -1, -1, -1, 2, 4, 6, 8]
const headerBytes = 20
const maxSamples = 16_000 * 3
const maxEncodedBytes = headerBytes + Math.ceil((maxSamples - 1) / 2)

export function readMcuFrame(data: unknown, bytes: unknown, checksum: unknown): Buffer {
  let encoded: Buffer
  if (typeof data === 'string') {
    if (data.length > Math.ceil(maxEncodedBytes / 3) * 4) throw new SpeechError(400, 'Invalid MCU audio frame')
    encoded = Buffer.from(data, 'base64')
    if (encoded.toString('base64') !== data) throw new SpeechError(400, 'Invalid MCU audio frame checksum or length')
  } else if (Buffer.isBuffer(data) || data instanceof Uint8Array || data instanceof ArrayBuffer) {
    encoded = Buffer.isBuffer(data) ? data : data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    if (encoded.length > maxEncodedBytes) throw new SpeechError(400, 'Invalid MCU audio frame')
  } else {
    throw new SpeechError(400, 'Invalid MCU audio frame')
  }
  if (encoded.length !== bytes || crc32(encoded) !== checksum) {
    throw new SpeechError(400, 'Invalid MCU audio frame checksum or length')
  }
  return encoded
}

export function decodeHadp(encoded: Buffer): Buffer {
  if (encoded.length < headerBytes || encoded.toString('ascii', 0, 4) !== 'HADP' ||
      encoded[4] !== 1 || encoded[5] !== 1 || encoded.readUInt32LE(8) !== 16_000) {
    throw new SpeechError(415, 'Invalid MCU audio format')
  }
  const count = encoded.readUInt32LE(12)
  let index = encoded[18]
  if (!count || count > maxSamples || index >= steps.length ||
      encoded.length !== headerBytes + Math.ceil((count - 1) / 2)) {
    throw new SpeechError(400, 'Invalid MCU audio frame length')
  }
  const pcm = Buffer.allocUnsafe(count * 2)
  let sample = encoded.readInt16LE(16)
  pcm.writeInt16LE(sample)
  for (let i = 0; i < count - 1; i++) {
    const packed = encoded[headerBytes + (i >> 1)]
    const nibble = (packed >> ((i % 2) * 4)) & 15
    const step = steps[index]
    const magnitude = nibble & 7
    let delta = step >> 3
    if (magnitude & 4) delta += step
    if (magnitude & 2) delta += step >> 1
    if (magnitude & 1) delta += step >> 2
    sample = Math.max(-32768, Math.min(32767, sample + (nibble & 8 ? -delta : delta)))
    index = Math.max(0, Math.min(steps.length - 1, index + adjustments[magnitude]))
    pcm.writeInt16LE(sample, (i + 1) * 2)
  }
  return pcm
}
