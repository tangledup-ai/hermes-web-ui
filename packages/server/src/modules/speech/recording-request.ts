import type { IncomingMessage } from 'node:http'
import Busboy from '@fastify/busboy'
import type { BusboyInstance } from '@fastify/busboy'
import { audioLimit, identifyAudio, pcmWave } from './audio'
import type { Recording } from './audio'
import { SpeechError } from './errors'

export async function readRecordingBytes(req: IncomingMessage, limit: number, signal: AbortSignal): Promise<Buffer> {
  if (Number(req.headers['content-length']) > limit) throw new SpeechError(413, 'Audio upload is too large')
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') {
    throw new SpeechError(415, 'Encoded request bodies are unsupported')
  }
  signal.throwIfAborted()
  const chunks: Buffer[] = []
  let size = 0
  const abort = () => req.destroy()
  signal.addEventListener('abort', abort, { once: true })
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > limit) throw new SpeechError(413, 'Audio upload is too large')
      chunks.push(chunk as Buffer)
    }
    return Buffer.concat(chunks, size)
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

interface FormRecording {
  recording: Recording
  fields: Map<string, string>
}

export async function parseRecording(
  req: IncomingMessage,
  signal: AbortSignal,
  fileField: 'audio' | 'file' = 'audio',
  options = { fields: 10, fieldSize: 4096, allowRawPcm: true },
): Promise<FormRecording> {
  const contentType = req.headers['content-type']
  if (!contentType || !/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    throw new SpeechError(400, 'Expected multipart/form-data')
  }
  let parser: BusboyInstance
  try {
    parser = new Busboy({
      headers: { 'content-type': contentType },
      limits: { files: 1, fields: options.fields, parts: options.fields + 2, fileSize: audioLimit + 1,
        fieldSize: options.fieldSize, headerPairs: 16, headerSize: 4096 },
    })
  } catch {
    throw new SpeechError(400, 'Invalid multipart boundary')
  }
  const bytes = await readRecordingBytes(req, audioLimit + Math.max(64 * 1024, options.fieldSize + 16 * 1024), signal)
  return new Promise((resolve, reject) => {
    const fields = new Map<string, string>()
    const audio: Buffer[] = []
    let mediaType = ''
    let found = false
    let error: SpeechError | undefined
    const invalid = () => new SpeechError(400, 'Invalid multipart audio request')
    parser.on('field', (key, value, truncatedKey, truncatedValue) => {
      if (key === fileField || truncatedKey || truncatedValue || fields.has(key)) error ??= invalid()
      else fields.set(key, value)
    })
    parser.on('file', (key, stream, _filename, _encoding, mime) => {
      if (key !== fileField) error ??= invalid()
      else {
        found = true
        mediaType = mime
      }
      stream.on('data', (chunk: Buffer) => audio.push(chunk))
      stream.on('error', () => reject(invalid()))
      stream.on('limit', () => { error ??= new SpeechError(413, 'Audio upload is too large') })
    })
    for (const event of ['partsLimit', 'fieldsLimit', 'filesLimit'] as const) {
      parser.on(event, () => { error ??= invalid() })
    }
    parser.once('error', () => reject(invalid()))
    parser.once('finish', () => {
      try {
        if (error) throw error
        if (!found) throw new SpeechError(400, 'Audio is required')
        const buffer = Buffer.concat(audio)
        if (buffer.length > audioLimit) throw new SpeechError(413, 'Audio upload is too large')
        const recording = options.allowRawPcm && /^(?:audio\/pcm|audio\/x-raw)$/i.test(mediaType)
          ? rawPcm(buffer) : identifyAudio(buffer, mediaType)
        resolve({ recording, fields })
      } catch (err) {
        reject(err)
      }
    })
    parser.end(bytes)
  })
}

export function rawPcm(bytes: Buffer): Recording {
  if (!bytes.length || bytes.length % 2) throw new SpeechError(400, 'Invalid PCM recording')
  return pcmWave(bytes)
}
