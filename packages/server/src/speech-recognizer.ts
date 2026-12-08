import { join } from 'node:path'
import type { WorkerCommand } from './modules/speech/providers/local-worker'

interface OnlineStream {
  acceptWaveform(waveform: { samples: Float32Array; sampleRate: number }): void
  inputFinished(): void
}

interface OnlineRecognizer {
  createStream(): OnlineStream
  isReady(stream: OnlineStream): boolean
  decode(stream: OnlineStream): void
  getResult(stream: OnlineStream): { text: string }
}

interface RecognitionSession {
  stream: OnlineStream
  tail: Buffer
}

type Command = WorkerCommand & { id?: string }
let currentDirectory: string | undefined
let recognizer: OnlineRecognizer | undefined
const streams = new Map<string, RecognitionSession>()
const frameBytes = 16_000 * 2

function load(directory: string): OnlineRecognizer {
  if (recognizer && currentDirectory === directory) return recognizer
  if (streams.size) throw new Error('Model change during active recognition')
  const native = require('sherpa-onnx-node') as {
    OnlineRecognizer: new (config: object) => OnlineRecognizer
  }
  recognizer = new native.OnlineRecognizer({
    featConfig: { sampleRate: 16_000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(directory, 'encoder-epoch-99-avg-1.int8.onnx'),
        decoder: join(directory, 'decoder-epoch-99-avg-1.onnx'),
        joiner: join(directory, 'joiner-epoch-99-avg-1.int8.onnx'),
      },
      tokens: join(directory, 'tokens.txt'),
      provider: 'cpu',
      numThreads: 2,
      debug: 0,
      modelType: 'zipformer',
    },
    enableEndpoint: 0,
    decodingMethod: 'greedy_search',
  })
  currentDirectory = directory
  return recognizer
}

function acceptPcm(engine: OnlineRecognizer, stream: OnlineStream, pcm: Buffer): void {
  let peak = 0
  for (let offset = 0; offset < pcm.length; offset += 2) {
    peak = Math.max(peak, Math.abs(pcm.readInt16LE(offset)))
  }
  // Lift quiet recordings to a usable level, with a gain cap and a floor for near-silence.
  const gain = peak >= 32 && peak < 2_048 ? Math.min(64, 8_192 / peak) : 1
  const samples = new Float32Array(pcm.length / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) * gain / 32_768
  stream.acceptWaveform({ samples, sampleRate: 16_000 })
  while (engine.isReady(stream)) engine.decode(stream)
}

function decode(command: Command): string {
  if (command.operation === 'validate') {
    const engine = load(command.directory)
    const stream = engine.createStream()
    stream.acceptWaveform({ samples: new Float32Array(8_000), sampleRate: 16_000 })
    stream.inputFinished()
    while (engine.isReady(stream)) engine.decode(stream)
    if (typeof engine.getResult(stream).text !== 'string') throw new Error('Invalid model result')
    return ''
  }
  const { sessionId } = command
  if (command.operation === 'cancel') {
    streams.delete(sessionId)
    return ''
  }
  if (command.operation === 'open') {
    streams.set(sessionId, { stream: load(command.directory).createStream(), tail: Buffer.alloc(0) })
    return ''
  }
  const session = streams.get(sessionId)
  if (!session || !recognizer) throw new Error('Unknown local stream')
  const { stream, tail } = session
  if (command.operation === 'feed') {
    // Identical analysis windows for single uploads and clients with differing frame sizes.
    const pcm = tail.length ? Buffer.concat([tail, command.pcm]) : command.pcm
    let offset = 0
    while (offset + frameBytes <= pcm.length) {
      acceptPcm(recognizer, stream, pcm.subarray(offset, offset + frameBytes))
      offset += frameBytes
    }
    session.tail = Buffer.from(pcm.subarray(offset))
  } else {
    if (tail.length) acceptPcm(recognizer, stream, tail)
    // A short pad lets the transducer consume right context at the utterance tail.
    stream.acceptWaveform({ samples: new Float32Array(4_800), sampleRate: 16_000 })
    stream.inputFinished()
    streams.delete(sessionId)
    while (recognizer.isReady(stream)) recognizer.decode(stream)
  }
  return recognizer.getResult(stream).text.trim()
}

process.on('message', (command: Command) => {
  try {
    const text = decode(command)
    if (command.id) process.send?.({ id: command.id, text })
  } catch {
    if (command.id) process.send?.({ id: command.id, failed: true })
  }
})
process.once('disconnect', () => process.exit())
