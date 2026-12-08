// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { decodeMeetingReportStream, meetingApi } from '@/api/hermes/meetings'
import { useProfilesStore } from '@/stores/hermes/profiles'

const report = { text: 'Decision [00:01](#meeting-source-2)', transcriptSha256: 'a'.repeat(64),
  method: 'selected', references: [{ index: 2, startMs: 1250 }] }
const archive = { id: 'queued-meeting', title: 'Original account', source: 'browser' as const, createdAt: 1,
  audioDuration: 2, sentences: [{ text: 'Decision', timestamp: 1, startTime: 200 }] }

afterEach(() => {
  vi.unstubAllGlobals()
  setActivePinia(undefined)
  localStorage.clear()
})

it('requires a terminal event before rendering report references', () => {
  const decoded = decodeMeetingReportStream(`: report\r\n\r\ndata: ${JSON.stringify(report)}\r\n\r\ndata: [DONE]\r\n\r\n`)
  expect(decoded).toEqual({ markdown: report.text, transcriptSha256: report.transcriptSha256, method: 'selected', references: report.references })
  expect(() => decodeMeetingReportStream(`data: ${JSON.stringify(report)}\n\n`)).toThrow('did not complete')
  expect(() => decodeMeetingReportStream('data: {}\n\ndata: [DONE]\n\n')).toThrow('Invalid meeting report')
})

it('keeps a meeting request in its original Profile and sends credentials in headers', async () => {
  setActivePinia(createPinia())
  localStorage.setItem('hermes_api_key', 'fixture-jwt')
  const body = new Blob(['audio'], { type: 'audio/webm' })
  const provider = vi.fn().mockResolvedValueOnce({ ok: true, blob: () => Promise.resolve(body) })
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', provider)
  const api = meetingApi('default')
  useProfilesStore().activeProfileName = 'changed'
  const signal = new AbortController().signal

  expect(await api.audio('fixture', signal)).toBe(body)
  expect(await api.report('fixture', signal)).toBeNull()
  expect(provider).toHaveBeenCalledWith('/api/studio/meeting-storage/fixture/audio', {
    signal, headers: { Authorization: 'Bearer fixture-jwt', 'Content-Type': 'application/json', 'X-Hermes-Profile': 'default' },
  })
})

it('does not dispatch an old meeting operation under a replacement login', async () => {
  localStorage.setItem('hermes_api_key', 'original-login')
  const api = meetingApi('default')
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  localStorage.setItem('hermes_api_key', 'replacement-login')

  await expect(api.publish(archive, new Blob(['recording']), new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).not.toHaveBeenCalled()
})

it('lets the browser add the multipart boundary and sends audio and captions under one authenticated request', async () => {
  localStorage.setItem('hermes_api_key', 'fixture-jwt')
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true })))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  await expect(meetingApi('operations').publish(archive, new Blob(['recording'], { type: 'audio/webm' }), signal))
    .resolves.toEqual({ success: true })
  expect(fetch).toHaveBeenCalledOnce()
  const [path, request] = fetch.mock.calls[0]
  expect(path).toBe('/api/studio/meeting-storage/queued-meeting/audio')
  expect(request).toMatchObject({ method: 'POST', signal, headers: { Authorization: 'Bearer fixture-jwt', 'X-Hermes-Profile': 'operations' } })
  expect(request.headers).not.toHaveProperty('Content-Type')
  expect(JSON.parse(request.body.get('metadata'))).toEqual(archive)
  expect(request.body.get('audio')).toMatchObject({ type: 'audio/webm', size: 9 })
})
