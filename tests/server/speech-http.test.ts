import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import { link, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { pcmWave } from '../../packages/server/src/modules/speech/audio'

const audioPath = '/api/studio/stt/transcribe'
const settingsPath = '/api/studio/stt/settings'
const localPath = '/api/studio/stt/local-stream'
const modelFixture = process.env.QUANT_SPEC02_MODEL_FIXTURE
const modelId = 'sherpa-onnx-streaming-zipformer-bilingual-zh-en-int8-2023-02-20'
const wav = pcmWave(Buffer.alloc(3200, 1)).bytes

let directory: string
let studio: Server
let provider: Server
let request: (path: string, options?: RequestInit, token?: string | null, profile?: string) => Promise<Response>
let owner: string
let delegated: string
let secondOwner: string
let upstream: string
let mode = 'success'
let calls = 0
let lastAuthorization: string | undefined
let lastHeaders: import('node:http').IncomingHttpHeaders
let lastPath: string | undefined
let lastMultipart = ''
let notifyRequest: (() => void) | undefined
let notifyClose: (() => void) | undefined

async function listen(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Fixture did not listen')
  return `http://127.0.0.1:${address.port}`
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quant-speech-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(directory, 'studio'))
  vi.stubEnv('HERMES_HOME', join(directory, 'hermes'))
  await mkdir(join(directory, 'hermes', 'profiles', 'sales'), { recursive: true })
  await mkdir(join(directory, 'hermes', 'profiles', 'private'), { recursive: true })

  provider = createServer(async (req, res) => {
    calls += 1
    lastAuthorization = req.headers.authorization
    lastHeaders = req.headers
    lastPath = req.url
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    lastMultipart = Buffer.concat(chunks).toString('latin1')
    const current = mode
    if (current === 'stall') {
      res.once('close', () => notifyClose?.())
      notifyRequest?.()
      return
    }
    if (current === 'redirect') {
      res.writeHead(307, { location: `${upstream}/private-target` }).end()
      return
    }
    if (current === 'doubao' || current === 'doubao-silence') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-api-status-code': current === 'doubao' ? '20000000' : '20000003' })
      res.end(current === 'doubao' ? JSON.stringify({ result: { text: '测试语音' } }) : '')
      return
    }
    const status = current === 'throttle' ? 429 : 200
    const body = current === 'invalid' ? '<html>fixture-key</html>'
      : JSON.stringify({ text: current === 'silence' ? '   ' : '测试语音', language: 'zh' })
    res.writeHead(status, { 'content-type': 'application/json' }).end(body)
  })
  upstream = await listen(provider)
  vi.stubEnv('QUANT_STT_PRIVATE_ORIGINS', upstream)
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const creds = { salt: 'fixture', password_hash: 'fixture', created_at: Date.now() }
  const superAdmin = createAccount({ ...creds, username: 'owner' }, 'super_admin', 'active', [], 'sales')
  owner = (await issueLoginSession(superAdmin))!
  secondOwner = (await issueLoginSession(superAdmin))!
  const delegate = createAccount({ ...creds, username: 'delegate' }, 'admin', 'active', ['sales'], 'sales')
  delegated = (await issueLoginSession(delegate))!
  studio = createHttpApp('test-bootstrap-token', directory).listen(0, '127.0.0.1')
  await once(studio, 'listening')
  const address = studio.address()
  if (!address || typeof address === 'string') throw new Error('Studio did not listen')
  request = (path, options = {}, token = owner, profile = 'sales') => {
    const headers = new Headers(options.headers)
    if (token) headers.set('authorization', `Bearer ${token}`)
    if (profile) headers.set('x-hermes-profile', profile)
    return fetch(`http://127.0.0.1:${address.port}` + path, {
      ...options, headers, signal: options.signal ?? AbortSignal.timeout(10_000),
    })
  }
})

afterAll(async () => {
  const { closeLocalSessions } = await import('../../packages/server/src/modules/speech/local-sessions')
  const { closeLocalWorkers } = await import('../../packages/server/src/modules/speech/providers/local-worker')
  const { closeDb } = await import('../../packages/server/src/db')
  closeLocalSessions()
  closeLocalWorkers()
  for (const server of [studio, provider]) {
    if (!server?.listening) continue
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  closeDb()
  if (directory) await rm(directory, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function json(method: string, body: object): RequestInit {
  return { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
}

function form(bytes: Buffer = wav, input: Record<string, string> = {}, name = 'audio', type = 'audio/wav'): RequestInit {
  const body = new FormData()
  body.set(name, new Blob([new Uint8Array(bytes)], { type }), 'recording.wav')
  for (const [key, value] of Object.entries(input)) body.set(key, value)
  return { method: 'POST', body }
}

async function saveProvider() {
  return request(settingsPath + '/custom', json('PUT', {
    settings: { baseUrl: upstream + '/v1', model: 'fixture-model', baseUrlPresets: [upstream + '/v1', upstream + '/v1/'] },
    secrets: { apiKey: 'fixture-key' }, activeProvider: 'custom',
  }))
}

it('matches browser upload fields, legacy alias and the profile proxy while isolating settings and credentials', async () => {
  expect((await request(audioPath, form(wav, { provider: 'custom' }), null)).status).toBe(401)
  expect((await request(settingsPath + '/custom', json('PUT', {}), delegated)).status).toBe(403)
  expect(await (await saveProvider()).json()).toMatchObject({ provider: 'custom', secrets: { apiKey: '[stored]' } })
  const settings = await request(settingsPath, {}, delegated)
  expect(settings.headers.get('cache-control')).toBe('no-store')
  expect(await settings.json()).toMatchObject({ activeProvider: 'custom', providers: [{ secrets: { apiKey: '[stored]' } }] })
  expect(await (await request(settingsPath, {}, owner, 'private')).json()).toEqual({ providers: [], activeProvider: null })
  expect((await request(settingsPath, {}, delegated, 'private')).status).toBe(403)

  const legacy = await request('/api/hermes/stt/transcribe', form(wav, { provider: 'custom', language: 'zh', prompt: '词汇' }), delegated)
  expect(legacy.status).toBe(200)
  expect(legacy.headers.get('x-hermes-studio-canonical-path')).toBe(audioPath)
  expect(await legacy.json()).toMatchObject({ text: '测试语音', provider: 'custom', model: 'fixture-model', language: 'zh', durationMs: expect.any(Number) })
  expect(lastAuthorization).toBe('Bearer fixture-key')
  expect(lastMultipart).toContain('name="file"; filename="recording.wav"')
  expect(lastMultipart).toContain('name="model"')
  expect(lastMultipart).toContain('name="language"')
  expect(lastMultipart).toContain('name="prompt"')

  const proxy = '/api/studio/voice/proxy/sales/v1/audio/transcriptions'
  expect(await (await request(proxy, form(wav, {}, 'file'), delegated)).json()).toEqual({ text: '测试语音' })
  expect((await request(proxy.replace('/sales/', '/unknown/'), form(wav, {}, 'file'), owner, '')).status).toBe(404)
  expect((await request(proxy.replace('/sales/', '/private/'), form(wav, {}, 'file'), delegated, '')).status).toBe(403)
  expect((await request(proxy, form(wav, {}, 'file'), owner, 'private')).status).toBe(403)
  mode = 'silence'
  try {
    const empty = await request(proxy, form(wav, { response_format: 'text' }, 'file'), delegated)
    expect(empty.status).toBe(200)
    expect(empty.headers.get('content-type')).toContain('text/plain')
    expect(await empty.text()).toBe('')
  } finally {
    mode = 'success'
  }
  const deleted = await request(settingsPath + '/custom/base-url-preset?url=' + encodeURIComponent(upstream + '/v1'), { method: 'DELETE' })
  expect(await deleted.json()).toMatchObject({ success: true, setting: { settings: { baseUrlPresets: [] } } })
  expect(await (await request(settingsPath + '/custom/secret/apiKey', { method: 'DELETE' })).json())
    .toMatchObject({ success: true, setting: { secrets: {} } })
  expect(await (await request(settingsPath + '/custom', { method: 'DELETE' })).json())
    .toEqual({ success: true, deleted: true, activeProvider: null })
})

it('keeps the device prompt redirect and authenticated status contract while serving only bundled audio', async () => {
  const status = '/api/studio/stt/profile-status'
  const missingAudio = `${status}/missing-audio`
  expect(await (await request(status, {}, delegated, 'sales')).json()).toEqual({
    profile: 'sales', configured: false, activeProvider: null, reason: 'active_stt_provider_missing',
  })
  const redirect = await request(missingAudio, { redirect: 'manual' }, delegated)
  expect(redirect.status).toBe(302)
  expect(redirect.headers.get('x-hermes-stt-reason')).toBe('active_stt_provider_missing')
  expect(redirect.headers.get('cache-control')).toBe('no-store')
  const path = redirect.headers.get('location')!
  expect(path).toBe('/api/studio/mcu/audio/missing-stt-24k.s16le.pcm')
  for (const url of [path, path.replace('/studio/', '/hermes/')]) {
    const response = await request(url, {}, null)
    expect(response.headers.get('content-type')).toBe('audio/x-pcm')
    const file = await response.arrayBuffer()
    expect(file.byteLength).toBeGreaterThan(48_000)
    expect(file.byteLength % 2).toBe(0)
  }
  expect((await request('/api/studio/mcu/audio/unknown-24k.s16le.pcm', {}, null)).status).toBe(404)
  expect((await saveProvider()).status).toBe(200)
  expect((await request(missingAudio, { redirect: 'manual' }, delegated)).status).toBe(204)
  expect((await request(settingsPath + '/custom', { method: 'DELETE' })).status).toBe(200)
})

it('rejects invalid uploads, redirects and private destinations and cleans up when a login is revoked', async () => {
  expect((await saveProvider()).status).toBe(200)
  const input = { provider: 'custom' }
  const initial = calls
  expect((await request(audioPath, form(Buffer.alloc(0), input))).status).toBe(400)
  expect((await request(audioPath, form(wav))).status).toBe(400)
  expect((await request(audioPath, form(Buffer.from('plain text'), input))).status).toBe(415)
  const clipped = wav.subarray(0, wav.length - 2)
  expect((await request(audioPath, form(clipped, input))).status).toBe(400)
  const duplicate = form(wav, input)
  ;(duplicate.body as FormData).append('provider', 'openai')
  expect((await request(audioPath, duplicate)).status).toBe(400)
  expect((await request(audioPath, form(Buffer.alloc(24 * 1024 * 1024 + 1), input))).status).toBe(413)
  expect((await request(localPath, { method: 'POST' })).status).toBe(503)
  expect(calls).toBe(initial)

  vi.stubEnv('QUANT_STT_PRIVATE_ORIGINS', '')
  expect((await request(audioPath, form(wav, input))).status).toBe(400)
  expect(calls).toBe(initial)
  vi.stubEnv('QUANT_STT_PRIVATE_ORIGINS', upstream)
  mode = 'redirect'
  expect((await request(audioPath, form(wav, input))).status).toBe(502)
  expect(calls).toBe(initial + 1)
  mode = 'invalid'
  const bad = await request(audioPath, form(wav, input))
  expect(bad.status).toBe(502)
  expect(await bad.text()).not.toContain('fixture-key')
  mode = 'throttle'
  expect((await request(audioPath, form(wav, input))).status).toBe(429)
  const gatewayError = await request('/api/studio/voice/proxy/sales/v1/audio/transcriptions', form(wav, {}, 'file'))
  expect(gatewayError.status).toBe(502)
  expect(await gatewayError.json()).toEqual({ error: 'STT provider failed (HTTP 429)' })

  mode = 'stall'
  try {
    const accepted = new Promise<void>(resolve => {
      let opened = 0
      notifyRequest = () => { if (++opened === 2) resolve() }
    })
    const closed = new Promise<void>(resolve => {
      let connections = 0
      notifyClose = () => { if (++connections === 2) resolve() }
    })
    const transcribing = request(audioPath, form(wav, input), secondOwner)
    const alsoTranscribing = request(audioPath, form(wav, input), secondOwner)
    await accepted
    expect((await request(audioPath, form(wav, input), secondOwner)).status).toBe(429)
    expect((await request('/api/auth/logout', { method: 'POST' }, secondOwner)).status).toBe(200)
    expect((await transcribing).status).toBe(403)
    expect((await alsoTranscribing).status).toBe(403)
    await closed
    expect((await request(audioPath, form(wav, input), secondOwner)).status).toBe(401)
  } finally {
    mode = 'success'
    notifyRequest = undefined
    notifyClose = undefined
  }
  expect((await request(audioPath, form(wav, input), owner)).status).toBe(200)
})

it('validates settings edits and keeps credentials on partial updates', async () => {
  const path = settingsPath + '/custom'
  const update = (settings: object) => request(path, json('PUT', settings))
  for (const invalid of [
    { settings: [] }, { settings: { model: 0 } }, { settings: { prompt: 'p'.repeat(4097) } },
    { settings: { baseUrl: 42 } }, { settings: { baseUrl: 'https://test.invalid/' + 'x'.repeat(2048) } },
    { settings: { baseUrl: 'not a URL' } }, { settings: { baseUrl: 'file:///tmp' } },
    { settings: { baseUrl: 'https://user:secret@test.invalid' } }, { settings: { baseUrl: 'https://test.invalid?q=1' } },
    { settings: { baseUrl: 'https://test.invalid#anchor' } },
    { settings: { baseUrlPresets: 'list' } }, { settings: { baseUrlPresets: Array(33).fill(upstream) } },
    { settings: { audioTranscode: 'other' } },
    { secrets: { apiKey: 1 } }, { secrets: { apiKey: 'x'.repeat(4097) } }, { secrets: { apiKey: 'line\nbreak' } },
  ]) {
    expect((await update(invalid)).status).toBe(400)
  }
  expect((await request(path + '/secret/unknown', { method: 'DELETE' })).status).toBe(400)
  expect((await request(settingsPath + '/unknown', json('PUT', {}))).status).toBe(400)
  expect(await (await request(settingsPath + '/doubao/base-url-preset?url=' + encodeURIComponent(upstream), { method: 'DELETE' })).json())
    .toEqual({ success: true, setting: null })
  expect(await (await request(settingsPath + '/doubao/secret/apiKey', { method: 'DELETE' })).json())
    .toEqual({ success: true, setting: null })
  expect((await saveProvider()).status).toBe(200)
  for (const secrets of [undefined, { apiKey: '[stored]' }, { apiKey: ' ' }]) {
    expect(await (await update({ settings: { language: ' en ', baseUrl: '', audioTranscode: 'none' }, secrets })).json())
      .toMatchObject({ secrets: { apiKey: '[stored]' }, settings: { language: 'en', baseUrl: '' } })
  }
  expect(await (await request(settingsPath + '/active', json('PUT', { provider: 'browser' }))).json()).toEqual({ activeProvider: 'browser' })
  expect(await (await request('/api/studio/stt/profile-status')).json()).toMatchObject({ configured: false, reason: 'browser_stt_not_available_for_mcu' })
  const proxy = '/api/studio/voice/proxy/sales/v1/audio/transcriptions'
  expect((await request(proxy, form(wav, {}, 'file'))).status).toBe(409)
  expect((await request(proxy, form(wav, { response_format: 'xml' }, 'file'))).status).toBe(400)
  expect((await request(audioPath, form(wav, { provider: 'custom', language: 'x'.repeat(257) }))).status).toBe(400)
  expect((await request(audioPath, form(wav, { provider: 'custom', language: 'en\0us' }))).status).toBe(400)
  expect((await request('/api/studio/stt/local-model/download', json('POST', { source: 'unknown' }))).status).toBe(400)
  expect(await (await request('/api/studio/stt/local-model')).json()).toMatchObject({ installed: false, usable: false })
  expect((await request(localPath + '/unknown/chunk', { method: 'POST', body: 'bad audio' })).status).toBe(415)
  expect((await request(localPath + '/unknown/chunk', { method: 'POST', body: new Uint8Array(2), headers: { 'content-type': 'audio/x-raw' } })).status).toBe(404)
})

it('requires a replacement credential before changing the provider origin', async () => {
  const path = settingsPath + '/deepinfra'
  const update = (baseUrl: string, apiKey?: string) => request(path, json('PUT', {
    settings: { baseUrl }, secrets: { apiKey },
  }))
  expect((await update('', 'fixture-original-key')).status).toBe(200)
  expect((await update('https://api.deepinfra.com/v1/custom')).status).toBe(200)
  const changed = await update('https://provider.example.test/v1', ' [stored] ')
  expect(changed.status).toBe(409)
  expect(await changed.json()).toEqual({ error: 'Changing the provider origin requires entering its credential again' })
  const list = await (await request(settingsPath)).json()
  expect(list.providers.find((entry: { provider: string }) => entry.provider === 'deepinfra')).toMatchObject({
    settings: { baseUrl: 'https://api.deepinfra.com/v1/custom' }, secrets: { apiKey: '[stored]' },
  })
  expect((await update('https://provider.example.test/v1', 'fixture-replacement-key')).status).toBe(200)
  expect((await update('')).status).toBe(409)
  expect((await request(path + '/secret/apiKey', { method: 'DELETE' })).status).toBe(200)
  expect((await update('')).status).toBe(200)
})

it('uses provider-specific multipart and JSON contracts against a real HTTP fixture', async () => {
  const cases = [
    ['openai', 'audio/transcriptions', 'model', 'language'],
    ['groq', 'audio/transcriptions', 'model', 'language'],
    ['deepinfra', 'audio/transcriptions', 'model', 'language'],
    ['mistral', 'audio/transcriptions', 'model', 'language'],
    ['xai', 'stt', 'keyterm', 'language'],
    ['elevenlabs', 'speech-to-text', 'model_id', 'language_code'],
  ] as const
  for (const [name, path, modelField, languageField] of cases) {
    const saved = await request(settingsPath + '/' + name, json('PUT', {
      settings: { baseUrl: upstream + '/v1', model: 'fixture-model', diarize: 'true', format: 'true', tagAudioEvents: 'false' },
      secrets: { apiKey: 'fixture-key' },
    }))
    expect(saved.status).toBe(200)
    const result = await request(audioPath, form(wav, { provider: name, language: 'zh', prompt: 'fixture term' }), delegated)
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ provider: name, text: '测试语音', model: 'fixture-model' })
    expect(lastPath).toBe('/v1/' + path)
    expect(lastMultipart).toContain(`name="${modelField}"`)
    expect(lastMultipart).toContain(`name="${languageField}"`)
    if (name === 'mistral') {
      expect(lastMultipart).toContain('name="diarize"\r\n\r\ntrue\r\n')
      expect(lastMultipart).toContain('name="timestamp_granularities"\r\n\r\nsegment\r\n')
    }
    if (name === 'elevenlabs') {
      expect(lastHeaders['xi-api-key']).toBe('fixture-key')
      expect(lastHeaders.authorization).toBeUndefined()
      expect(lastMultipart).toContain('name="tag_audio_events"')
    } else {
      expect(lastHeaders.authorization).toBe('Bearer fixture-key')
    }
  }
  expect((await request(settingsPath + '/doubao', json('PUT', {
    settings: { baseUrl: upstream + '/api/v3/auc/bigmodel/recognize' }, secrets: { apiKey: 'fixture-key' },
  }))).status).toBe(200)
  const doubaoAudio = form(wav, { provider: 'doubao', language: 'zh' })
  try {
    mode = 'doubao'
    const result = await request(audioPath, doubaoAudio)
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ provider: 'doubao', text: '测试语音' })
    expect(lastPath).toBe('/api/v3/auc/bigmodel/recognize/flash')
    expect(lastHeaders['x-api-key']).toBe('fixture-key')
    expect(lastHeaders['x-api-resource-id']).toBe('volc.bigasr.auc_turbo')
    expect(JSON.parse(lastMultipart)).toMatchObject({ audio: { data: wav.toString('base64'), language: 'zh' } })
    mode = 'doubao-silence'
    expect(await (await request(audioPath, doubaoAudio)).json()).toMatchObject({ provider: 'doubao', text: '' })
  } finally {
    mode = 'success'
  }
})

it.runIf(Boolean(modelFixture))('uses actual Zipformer for one-shot recordings and session recovery', { timeout: 20_000 }, async () => {
  const { readFile } = await import('node:fs/promises')
  const { localPcm, identifyAudio } = await import('../../packages/server/src/modules/speech/audio')
  const installed = join(directory, 'studio', 'speech-models', modelId)
  await mkdir(installed, { recursive: true })
  for (const name of ['tokens.txt', 'encoder-epoch-99-avg-1.int8.onnx', 'decoder-epoch-99-avg-1.onnx', 'joiner-epoch-99-avg-1.int8.onnx']) {
    await link(join(modelFixture!, name), join(installed, name))
  }
  const sample = await readFile(join(modelFixture!, 'test_wavs-0.wav'))
  const samplePcm = localPcm(identifyAudio(sample, 'audio/wav'))
  const oneShot = await request(audioPath, form(sample, { provider: 'local' }), delegated)
  expect(oneShot.status).toBe(200)
  const one = await oneShot.json() as { text: string }
  expect(one.text).toContain('MONDAY')
  expect(one.text).toContain('星期三')
  const start = await request(localPath, { method: 'POST' }, delegated)
  expect(start.status).toBe(200)
  const { sessionId } = await start.json() as { sessionId: string }
  const chunkPath = `${localPath}/${sessionId}/chunk`
  const finishPath = `${localPath}/${sessionId}/finish`
  const chunk = (pcm: Buffer, sequence: number) => ({
    method: 'POST', body: new Uint8Array(pcmWave(pcm).bytes),
    headers: { 'content-type': 'audio/wav', 'x-audio-sequence': String(sequence) },
  })
  const first = chunk(samplePcm.subarray(0, 32000), 0)
  expect((await request(chunkPath, first, owner, 'private')).status).toBe(404)
  expect((await request(chunkPath, first, owner)).status).toBe(404)
  expect((await request(chunkPath, chunk(samplePcm.subarray(32000, 64000), 1), delegated)).status).toBe(409)
  const received = await request(chunkPath, first, delegated)
  expect(received.status).toBe(200)
  expect(await (await request(chunkPath, first, delegated)).json()).toEqual(await received.json())
  expect((await request(chunkPath, chunk(Buffer.alloc(32000), 0), delegated)).status).toBe(409)
  let sequence = 1
  for (let offset = 32000; offset < samplePcm.length; offset += 19200) {
    const response = await request(chunkPath, chunk(samplePcm.subarray(offset, offset + 19200), sequence), delegated)
    expect(response.status).toBe(200)
    await response.json()
    sequence += 1
  }
  const final = await request(finishPath, { method: 'POST' }, delegated)
  expect(final.status).toBe(200)
  const result = await final.json()
  expect(result).toMatchObject({ sessionId, text: one.text, model: modelId })
  expect(await (await request(finishPath, { method: 'POST' }, delegated)).json()).toEqual(result)
  expect((await request(chunkPath, first, delegated)).status).toBe(409)
  const cancel = await request(localPath, { method: 'POST' }, delegated)
  const cancelPath = `${localPath}/${(await cancel.json() as { sessionId: string }).sessionId}`
  expect(await (await request(cancelPath, { method: 'DELETE' }, delegated)).json()).toEqual({ success: true })
  expect((await request(cancelPath + '/finish', { method: 'POST' }, delegated)).status).toBe(409)
})

it.runIf(Boolean(modelFixture))('normalizes WebM and quiet speech and returns a successful empty response for digital silence', { timeout: 20_000 }, async () => {
  const { readFile } = await import('node:fs/promises')
  const { identifyAudio, localPcm } = await import('../../packages/server/src/modules/speech/audio')
  const sample = await readFile(join(modelFixture!, 'test_wavs-0.wav'))
  const encoded = spawnSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', 'pipe:0', '-c:a', 'libopus', '-f', 'webm', 'pipe:1',
  ], { input: sample })
  expect(encoded.status, encoded.stderr?.toString()).toBe(0)
  expect((await request(settingsPath + '/local', json('PUT', { settings: { audioTranscode: 'ffmpeg' } }))).status).toBe(200)
  const converted = await request(audioPath, form(encoded.stdout, { provider: 'local' }, 'audio', 'audio/webm'), delegated)
  expect(converted.status).toBe(200)
  expect(await converted.json()).toMatchObject({ text: expect.stringContaining('MONDAY'), provider: 'local' })
  const quiet = Buffer.from(localPcm(identifyAudio(sample, 'audio/wav')))
  for (let offset = 0; offset < quiet.length; offset += 2) {
    quiet.writeInt16LE(Math.round(quiet.readInt16LE(offset) / 64), offset)
  }
  const quietSpeech = await request(audioPath, form(quiet, { provider: 'local' }, 'audio', 'audio/pcm'), delegated)
  expect(quietSpeech.status).toBe(200)
  expect(await quietSpeech.json()).toMatchObject({ text: expect.stringContaining('MONDAY'), provider: 'local' })
  const silence = await request(audioPath, form(pcmWave(Buffer.alloc(32000)).bytes, { provider: 'local' }), delegated)
  expect(silence.status).toBe(200)
  expect(await silence.json()).toMatchObject({ text: '', provider: 'local' })
})
