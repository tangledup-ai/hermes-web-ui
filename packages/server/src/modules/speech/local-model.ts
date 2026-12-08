import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream, createWriteStream, lstatSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { config } from '../../config'
import { SpeechError } from './errors'
import { LocalWorker } from './providers/local-worker'

const modelRepository = 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20'
export const localModelId = 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-int8-2023-02-20'
const pinnedRevision = '98590b7ed6443e77b714204da2757d75e1a642f4'
const origin = `https://huggingface.co/csukuangfj/${modelRepository}/resolve/${pinnedRevision}/`
const archive = {
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${modelRepository}.tar.bz2`,
  size: 511274346,
  sha256: '27ffbd9ee24ad186d99acc2f6354d7992b27bcab490812510665fa8f9389c5f8',
}
const extract = promisify(execFile)
const modelFiles = [
  { name: 'encoder-epoch-99-avg-1.int8.onnx', size: 181895032, sha256: '8fa764187a261844f859d7143ebaa563af5d10adfece4c18a8f414c88cba2a9b' },
  { name: 'decoder-epoch-99-avg-1.onnx', size: 13876452, sha256: '2e3b5ec371f8899ee6acd829fd753ba45772df57a91bdf37cde3136354e7db7d' },
  { name: 'joiner-epoch-99-avg-1.int8.onnx', size: 3228404, sha256: '1ed689c5ed19dbaa725d9d191bb4822b5f4855a39e1ffd28cbc1f340d25b2ee0' },
  { name: 'tokens.txt', size: 56317, sha256: 'a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3' },
] as const

type Source = 'cf' | 'github'
type Stage = 'queued' | 'resolve' | 'download' | 'verify' | 'extract' | 'validate' | 'install' | 'completed' | 'failed'
interface DownloadJob {
  id: string
  source: Source
  status: 'queued' | 'running' | 'completed' | 'failed'
  stage: Stage
  error: string
  percent: number
  receivedBytes: number
  totalBytes: number
  createdAt: string
  updatedAt: string
}

const extractedSize = modelFiles.reduce((sum, file) => sum + file.size, 0)
const root = join(config.dataDir, 'speech-models')
const installedPath = join(root, localModelId)
let job: DownloadJob | null = null
let installation: AbortController | undefined
let completion: Promise<void> | undefined
let verified: { fingerprint: string; promise: Promise<string> } | undefined

function installedFingerprint(): string | undefined {
  if (!lstatSync(installedPath, { throwIfNoEntry: false })?.isDirectory()) return undefined
  const entries = modelFiles.map(file => lstatSync(join(installedPath, file.name), { throwIfNoEntry: false }))
  if (!entries.every((entry, i) => entry?.isFile() && entry.size === modelFiles[i].size)) return undefined
  return entries.map(entry => `${entry!.ino}:${entry!.mtimeMs}:${entry!.ctimeMs}`).join(',')
}

export async function getLocalModelStatus() {
  const installed = Boolean(installedFingerprint())
  let validationError = ''
  if (installed) {
    try {
      await modelDirectory()
    } catch {
      validationError = 'Local speech model failed its integrity or runtime check'
    }
  }
  return {
    id: localModelId, name: 'Streaming Zipformer Chinese-English INT8', languages: ['zh', 'en'], archiveSize: archive.size,
    extractedSize, installed, usable: installed && !validationError, validationError,
    job: job ? { ...job } : null,
  }
}

async function verifyModelFiles(directory: string): Promise<string> {
  for (const file of modelFiles) {
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of createReadStream(join(directory, file.name))) {
      size += chunk.length
      hash.update(chunk)
    }
    if (size !== file.size || hash.digest('hex') !== file.sha256) {
      throw new SpeechError(503, 'Local speech model integrity check failed')
    }
  }
  return directory
}

export function modelDirectory(): Promise<string> {
  const fingerprint = installedFingerprint()
  if (!fingerprint) return Promise.reject(new SpeechError(503, 'Local speech model is not installed'))
  if (fingerprint !== verified?.fingerprint) {
    verified = { fingerprint, promise: validateInstalledModel() }
  }
  return verified.promise
}

async function validateInstalledModel(): Promise<string> {
  await verifyModelFiles(installedPath)
  const worker = new LocalWorker()
  try {
    await worker.call({ operation: 'validate', directory: installedPath }, AbortSignal.timeout(45_000))
    return installedPath
  } finally {
    worker.close()
  }
}

function updateJob(current: DownloadJob, stage: Stage): void {
  current.stage = stage
  current.updatedAt = new Date().toISOString()
}

async function downloadFile(
  current: DownloadJob, url: URL, path: string, expected: { size: number; sha256: string }, signal: AbortSignal,
): Promise<void> {
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Model source failed to return a file')
  }
  const hash = createHash('sha256')
  let size = 0
  const measure = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length
      if (size > expected.size) return done(new Error('Invalid model file size'))
      hash.update(chunk)
      current.receivedBytes += chunk.length
      current.percent = Math.min(94, Math.floor(current.receivedBytes / current.totalBytes * 94))
      current.updatedAt = new Date().toISOString()
      done(null, chunk)
    },
  })
  await pipeline(response.body, measure, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal })
  if (size !== expected.size || hash.digest('hex') !== expected.sha256) throw new Error('Invalid model checksum')
}

async function installModel(current: DownloadJob, signal: AbortSignal): Promise<void> {
  let directory: string | undefined
  const validator = new LocalWorker()
  current.status = 'running'
  try {
    updateJob(current, 'resolve')
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (await modelDirectory().catch(() => null)) {
      current.receivedBytes = current.totalBytes
    } else {
      directory = await mkdtemp(join(root, '.download-'))
      updateJob(current, 'download')
      if (current.source === 'github') {
        const path = join(directory, 'archive.tar.bz2')
        await downloadFile(current, new URL(archive.url), path, archive, signal)
        updateJob(current, 'extract')
        await extract('tar', [
          '-xjf', path, '-C', directory, '--strip-components=1', '--no-same-owner', '--no-same-permissions', '--',
          ...modelFiles.map(file => `${modelRepository}/${file.name}`),
        ], { signal, maxBuffer: 16_384, env: {} })
        await rm(path)
      } else {
        for (const file of modelFiles) await downloadFile(current, new URL(file.name, origin), join(directory, file.name), file, signal)
      }
      updateJob(current, 'verify')
      await verifyModelFiles(directory)
      updateJob(current, 'validate')
      await validator.call({ operation: 'validate', directory }, signal)
      signal.throwIfAborted()
      updateJob(current, 'install')
      await publishModel(directory)
      const fingerprint = installedFingerprint()
      if (fingerprint) verified = { fingerprint, promise: Promise.resolve(installedPath) }
    }
    current.status = 'completed'
    current.percent = 100
    updateJob(current, 'completed')
  } catch {
    current.status = 'failed'
    current.error = 'Local model download, integrity check or runtime validation failed'
    updateJob(current, 'failed')
  } finally {
    validator.close()
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

async function publishModel(directory: string): Promise<void> {
  if (!lstatSync(installedPath, { throwIfNoEntry: false })) return rename(directory, installedPath)
  const retired = join(root, `.retired-${randomUUID()}`)
  await rename(installedPath, retired)
  try {
    await rename(directory, installedPath)
  } catch (err) {
    await rename(retired, installedPath)
    throw err
  }
  await rm(retired, { recursive: true, force: true }).catch(() => {})
}

export function startLocalModelDownload(source: unknown) {
  if (source !== 'cf' && source !== 'github') throw new SpeechError(400, 'Invalid local model download source')
  if (job && (job.status === 'running' || job.status === 'queued')) return { success: true, job: { ...job } }
  const now = new Date().toISOString()
  const current: DownloadJob = {
    id: randomUUID(), source, status: 'queued', stage: 'queued', error: '',
    percent: 0, receivedBytes: 0, totalBytes: source === 'github' ? archive.size : extractedSize, createdAt: now, updatedAt: now,
  }
  job = current
  installation = new AbortController()
  const signal = AbortSignal.any([installation.signal, AbortSignal.timeout(20 * 60_000)])
  completion = installModel(current, signal)
  return { success: true, job: { ...current } }
}

export async function stopLocalModelDownload(): Promise<void> {
  installation?.abort()
  await completion
}
