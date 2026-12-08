import { SpeechError } from '../speech/errors'
import type { DeviceMetadata } from './device-archive'
import type { MeetingSentence } from './live'

const numberIn = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max

export function deviceMetadata(data: Record<string, unknown>): DeviceMetadata {
  const { source, createdAt, audioDuration, markers } = data
  if (source !== 'h618' || !numberIn(createdAt, 8.64e15) || !Number.isSafeInteger(createdAt) || createdAt === 0 ||
      !numberIn(audioDuration, 24 * 3600) ||
      (markers !== undefined && (!Array.isArray(markers) || markers.length > 1024 ||
        markers.some(marker => !numberIn(marker?.offsetMs, audioDuration * 1_000 + 0.01))))) {
    throw new SpeechError(400, 'Invalid H618 recording metadata or markers')
  }
  return { ...data, source, createdAt, audioDuration }
}

export function browserRecordingMetadata(raw: string, id: string): Record<string, unknown> {
  const invalid = () => new SpeechError(400, 'Invalid browser recording metadata')
  let input: Record<string, unknown>
  try { input = JSON.parse(raw) } catch { throw invalid() }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid()
  const { title, source, createdAt, audioDuration, transcriptIncomplete } = input
  if (input.id !== id || source !== 'browser' || typeof title !== 'string' || title.length > 200 ||
      !numberIn(createdAt, 8.64e15) || !Number.isSafeInteger(createdAt) || createdAt === 0 ||
      !numberIn(audioDuration, 24 * 3600) || (transcriptIncomplete !== undefined && typeof transcriptIncomplete !== 'boolean')) {
    throw invalid()
  }
  const sentences = meetingSentences(input.sentences)
  return { id, title, source, createdAt, audioDuration, transcriptIncomplete, sentences }
}

export function meetingSentences(input: unknown): MeetingSentence[] {
  if (!Array.isArray(input) || input.length > 10_000 || input.some(sentence =>
    typeof sentence?.text !== 'string' || !sentence.text.trim() || sentence.text.length > 16_384 ||
    !numberIn(sentence.timestamp, 8.64e15) ||
    (sentence.startTime != null && !numberIn(sentence.startTime, 24 * 3600_000)) ||
    (sentence.endTime != null && !numberIn(sentence.endTime, 24 * 3600_000)))) {
    throw new SpeechError(400, 'Invalid meeting transcript')
  }
  return input
}

export function audioRange(header: string, length: number): [number, number] | undefined {
  if (!header) return [0, length - 1]
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) return
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), length - 1) : length - 1
  if (!Number.isSafeInteger(start) || start > end) return
  return [start, end]
}

function element(bytes: Buffer, offset: number, limit: number) {
  const width = (value: number) => value ? Math.clz32(value) - 23 : 0
  const idWidth = width(bytes[offset])
  if (!idWidth || idWidth > 4 || offset + idWidth >= limit) return
  const id = bytes.readUIntBE(offset, idWidth)
  const sizeAt = offset + idWidth
  const sizeWidth = width(bytes[sizeAt])
  const start = sizeAt + sizeWidth
  if (!sizeWidth || start > limit) return
  let size = bytes[sizeAt] & (0xff >> sizeWidth)
  for (let i = sizeAt + 1; i < start; i++) size = size * 256 + bytes[i]
  if (size >= 2 ** (7 * sizeWidth) - 1 || size > limit - start) return
  return { id, start, end: start + size }
}

export function validateDeviceWebm(bytes: Buffer): void {
  const invalid = () => new SpeechError(415, 'Expected a complete H618 WebM recording')
  const ebml = element(bytes, 0, bytes.length)
  if (ebml?.id !== 0x1a45dfa3 || ebml.end > 4096) throw invalid()
  let webm = false
  for (let offset = ebml.start; offset < ebml.end;) {
    const child = element(bytes, offset, ebml.end)
    if (!child) throw invalid()
    if (child.id === 0x4282 && bytes.toString('ascii', child.start, child.end) === 'webm') webm = true
    offset = child.end
  }
  const segment = element(bytes, ebml.end, bytes.length)
  if (!webm || segment?.id !== 0x18538067 || segment.end !== bytes.length) throw invalid()
  let tracks = false
  let cluster = false
  for (let offset = segment.start; offset < segment.end;) {
    const child = element(bytes, offset, segment.end)
    if (!child) throw invalid()
    if (child.id === 0x1654ae6b && child.start < child.end) tracks = true
    if (child.id === 0x1f43b675 && child.start < child.end) cluster = true
    offset = child.end
  }
  if (!tracks || !cluster) throw invalid()
}
