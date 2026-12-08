interface ElementHeader {
  id: number
  sizeOffset: number
  body: number
  size: number | null
}

function readElement(bytes: Uint8Array, offset: number): ElementHeader | undefined {
  function width(byte: number): number {
    return byte ? Math.clz32(byte) - 23 : 0
  }

  const idWidth = width(bytes[offset])
  if (!idWidth || idWidth > 4) return
  const sizeOffset = offset + idWidth
  const sizeWidth = width(bytes[sizeOffset])
  const body = sizeOffset + sizeWidth
  if (!sizeWidth || body > bytes.length) return

  let id = 0
  for (let i = offset; i < sizeOffset; i++) id = id * 256 + bytes[i]
  const marker = 0x80 >> (sizeWidth - 1)
  let size = bytes[sizeOffset] & (marker - 1)
  let unknown = size === marker - 1
  for (let i = sizeOffset + 1; i < body; i++) {
    size = size * 256 + bytes[i]
    unknown = unknown && bytes[i] === 0xff
  }
  if (!unknown && !Number.isSafeInteger(size)) return
  return { id, sizeOffset, body, size: unknown ? null : size }
}

function encodedSize(size: number): Uint8Array<ArrayBuffer> {
  let width = 1
  while (size >= 2 ** (7 * width) - 1) width++
  const encoded = new Uint8Array(width)
  for (let index = width - 1; index >= 0; index--) {
    encoded[index] = size % 256
    size = Math.floor(size / 256)
  }
  encoded[0] |= 0x80 >> (width - 1)
  return encoded
}

// Chromium's streaming recorder puts Info first and writes no offset index.
// Leave indexed, non-native, and already-timed streams exactly as received.
export async function withMeetingWebmDuration(audio: Blob, elapsedMs: number): Promise<Blob> {
  if (!/^audio\/webm(?:;|$)/i.test(audio.type) || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return audio
  const head = new Uint8Array(await audio.slice(0, 64 * 1024).arrayBuffer())
  const ebml = readElement(head, 0)
  if (!ebml || ebml.id !== 0x1a45dfa3 || ebml.size === null) return audio
  const segment = readElement(head, ebml.body + ebml.size)
  if (!segment || segment.id !== 0x18538067 || segment.size !== null) return audio
  const info = readElement(head, segment.body)
  if (!info || info.id !== 0x1549a966 || info.size === null) return audio
  const end = info.body + info.size
  const tracks = readElement(head, end)
  if (!tracks || tracks.id !== 0x1654ae6b || tracks.size === null) return audio
  const cluster = readElement(head, tracks.body + tracks.size)
  if (!cluster || cluster.id !== 0x1f43b675 || cluster.size !== null) return audio

  let scale = 1_000_000
  let chrome = false
  for (let offset = info.body; offset < end;) {
    const element = readElement(head, offset)
    if (!element || element.size === null || element.body + element.size > end) return audio
    if (element.id === 0x4489 || element.id === 0xbf) return audio
    if (element.id === 0x5741) chrome = new TextDecoder().decode(head.subarray(element.body, element.body + element.size)) === 'Chrome'
    if (element.id === 0x2ad7b1) {
      scale = 0
      for (let i = element.body; i < element.body + element.size; i++) scale = scale * 256 + head[i]
    }
    offset = element.body + element.size
  }
  if (!chrome || !Number.isSafeInteger(scale) || scale <= 0) return audio

  const scaledDuration = elapsedMs * (1_000_000 / scale)
  if (!Number.isFinite(scaledDuration)) return audio
  const duration = new Uint8Array(11)
  duration.set([0x44, 0x89, 0x88])
  new DataView(duration.buffer).setFloat64(3, scaledDuration)
  return new Blob([audio.slice(0, info.sizeOffset), encodedSize(info.size + duration.length),
    audio.slice(info.body, end), duration, audio.slice(end)], { type: audio.type })
}
