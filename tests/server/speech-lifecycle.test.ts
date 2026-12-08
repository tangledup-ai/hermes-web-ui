import { EventEmitter } from 'node:events'
import type { Context } from 'koa'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  cancelLocalSession, closeLocalSessions, feedLocalSession, finishLocalSession, maxChunkBytes, openLocalSession,
} from '../../packages/server/src/modules/speech/local-sessions'
import { pcmLimit } from '../../packages/server/src/modules/speech/audio'
import { runSpeechRequest, speechProfile } from '../../packages/server/src/modules/speech/request-scope'

const fixture = vi.hoisted(() => ({
  call: vi.fn(), cancel: vi.fn(), directory: vi.fn(), active: vi.fn(), lookup: vi.fn(),
  track: vi.fn(), untrack: vi.fn(),
}))
vi.mock('../../packages/server/src/modules/speech/local-model', () => ({
  localModelId: 'fixture-model', modelDirectory: fixture.directory,
}))
vi.mock('../../packages/server/src/modules/speech/providers/local-worker', () => ({
  localWorker: { call: fixture.call, cancel: fixture.cancel },
}))
vi.mock('../../packages/server/src/modules/studio/services/login-sessions', () => ({
  currentLoginIdentity: fixture.lookup,
  isRealtimeSessionActive: fixture.active,
  trackRealtimeSession: fixture.track,
}))
vi.mock('../../packages/server/src/services/hermes/hermes-profile', () => ({
  getActiveProfileName: () => 'default', listProfileNames: () => ['default', 'sales'],
}))

function context(id?: number, query: Record<string, unknown> = {}, header = ''): Context {
  const login = id === undefined ? undefined : {
    user: { id, role: 'admin', profiles: '["sales"]' },
    sessionId: 'login-' + id,
  }
  return {
    state: { login },
    res: new EventEmitter(),
    query,
    get: () => header,
  } as unknown as Context
}

const signal = new AbortController().signal
const utterance = Buffer.from([1, 0])

beforeEach(() => {
  vi.resetAllMocks()
  fixture.directory.mockResolvedValue('/isolated-model')
  fixture.call.mockResolvedValue('text')
  fixture.track.mockReturnValue(fixture.untrack)
  fixture.active.mockReturnValue(true)
})

afterEach(() => {
  closeLocalSessions()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps silent frames, supports the old unnumbered upload and expires both live and completed sessions', async () => {
  vi.useFakeTimers()
  const ctx = context()
  const created = await openLocalSession(ctx, 'sales', signal)
  const id = created.sessionId
  const [identity, revoke, authorized] = fixture.track.mock.calls[0]
  expect(identity).toBe('bootstrap')
  expect(authorized()).toBe(true)
  fixture.active.mockReturnValue(false)
  expect(authorized()).toBe(false)
  expect((await feedLocalSession(ctx, 'sales', id, Buffer.alloc(2), '', signal)).text).toBe('')
  await expect(feedLocalSession(ctx, 'sales', id, utterance, '1', signal)).rejects.toMatchObject({ status: 400 })
  const done = await finishLocalSession(ctx, 'sales', id, signal)
  expect(done.text).toBe('')
  revoke()
  expect(await finishLocalSession(ctx, 'sales', id, signal)).toEqual(done)
  expect(cancelLocalSession(ctx, 'sales', id)).toEqual({ success: true })
  await vi.advanceTimersByTimeAsync(60_001)
  await expect(finishLocalSession(ctx, 'sales', id, signal)).rejects.toMatchObject({ status: 404 })

  const stale = await openLocalSession(ctx, 'sales', signal)
  await vi.advanceTimersByTimeAsync(60_001)
  expect(fixture.cancel).toHaveBeenCalledWith(stale.sessionId)
  await expect(finishLocalSession(ctx, 'sales', stale.sessionId, signal)).rejects.toMatchObject({ status: 409 })
})

it('enforces the global and per-session quotas before loading the model', async () => {
  const context1 = context(1)
  const first = await openLocalSession(context1, 'sales', signal)
  await openLocalSession(context1, 'sales', signal)
  await expect(openLocalSession(context1, 'sales', signal)).rejects.toMatchObject({ status: 429 })
  for (let user = 2; user < 8; user++) await openLocalSession(context(user), 'sales', signal)
  await expect(openLocalSession(context(8), 'sales', signal)).rejects.toMatchObject({ status: 429 })
  const available = fixture.track.mock.calls[0][2]
  expect(available()).toBe(false)
  fixture.lookup.mockReturnValue(context1.state.login)
  expect(available()).toBe(true)
  fixture.lookup.mockReturnValue({ user: { role: 'admin', profiles: '["default"]' } })
  expect(available()).toBe(false)
  cancelLocalSession(context1, 'sales', first.sessionId)
  await expect(openLocalSession(context(8), 'sales', signal)).resolves.toHaveProperty('sessionId')
})

it('rejects empty, oversize, reordered and evicted frames without damaging session state', async () => {
  const ctx = context(1)
  const id = (await openLocalSession(ctx, 'sales', signal)).sessionId
  const feed = (pcm: Buffer, sequence: string) => feedLocalSession(ctx, 'sales', id, pcm, sequence, signal)
  await expect(feed(Buffer.alloc(0), '0')).rejects.toMatchObject({ status: 400 })
  await expect(feed(utterance, '-1')).rejects.toMatchObject({ status: 400 })
  await expect(feed(utterance, '300')).rejects.toMatchObject({ status: 400 })
  await expect(feed(Buffer.alloc(maxChunkBytes + 2), '0')).rejects.toMatchObject({ status: 413 })
  const frame = Buffer.alloc(maxChunkBytes, 1)
  const frameCount = pcmLimit / maxChunkBytes
  for (let i = 0; i < frameCount; i++) expect((await feed(frame, String(i))).text).toBe('text')
  await expect(feed(frame, '0')).rejects.toMatchObject({ status: 409 })
  await expect(feed(utterance, String(frameCount))).rejects.toMatchObject({ status: 413 })
  expect((await finishLocalSession(ctx, 'sales', id, signal)).text).toBe('text')
})

it('rejects concurrent operations and suppresses native results after cancel', async () => {
  const ctx = context(1)
  const feeding = (await openLocalSession(ctx, 'sales', signal)).sessionId
  const frame = Promise.withResolvers<string>()
  fixture.call.mockReturnValueOnce(frame.promise)
  const pending = feedLocalSession(ctx, 'sales', feeding, utterance, '0', signal)
  await expect(feedLocalSession(ctx, 'sales', feeding, utterance, '1', signal)).rejects.toMatchObject({ status: 409 })
  await expect(finishLocalSession(ctx, 'sales', feeding, signal)).rejects.toMatchObject({ status: 409 })
  cancelLocalSession(ctx, 'sales', feeding)
  frame.resolve('late result')
  await expect(pending).rejects.toMatchObject({ status: 409 })

  const finishing = (await openLocalSession(ctx, 'sales', signal)).sessionId
  const result = Promise.withResolvers<string>()
  fixture.call.mockReturnValueOnce(result.promise)
  const final = finishLocalSession(ctx, 'sales', finishing, signal)
  cancelLocalSession(ctx, 'sales', finishing)
  result.resolve('late result')
  await expect(final).rejects.toMatchObject({ status: 409 })
})

it('closes broken recognizers and bounds expired-session retention', async () => {
  const ctx = context(1)
  fixture.directory.mockRejectedValueOnce(new Error('missing fixture model'))
  await expect(openLocalSession(ctx, 'sales', signal)).rejects.toThrow('missing fixture model')
  const feeding = (await openLocalSession(ctx, 'sales', signal)).sessionId
  fixture.call.mockRejectedValueOnce(new Error('native feed failed'))
  await expect(feedLocalSession(ctx, 'sales', feeding, utterance, '0', signal)).rejects.toThrow('native feed failed')
  const finishing = (await openLocalSession(ctx, 'sales', signal)).sessionId
  fixture.call.mockRejectedValueOnce(new Error('native finalize failed'))
  await expect(finishLocalSession(ctx, 'sales', finishing, signal)).rejects.toThrow('native finalize failed')
  for (let i = 0; i < 129; ++i) {
    const id = (await openLocalSession(ctx, 'sales', signal)).sessionId
    cancelLocalSession(ctx, 'sales', id)
  }
  await expect(finishLocalSession(ctx, 'sales', feeding, signal)).rejects.toMatchObject({ status: 404 })
})

it('enforces profile scope for bootstrap and account identities', () => {
  expect(speechProfile(context())).toBe('default')
  expect(speechProfile(context(undefined, { profile: 'sales' }))).toBe('sales')
  expect(speechProfile(context(undefined, { profile: ['sales'] }))).toBe('default')
  expect(() => speechProfile(context(undefined, {}, 'other'))).toThrow('Profile is not available')
  const loggedIn = context(1)
  expect(() => speechProfile(loggedIn, 'default')).toThrow('Profile is not available')
  expect(() => speechProfile(loggedIn)).toThrow('Profile is not available')
  loggedIn.state.profile = { name: 'sales' }
  expect(speechProfile(loggedIn)).toBe('sales')
  expect(() => speechProfile(context(undefined, {}, 'default'), 'sales')).toThrow('Profile is not available')
  expect(() => speechProfile(context(), 'other')).toThrow('Profile not found')
})

it('cleans up the request quota at the deadline, on disconnect, and after revocation', async () => {
  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  const deferred = Promise.withResolvers<string>()
  const current = runSpeechRequest(context(), 'sales', () => deferred.promise)
  deadline.abort()
  deferred.resolve('late')
  await expect(current).rejects.toMatchObject({ status: 504 })
  timeout.mockRestore()

  const ctx = context(1)
  fixture.lookup.mockReturnValue(ctx.state.login)
  const pending = runSpeechRequest(ctx, 'sales', async () => 'text')
  ctx.res.emit('close')
  await expect(pending).rejects.toMatchObject({ status: 403 })
  fixture.lookup.mockReturnValue(null)
  await expect(runSpeechRequest(ctx, 'sales', async () => 'late')).rejects.toMatchObject({ status: 403 })
  await expect(runSpeechRequest(context(), 'sales', async () => {
    throw new Error('private provider detail')
  })).rejects.toMatchObject({ status: 502, message: 'Speech processing failed' })
  await expect(runSpeechRequest(context(), 'sales', async () => 'text')).resolves.toBe('text')
  expect(fixture.untrack).toHaveBeenCalledTimes(5)
})
