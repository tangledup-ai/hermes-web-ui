import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

const modelFixture = process.env.QUANT_SPEC02_MODEL_FIXTURE
const archiveFixture = process.env.QUANT_SPEC02_ARCHIVE_FIXTURE
let home: string
let service: typeof import('../../packages/server/src/modules/speech/local-model')

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-model-install-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', home)
  service = await import('../../packages/server/src/modules/speech/local-model')
})

afterEach(async () => {
  await service.stopLocalModelDownload()
  vi.restoreAllMocks()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

function reply(file: string): Response {
  return new Response(Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>)
}

async function jobCompleted() {
  let status = await service.getLocalModelStatus()
  while (status.job?.status === 'running' || status.job?.status === 'queued') {
    await new Promise(resolve => setTimeout(resolve, 50))
    status = await service.getLocalModelStatus()
  }
  return status
}

it('rejects unsupported sources and cleans a failed or interrupted download', async () => {
  expect(() => service.startLocalModelDownload('mirror')).toThrow('Invalid local model download source')
  expect(await service.getLocalModelStatus()).toMatchObject({ installed: false, usable: false, job: null })
  await expect(service.modelDirectory()).rejects.toMatchObject({ status: 503 })
  const fetch = vi.spyOn(globalThis, 'fetch')
  fetch.mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
  service.startLocalModelDownload('cf')
  expect(await jobCompleted()).toMatchObject({ installed: false, job: { status: 'failed', stage: 'failed' } })
  fetch.mockResolvedValueOnce(new Response(null))
  service.startLocalModelDownload('cf')
  expect(await jobCompleted()).toMatchObject({ installed: false, job: { status: 'failed' } })
  fetch.mockResolvedValueOnce(new Response('incomplete file'))
  service.startLocalModelDownload('github')
  expect(await jobCompleted()).toMatchObject({ installed: false, job: { status: 'failed' } })
  fetch.mockImplementationOnce(async (_url, init) => {
    const signal = init!.signal!
    signal.throwIfAborted()
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  })
  const requested = service.startLocalModelDownload('cf')
  expect(service.startLocalModelDownload('github').job.id).toBe(requested.job.id)
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4))
  await service.stopLocalModelDownload()
  expect(await service.getLocalModelStatus()).toMatchObject({ installed: false, job: { status: 'failed' } })
  expect(await readdir(join(home, 'speech-models'))).toEqual([])
})

it.runIf(Boolean(modelFixture))('publishes pinned files, rejects tampering and repairs an existing installation', { timeout: 30_000 }, async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url =>
    reply(join(modelFixture!, basename(new URL(String(url)).pathname))))
  const started = service.startLocalModelDownload('cf')
  expect(started.job.source).toBe('cf')
  expect(await jobCompleted()).toMatchObject({ installed: true, usable: true, job: { status: 'completed', percent: 100 } })
  expect(fetch).toHaveBeenCalledTimes(4)
  const directory = await service.modelDirectory()
  const tokenPath = join(directory, 'tokens.txt')
  const damaged = await readFile(tokenPath)
  damaged[0] ^= 1
  await writeFile(tokenPath, damaged)
  expect(await service.getLocalModelStatus()).toMatchObject({ installed: true, usable: false, validationError: expect.any(String) })
  service.startLocalModelDownload('cf')
  expect(await jobCompleted()).toMatchObject({ installed: true, usable: true, job: { status: 'completed' } })
  expect(fetch).toHaveBeenCalledTimes(8)
  expect(await readdir(join(home, 'speech-models'))).toEqual([service.localModelId])
  service.startLocalModelDownload('cf')
  expect(await jobCompleted()).toMatchObject({ usable: true, job: { status: 'completed' } })
  expect(fetch).toHaveBeenCalledTimes(8)
})

it.runIf(Boolean(archiveFixture))('validates and unpacks the official archive from a streamed response', { timeout: 150_000 }, async () => {
  const root = join(home, 'speech-models')
  await mkdir(root, { recursive: true })
  const installed = join(root, service.localModelId)
  await rename(installed, join(home, 'previous-model')).catch(err => {
    if (err.code !== 'ENOENT') throw err
  })
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => reply(archiveFixture!))
  service.startLocalModelDownload('github')
  expect(await jobCompleted()).toMatchObject({
    installed: true, usable: true, job: { source: 'github', status: 'completed', percent: 100 },
  })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(await readdir(root)).toEqual([service.localModelId])
})
