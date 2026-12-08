import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { request as httpRequest, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { pcmWave } from '../../packages/server/src/modules/speech/audio'

const gw = vi.hoisted(() => ({ manager: vi.fn(), upstream: vi.fn(), key: vi.fn() }))
vi.mock('../../packages/server/src/services/gateway-bootstrap', () => ({ getGatewayManagerInstance: gw.manager }))

const analysisPath = '/api/studio/speech-practice/omni-analysis'
const reportPath = '/api/studio/speech-practice/report'
const agentPath = '/api/studio/realtime/agent-query'
const downloadPath = '/api/studio/files/download'
const ops = 'language-ops'
const upstream = vi.fn<typeof fetch>()
const realFetch = fetch
const dashKey = 'test-practice-provider'
const audio = pcmWave(Buffer.alloc(3200, 7)).bytes.toString('base64')
const jpeg = Buffer.from([255, 216, 255, 224, 255, 217]).toString('base64')
let root: string
let base: string
let server: Server
let owner: string
let delegate: string
let other: string
let db: typeof import('../../packages/server/src/db')

function app(path: string, opts: RequestInit = {}, token = owner, profile?: string) {
  const headers = new Headers(opts.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (profile) headers.set('X-Hermes-Profile', profile)
  return realFetch(base + path, { ...opts, headers })
}

function post(path: string, body: unknown, token = owner, profile?: string, signal?: AbortSignal) {
  return app(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }, token, profile)
}

function fixture(overrides: object = {}) {
  return { config: { language: 'English', direction: 'conversation', difficulty: 'intermediate', durationMinutes: 15,
    skill: { name: 'interview', criteria: 'clarity' } },
  turns: [{ role: 'user', text: 'Tell me more about the role.' }], feedback: [{ fluency: 80 }],
  audioSegments: [{ index: 6, text: 'Tell me more about the role.', wavBase64: audio }], frames: [jpeg], ...overrides }
}

function sse(body: string) {
  return body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
}

function completion(...chunks: string[]) {
  const output = new TextEncoder().encode(chunks.join(''))
  return new Response(new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < output.length; offset += 7) controller.enqueue(output.slice(offset, offset + 7))
      controller.close()
    },
  }), { headers: { 'Content-Type': 'text/event-stream; charset=UTF-8' } })
}

const goodCompletion = () => completion(
  ': first comment\r\n\r\n',
  'data: {"choices":[{"delta":{"role":"assistant"}}]}\r\n\r\n',
  'data: {"choices":[{"delta":{"content":"## 总结"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":"\\n录音第 6 段"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":""},"finish_reason":"stop"}]}\n\n',
  'data: {"choices":[]}\n\n',
  'data: [DONE]\n\n',
)

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'quant-practice-agent-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(root, 'studio'))
  vi.stubEnv('HERMES_HOME', join(root, 'hermes'))
  vi.stubEnv('DASHSCOPE_REALTIME_API_KEY', dashKey)
  for (const key of ['DASHSCOPE_REALTIME_WS_URL', 'DASHSCOPE_REALTIME_MODEL', 'DASHSCOPE_REALTIME_VOICE', 'DASHSCOPE_API_KEY',
    'MINIMAX_API_KEY', 'MINIMAX_ASR_MODEL', 'MINIMAX_BASE_URL']) vi.stubEnv(key, '')
  await mkdir(join(root, 'hermes', 'profiles', ops), { recursive: true })
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  db = await import('../../packages/server/src/db')
  const credentials = { salt: 'fixture', password_hash: 'fixture', created_at: Date.now() }
  owner = (await issueLoginSession(createAccount({ ...credentials, username: 'practice-owner' }, 'super_admin', 'active', [], 'default')))!
  delegate = (await issueLoginSession(createAccount({ ...credentials, username: 'practice-delegate' }, 'admin', 'active', [ops], ops)))!
  other = (await issueLoginSession(createAccount({ ...credentials, username: 'practice-other' }, 'admin', 'active', [ops], ops)))!
  server = createHttpApp('bootstrap-fixture', root).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})

beforeEach(() => {
  gw.manager.mockReset().mockReturnValue({ getUpstream: gw.upstream, getApiKey: gw.key })
  gw.upstream.mockReset().mockImplementation(profile => `http://gateway-${profile}.fixture.test:8642`)
  gw.key.mockReset().mockImplementation(profile => `gateway-key-${profile}`)
  upstream.mockReset()
  vi.stubGlobal('fetch', upstream)
})

afterEach(() => vi.unstubAllGlobals())

afterAll(async () => {
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  db?.closeDb()
  vi.unstubAllEnvs()
  if (root) await rm(root, { recursive: true, force: true })
})

it('stores scoped Markdown and serves existing download links across restart', async () => {
  const markdown = '# 英语练习\n\n- 原文练习。\n'
  const saved = await post(reportPath, { markdown, suggestedName: '../../英语:面试.md' }, delegate)
  expect(saved.status).toBe(200)
  const item = await saved.json()
  expect(item).toMatchObject({ ok: true, fileName: expect.stringMatching(/英语_面试\.md$/), path: expect.stringMatching(/^studio-report:[a-f\d-]+\.md$/) })
  const url = downloadPath + '?' + new URLSearchParams({ path: item.path, name: item.fileName, profile: ops, token: delegate })
  db.closeDb()
  const result = await app(url, {}, '')
  expect(result.status).toBe(200)
  expect(result.headers.get('Content-Type')).toContain('text/markdown')
  expect(result.headers.get('Cache-Control')).toBe('no-store')
  expect(result.headers.get('Content-Disposition')).toMatch(/^attachment/)
  expect(await result.text()).toBe(markdown)
  expect((await app(url, {}, '')).status).toBe(200)
  expect((await app(url.replace(encodeURIComponent(delegate), encodeURIComponent(other)), {}, '')).status).toBe(404)
  expect((await app(downloadPath + '?' + new URLSearchParams({ path: item.path }), {}, owner)).status).toBe(404)
  expect((await app(url, {}, other)).status).toBe(404)
  expect((await app(downloadPath + '?path=studio-report:../../.env', {}, delegate)).status).toBe(404)
  expect((await app(downloadPath + '?path=studio-report:&&profile=default', {}, delegate)).status).toBe(403)
  expect((await app(downloadPath + '?path=test.md', {}, delegate)).status).toBe(403)
  expect((await app(downloadPath + '?path=' + encodeURIComponent(item.path), {}, '')).status).toBe(401)
})

it('validates report uploads and preserves the default name and character limit', async () => {
  for (const body of [[], { markdown: '' }, { markdown: 12 }, { markdown: 'ok', suggestedName: 2 }]) {
    expect((await post(reportPath, body)).status).toBe(400)
  }
  expect((await post(reportPath, { markdown: '过'.repeat(512 * 1024 + 1) })).status).toBe(413)
  const automatic = await post(reportPath, { markdown: 'ok' })
  expect(await automatic.json()).toMatchObject({ fileName: 'speech-practice-report.md' })
  expect((await app(reportPath, { method: 'POST', body: 'raw' })).status).toBe(415)
  expect((await app(reportPath, { method: 'POST', body: '{', headers: { 'Content-Type': 'application/json' } })).status).toBe(400)
  expect((await post(reportPath + '?profile=default', { markdown: 'a' }, delegate, ops)).status).toBe(403)
  expect((await post(reportPath, { markdown: 'a' }, 'bootstrap-fixture')).status).toBe(401)
})

it('accepts the existing scoped agent-query shape and forwards only the question', async () => {
  upstream.mockResolvedValueOnce(Response.json({ status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: ' A concise reply. ' }] }] }))
  const result = await post(agentPath, { question: ' hello ', profile: 'default', url: 'https://untrusted.example' }, delegate)
  expect(result.status).toBe(200)
  expect(await result.json()).toEqual({ ok: true, text: 'A concise reply.' })
  const [url, init] = upstream.mock.calls[0]
  expect(String(url)).toBe('http://gateway-language-ops.fixture.test:8642/v1/responses')
  expect(init?.headers).toMatchObject({ Authorization: 'Bearer gateway-key-language-ops' })
  expect(JSON.parse(String(init?.body))).toMatchObject({ input: 'hello', stream: false, store: false })
  expect(String(init?.body)).not.toContain('untrusted.example')
  expect(init?.redirect).toBe('error')
  expect((await post(agentPath + '?profile=default', { question: 'hello' }, delegate)).status).toBe(403)
  expect((await post(agentPath + '?profile=default', { question: 'hello' }, owner, ops)).status).toBe(403)
  expect((await post(agentPath, { question: 'hello' }, '')).status).toBe(401)
  for (const question of ['', 42, 'x'.repeat(4001)]) expect((await post(agentPath, { question })).status).toBe(400)
  expect(upstream).toHaveBeenCalledTimes(1)
})

it('does not dispatch to unconfigured Profile gateways and scrubs upstream failures', async () => {
  gw.manager.mockReturnValueOnce(null)
  expect((await post(agentPath, { question: 'q' })).status).toBe(503)
  gw.upstream.mockReturnValueOnce('http://gateway-default.fixture.test:8642')
  gw.key.mockReturnValueOnce('gateway-key-default')
  expect((await post(agentPath, { question: 'q' }, delegate)).status).toBe(503)
  expect(upstream).not.toHaveBeenCalled()

  for (const [response, status] of [
    [new Response('private upstream error', { status: 429 }), 429],
    [new Response('private upstream error', { status: 500 }), 502],
    [new Response('not json'), 502],
    [Response.json({ status: 'failed', output_text: 'private error' }), 502],
    [Response.json({ output_text: '' }), 502],
  ] as const) {
    upstream.mockResolvedValueOnce(response)
    const reply = await post(agentPath, { question: 'q' })
    expect(reply.status).toBe(status)
    expect(await reply.text()).not.toContain('private')
  }
  gw.key.mockReturnValueOnce(null)
  upstream.mockResolvedValueOnce(Response.json({ output_text: 'x'.repeat(20_000) }))
  const result = await post(agentPath, { question: 'q' })
  expect((await result.json()).text).toHaveLength(16_384)
  expect(upstream.mock.calls.at(-1)?.[1]?.headers).not.toHaveProperty('Authorization')
  upstream.mockResolvedValueOnce(Response.json({ output_text: '中'.repeat(6000) }))
  expect(await (await post(agentPath, { question: 'q' })).json()).toEqual({ ok: true, text: '中'.repeat(5461) })
})

it('sends verified media to the official DashScope endpoint and returns streaming or aggregated Markdown', async () => {
  upstream.mockImplementation(async () => goodCompletion())
  const response = await post(analysisPath, fixture({ apiKey: 'from-client-only', stream: true }))
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toContain('text/event-stream')
  expect(response.headers.get('X-Accel-Buffering')).toBe('no')
  expect(sse(await response.text())).toEqual([
    { type: 'meta', model: 'qwen3.5-omni-plus', audioSegments: 1, frames: 1 },
    { type: 'delta', text: '## 总结' }, { type: 'delta', text: '\n录音第 6 段' }, { type: 'done' },
  ])
  const [url, init] = upstream.mock.calls[0]
  expect(String(url)).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
  expect(init?.headers).toMatchObject({ Authorization: `Bearer ${dashKey}` })
  const requestBody = JSON.parse(String(init?.body))
  expect(requestBody).toMatchObject({ model: 'qwen3.5-omni-plus', stream: true, modalities: ['text'], enable_thinking: false })
  expect(requestBody.messages[1].content).toEqual(expect.arrayContaining([
    { type: 'input_audio', input_audio: { data: `data:audio/wav;base64,${audio}`, format: 'wav' } },
    { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg}` } },
  ]))
  expect(requestBody).not.toHaveProperty('tools')
  expect(String(init?.body)).not.toContain('from-client-only')

  const one = await post(analysisPath, fixture())
  expect(await one.json()).toEqual({ ok: true, markdown: '## 总结\n录音第 6 段' })
  const query = await post(analysisPath + '?stream=true', fixture({ frames: [], audioSegments: [] }))
  expect(sse(await query.text())[0]).toEqual({ type: 'meta', model: 'qwen3.5-omni-plus', audioSegments: 0, frames: 0 })
})

it('allows current client uploads above the global JSON limit and uses the assigned Profile credential', async () => {
  const env = join(root, 'hermes', 'profiles', ops, '.env')
  await writeFile(env, 'DASHSCOPE_REALTIME_API_KEY=only-language-ops\nDASHSCOPE_REALTIME_WS_URL=wss://project.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/realtime\n')
  const wav = pcmWave(Buffer.alloc(20 * 32_000)).bytes.toString('base64')
  const data = fixture({ audioSegments: [0, 1].map(index => ({ index, wavBase64: wav })) })
  expect(Buffer.byteLength(JSON.stringify(data))).toBeGreaterThan(1024 * 1024)
  upstream.mockImplementation(async () => goodCompletion())
  try {
    const result = await post(analysisPath, data, delegate)
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ ok: true })
    expect(String(upstream.mock.calls[0][0])).toContain('https://project.ap-southeast-1.maas.aliyuncs.com/')
    expect(upstream.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer only-language-ops' })
  } finally {
    await rm(env)
  }
})

it('rejects cross-Profile and malformed media without calling the provider', async () => {
  for (const payload of [
    null, fixture({ config: null }), fixture({ config: { durationMinutes: 1200 } }),
    fixture({ model: 'qwen3-omni-flash-realtime' }), fixture({ stream: 'true' }), fixture({ turns: [{ role: 'system', text: 'a' }] }),
    fixture({ feedback: ['fake'] }), fixture({ frames: ['https://untrusted.example/frame.jpg'] }),
    fixture({ frames: [42] }), fixture({ frames: ['YQ=='] }), fixture({ frames: Array(7).fill(jpeg) }),
    fixture({ audioSegments: [{ index: -1, wavBase64: audio }] }), fixture({ audioSegments: [{ index: 1, wavBase64: 'YQ==' }] }),
    fixture({ audioSegments: [{ index: 1, wavBase64: audio }, { index: 1, wavBase64: audio }] }),
    fixture({ audioSegments: [], frames: [], turns: [] }),
  ]) {
    const result = await post(analysisPath, payload)
    expect(result.status, JSON.stringify(payload)).toBe(400)
  }
  expect((await post(analysisPath + '?stream=maybe', fixture())).status).toBe(400)
  for (const duration of [21, 22]) {
    const wavBase64 = pcmWave(Buffer.alloc(duration * 32_000)).bytes.toString('base64')
    expect((await post(analysisPath, fixture({ audioSegments: [{ index: 1, wavBase64 }] }))).status).toBe(413)
  }
  expect((await post(analysisPath + '?profile=default', fixture(), delegate, ops)).status).toBe(403)
  expect((await post(analysisPath, fixture({ apiKey: 'override-attempt' }), delegate)).status).toBe(503)
  expect((await post(analysisPath, fixture(), 'bootstrap-fixture')).status).toBe(401)
  expect(upstream).not.toHaveBeenCalled()
})

it('fails closed for incomplete, empty, invalid and unavailable provider streams', async () => {
  for (const receipt of [
    completion('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'),
    completion('data: [DONE]'),
    completion('data: unknown\n\n'),
    completion('data: {"error":{"message":"secret-upstream-statement"}}\n\n'),
    completion('data: {"choices":[{"finish_reason":"length"}]}\n\n'),
    new Response('secret-upstream-statement', { status: 503 }),
    Response.json({ markdown: 'not SSE' }),
  ]) {
    upstream.mockResolvedValueOnce(receipt)
    const result = await post(analysisPath + '?stream=true', fixture())
    expect(result.status).toBe(200)
    const events = sse(await result.text())
    expect(events.at(-1)).toMatchObject({ type: 'error' })
    expect(JSON.stringify(events)).not.toContain('secret-upstream-statement')
    expect(events.some(event => event.type === 'done')).toBe(false)
  }
  upstream.mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
  expect((await post(analysisPath, fixture())).status).toBe(429)
})

it('cancels the active provider call when the browser disconnects', async () => {
  const canceled = Promise.withResolvers<void>()
  upstream.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { canceled.resolve(); reject(init.signal?.reason) }, { once: true })
  }))
  const request = new AbortController()
  const stream = await post(analysisPath, fixture({ stream: true }), owner, undefined, request.signal)
  expect((await stream.body!.getReader().read()).done).toBe(false)
  request.abort()
  await canceled.promise
})


it('keeps persistence errors private', async () => {
  expect((await post(reportPath, { markdown: 'seed' })).status).toBe(200)
  db.getDb()!.exec(`CREATE TRIGGER practice_report_write_failure BEFORE INSERT ON speech_practice_report
    BEGIN SELECT RAISE(ABORT, 'fixture storage location'); END`)
  try {
    const result = await post(reportPath, { markdown: 'proof' })
    expect(result.status).toBe(500)
    expect(await result.json()).toEqual({ ok: false, error: 'Practice report service is unavailable' })
  } finally {
    db.getDb()!.exec('DROP TRIGGER practice_report_write_failure')
  }
})

it('handles unavailable internal agent request state without exposing details', async () => {
  const requests = await import('../../packages/server/src/modules/speech/request-scope')
  const failOnce = vi.spyOn(requests, 'runSpeechRequest').mockRejectedValueOnce(new Error('private runtime address'))
  try {
    const result = await post(agentPath, { question: 'test' })
    expect(result.status).toBe(502)
    expect(await result.json()).toEqual({ ok: false, error: 'Profile agent request failed' })
  } finally {
    failOnce.mockRestore()
  }
})

it('closes an upload rejected before the browser finishes sending a request body', async () => {
  const response = await new Promise<{ status: number | undefined; connection: string | undefined }>((resolve, reject) => {
    const req = httpRequest(base + analysisPath, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'text/plain', 'Content-Length': 100 },
    }, reply => {
      reply.resume()
      reply.on('end', () => resolve({ status: reply.statusCode, connection: reply.headers.connection }))
    })
    req.once('error', reject)
    req.write('a')
  })
  expect(response).toEqual({ status: 415, connection: 'close' })
})

it('drains a large SSE delta before sending the terminal event', async () => {
  const segment = 'a'.repeat(80 * 1024)
  upstream.mockResolvedValueOnce(completion(`data: ${JSON.stringify({ choices: [{ delta: { content: segment } }] })}\n\n`, 'data: [DONE]\n\n'))
  const result = await post(analysisPath, fixture({ stream: true }))
  const events = sse(await result.text())
  expect(events.at(-1)).toEqual({ type: 'done' })
  expect(events[1].text).toHaveLength(segment.length)
})


it('maps the legacy XiaoZhi agent route to the same scoped gateway and honors bounded waits', async () => {
  upstream.mockResolvedValueOnce(Response.json({ output_text: 'Fixture agent answer' }))
  const question = '问'.repeat(4000)
  const result = await post('/api/hermes/realtime/agent-query', { question, profile: ops, timeoutMs: 60_000 }, delegate, ops)
  expect(result.status).toBe(200)
  expect(result.headers.get('Deprecation')).toBe('true')
  expect(result.headers.get('X-Hermes-Studio-Canonical-Path')).toBe(agentPath)
  expect(await result.json()).toEqual({ ok: true, text: 'Fixture agent answer' })
  expect(JSON.parse(String(upstream.mock.calls[0][1]?.body)).input).toBe(question)
  expect(String(upstream.mock.calls[0][0])).toContain('gateway-language-ops')
  for (const timeoutMs of [0, 999, 65_001, '60000', 1500.25]) {
    expect((await post(agentPath, { question: 'test', timeoutMs })).status).toBe(400)
  }
  expect((await post('/api/hermes/realtime/agent-query?profile=default', { question: 'hi' }, delegate, ops)).status).toBe(403)
  expect(upstream).toHaveBeenCalledTimes(1)
})

it('keeps both terminal paths compatible with structured diagnostic arguments and scoped access', async () => {
  const terminal = '/api/studio/realtime/terminal-command'
  const legacy = '/api/hermes/realtime/terminal-command'
  const literal = '$(whoami); test'
  const legacyReply = await post(legacy, { command: '/usr/bin/printf', args: ['%s %%', literal] }, delegate, ops)
  expect(legacyReply.status).toBe(200)
  expect(legacyReply.headers.get('X-Hermes-Studio-Canonical-Path')).toBe(terminal)
  expect(await legacyReply.json()).toMatchObject({ ok: true, exitCode: 0, stdout: literal + ' %', stderr: '', truncated: false })
  expect((await post(legacy, { command: 'echo' }, 'bootstrap-fixture')).status).toBe(401)
  expect((await post(terminal + '?profile=default', { command: 'echo' }, delegate, ops)).status).toBe(403)
  expect((await post(terminal + '?profile=default', { command: 'echo' }, owner, ops)).status).toBe(403)
  expect(await (await post(terminal, { command: 'pwd' }, delegate, ops)).json()).toMatchObject({ stdout: join(root, 'hermes', 'profiles', ops) + '\n' })
  expect((await post(terminal, { command: 'pwd', args: ['ignored'] })).status).toBe(400)
  expect(await (await post(terminal, { command: 'uname', args: ['-srm'] })).json()).toMatchObject({ stdout: expect.stringMatching(/\S/) })
  expect(await (await post(terminal, { command: 'uname' })).json()).toMatchObject({ stdout: expect.stringMatching(/\S/) })
  expect(await (await post(terminal, { command: 'echo', args: ['-n', 'sample'] })).json()).toMatchObject({ stdout: 'sample' })
  expect(await (await post(terminal, { command: 'echo' })).json()).toMatchObject({ stdout: '\n' })
  expect((await post(terminal, { command: 'uname', args: ['--invalid'] })).status).toBe(400)
  expect((await post(terminal, { command: 'printf', args: ['%q'] })).status).toBe(400)
  expect(await (await post(terminal, { command: 'printf', args: ['%s'] })).json()).toMatchObject({ stdout: '' })
  expect(await (await post(terminal, { command: 'echo', args: ['中'.repeat(1100)] })).json()).toMatchObject({ stdout: '中'.repeat(1024), truncated: true })
  expect(await (await post(terminal, { command: 'echo', args: ['a' + '中'.repeat(1100)] })).json()).toMatchObject({ stdout: 'a' + '中'.repeat(1023), truncated: true })
  for (const payload of [null, [], { command: false }, { command: 'echo', timeoutMs: 7000 }, { command: 'echo', args: '-a' },
    { command: 'ls', args: ['\0'] }, { command: 'ls', args: Array(65).fill('a') }, { command: 'ls', args: ['x'.repeat(4001)] },
    { command: 'ls', args: ['docs', 'other'] }]) {
    expect((await post(terminal, payload)).status).toBe(400)
  }
  for (const command of ['sh', 'curl', '/tmp/printf', 'env', 'printf hi']) {
    expect((await post(terminal, { command })).status).toBe(403)
  }
})

it('limits diagnostics to visible directories within the authorized Profile', async () => {
  const terminal = '/api/studio/realtime/terminal-command'
  const profile = join(root, 'hermes', 'profiles', ops)
  const documents = join(profile, 'notes')
  await mkdir(documents)
  await mkdir(join(profile, '.private'))
  await mkdir(join(profile, 'profiles'))
  await writeFile(join(documents, 'hello.txt'), 'No file content returned')
  await writeFile(join(documents, '.private'), 'Private value')
  await writeFile(join(profile, 'auth.json'), 'Private credential')
  await symlink(join(profile, '.private'), join(profile, 'hidden-link'))
  await symlink(root, join(profile, 'outside-link'))
  const listed = await post(terminal, { command: 'ls', args: ['-1'] }, delegate, ops)
  expect(await listed.json()).toMatchObject({ stdout: 'notes\n' })
  expect(await (await post(terminal, { command: 'ls', args: ['notes'] }, delegate, ops)).json()).toMatchObject({ stdout: 'hello.txt\n' })
  for (const path of ['../', '.private', 'outside-link', 'hidden-link', 'profiles', '/var', 'notes/../auth.json', '--recursive', 'C:\\Windows']) {
    expect((await post(terminal, { command: 'ls', args: [path] }, delegate, ops)).status, path).toBe(403)
  }
  for (const path of ['missing', 'notes/hello.txt']) {
    expect((await post(terminal, { command: 'ls', args: [path] }, delegate, ops)).status).toBe(404)
  }
})


it('uses a named Profile prefix and its own credential on a multiplexed Hermes gateway', async () => {
  gw.upstream.mockReturnValue('http://gateway-shared.fixture.test:8642')
  gw.key.mockReturnValueOnce(null)
  expect((await post(agentPath, { question: 'hi' }, delegate)).status).toBe(503)
  expect(upstream).not.toHaveBeenCalled()
  upstream.mockResolvedValueOnce(Response.json({ output_text: 'Isolated profile response' }))
  const response = await post(agentPath, { question: 'hi' }, delegate)
  expect(await response.json()).toEqual({ ok: true, text: 'Isolated profile response' })
  expect(String(upstream.mock.calls[0][0])).toBe('http://gateway-shared.fixture.test:8642/p/language-ops/v1/responses')
  expect(upstream.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer gateway-key-language-ops' })
  upstream.mockResolvedValueOnce(new Response(null, { status: 404 }))
  expect((await post(agentPath, { question: 'hi' }, delegate)).status).toBe(502)
  expect(upstream).toHaveBeenCalledTimes(2)
  expect(upstream.mock.calls.every(([url]) => String(url).includes('/p/language-ops/'))).toBe(true)
})
