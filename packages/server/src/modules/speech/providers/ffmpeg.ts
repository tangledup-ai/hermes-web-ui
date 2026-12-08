import { spawn } from 'node:child_process'
import { audioLimit, identifyAudio, pcmLimit, pcmWave } from '../audio'
import type { Recording } from '../audio'
import { SpeechError } from '../errors'

const demuxers = { wav: 'wav', mp3: 'mp3', ogg: 'ogg', webm: 'matroska', m4a: 'mov', flac: 'flac' }

function convertAudio(input: Recording, signal: AbortSignal, output: string[], limit: number, limitError: string): Promise<Buffer> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-max_alloc', '67108864',
      '-threads', '1', '-protocol_whitelist', 'pipe', '-f', demuxers[input.format], '-i', 'pipe:0',
      '-map', '0:a:0', '-ac', '1', '-ar', '16000', ...output, 'pipe:1',
    ], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      signal,
      killSignal: 'SIGKILL',
      windowsHide: true,
    })
    const chunks: Buffer[] = []
    let length = 0
    let overflow = false
    child.on('error', () => reject(new SpeechError(503, 'Audio conversion is unavailable')))
    child.stdin.on('error', () => { /* An early decoder exit is handled by close. */ })
    child.stdout.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length > limit) {
        overflow = true
        child.kill('SIGKILL')
      } else chunks.push(chunk)
    })
    child.once('close', code => {
      if (overflow) reject(new SpeechError(413, limitError))
      else if (code !== 0 || !length) reject(new SpeechError(415, 'Audio could not be decoded'))
      else resolve(Buffer.concat(chunks, length))
    })
    child.stdin.end(input.bytes)
  })
}

export async function normalizeAudio(input: Recording, signal: AbortSignal): Promise<Recording> {
  const bytes = await convertAudio(input, signal, ['-t', '121', '-c:a', 'pcm_s16le', '-f', 's16le'], pcmLimit,
    'Recording exceeds 120 seconds')
  if (bytes.length % 2) throw new SpeechError(415, 'Audio could not be decoded')
  return pcmWave(bytes)
}

export async function meetingAudioFlac(input: Recording, signal: AbortSignal): Promise<Recording> {
  const bytes = await convertAudio(input, signal, ['-c:a', 'flac', '-f', 'flac'], audioLimit,
    'Converted recording exceeds 24 MiB')
  return identifyAudio(bytes, 'audio/flac')
}
