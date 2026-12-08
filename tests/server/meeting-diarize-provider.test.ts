import { expect, it, vi } from 'vitest'
import { paraformerDiarization } from '../../packages/server/src/modules/meetings/diarize-provider'
import { ossObject, type OssSettings } from '../../packages/server/src/modules/meetings/oss-object'

const oss: OssSettings = {
  bucket: 'fixture-bucket', region: 'cn-hangzhou', accessKey: 'FixtureKey', secret: 'FixtureSecret',
  securityToken: 'FixtureToken', prefix: 'fixed/path',
}
const dashscope = new URL('https://dashscope.aliyuncs.com')
const result = new URL('https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/result/signed.json?Signature=fixture')
const taskId = 'fixture-task'
const key = 'fixture-dashscope-key'
const answer = { transcripts: [{ sentences: [{ text: '第一句话', begin_time: 10, end_time: 130, speaker_id: 0 }] }] }

type Phase = 'upload' | 'submit' | 'poll' | 'result' | 'cleanup'
type Transport = (phase: Phase, url: URL, options: RequestInit) => Response | Promise<Response> | undefined

function fixture(override?: Transport) {
  const calls: Phase[] = []
  const request = vi.fn<typeof fetch>(async (uri, options = {}) => {
    const url = new URL(String(uri))
    expect(options.redirect).toBe('error')
    const phase = options.method === 'PUT' ? 'upload'
      : options.method === 'POST' ? 'submit'
        : options.method === 'DELETE' ? 'cleanup'
          : url.origin === dashscope.origin ? 'poll' : 'result'
    calls.push(phase)
    const selected = override?.(phase, url, options)
    if (selected) return selected
    if (phase === 'upload' || phase === 'cleanup') return new Response(null, { status: phase === 'upload' ? 200 : 204 })
    if (phase === 'submit') return Response.json({ output: { task_id: taskId, task_status: 'PENDING' } })
    if (phase === 'poll') return Response.json({ output: { task_id: taskId, task_status: 'SUCCEEDED',
      results: [{ subtask_status: 'SUCCEEDED', transcription_url: result.href }] } })
    return Response.json(answer)
  })
  return { request, calls, transcribe: paraformerDiarization(dashscope, key, oss, request, 0) }
}

it('uses a private OSS object and a short-lived signed read, then downloads and cleans up the exact task', async () => {
  let filename = ''
  let polls = 0
  const { transcribe, calls } = fixture((phase, url, options) => {
    const headers = new Headers(options.headers)
    if (phase === 'upload') {
      expect(url.hostname).toBe('fixture-bucket.oss-cn-hangzhou.aliyuncs.com')
      expect(url.pathname).toMatch(/^\/fixed\/path\/[a-f0-9-]+\.wav$/)
      filename = url.pathname
      expect(headers.get('x-oss-object-acl')).toBe('private')
      expect(headers.get('x-oss-security-token')).toBe(oss.securityToken)
      expect(headers.get('authorization')).toMatch(/^OSS4-HMAC-SHA256 Credential=FixtureKey\//)
      const wav = Buffer.from(options.body as Uint8Array)
      expect(wav.subarray(0, 4).toString()).toBe('RIFF')
      expect(wav.readUInt32LE(24)).toBe(16000)
      expect(wav.readUInt16LE(22)).toBe(1)
      expect(wav.subarray(44)).toEqual(Buffer.alloc(3200, 42))
    } else if (phase === 'submit') {
      expect(url.pathname).toBe('/api/v1/services/audio/asr/transcription')
      expect(headers.get('authorization')).toBe(`Bearer ${key}`)
      expect(headers.get('x-dashscope-async')).toBe('enable')
      const body = JSON.parse(options.body as string)
      expect(body).toMatchObject({ model: 'paraformer-v2', parameters: { channel_id: [0], diarization_enabled: true, speaker_count: 2 } })
      const download = new URL(body.input.file_urls[0])
      expect(download.pathname).toBe(filename)
      expect(download.host).toBe('fixture-bucket.oss-cn-hangzhou.aliyuncs.com')
      expect(download.searchParams.get('x-oss-expires')).toBe('300')
      expect(download.searchParams.get('x-oss-signature')).toMatch(/^[\da-f]{64}$/)
    } else if (phase === 'poll') {
      expect(url.pathname).toBe(`/api/v1/tasks/${taskId}`)
      expect(headers.get('authorization')).toBe(`Bearer ${key}`)
      if (polls++ === 0) return Response.json({ output: { task_id: taskId, task_status: 'RUNNING' } })
    } else if (phase === 'cleanup') {
      expect(url.pathname).toBe(filename)
      expect(headers.get('authorization')).toMatch(/^OSS4-HMAC-SHA256 Credential=FixtureKey\//)
      expect(headers.has('x-oss-object-acl')).toBe(false)
    } else {
      expect(url.href).toBe(result.href)
      expect(headers.has('authorization')).toBe(false)
    }
  })
  await expect(transcribe(Buffer.alloc(3200, 42), 2, new AbortController().signal)).resolves.toEqual([
    { text: '第一句话', begin_ms: 10, end_ms: 100, speaker_id: 0 },
  ])
  expect(calls).toEqual(['upload', 'submit', 'poll', 'poll', 'result', 'cleanup'])
})

it('deletes the temporary object after task failures and refuses a result URL outside DashScope OSS', async () => {
  const failures: [Phase, () => Response, number][] = [
    ['upload', () => new Response(null, { status: 429 }), 429],
    ['submit', () => Response.json({ output: { task_id: 'bad' } }), 502],
    ['poll', () => Response.json({ output: { task_id: 'mismatched-task', task_status: 'SUCCEEDED' } }), 502],
    ['poll', () => Response.json({ output: { task_id: taskId, task_status: 'FAILED' } }), 502],
    ['poll', () => Response.json({ output: { task_id: taskId, task_status: 'SUCCEEDED', results: [{ subtask_status: 'FAILED' }] } }), 502],
    ['poll', () => Response.json({ output: { task_id: taskId, task_status: 'SUCCEEDED',
      results: [{ subtask_status: 'SUCCEEDED', transcription_url: 'https://wrong.example/result.json' }] } }), 502],
    ['result', () => new Response(' '.repeat(1024 * 1024 + 1)), 502],
    ['result', () => new Response('not JSON'), 502],
    ['result', () => Response.json({ transcripts: [{ sentences: [{ text: 'invalid', begin_time: 120, end_time: 20, speaker_id: 0 }] }] }), 502],
  ]
  for (const [phaseToFail, response, status] of failures) {
    const { transcribe, calls } = fixture(phase => phase === phaseToFail ? response() : undefined)
    await expect(transcribe(Buffer.alloc(3200), undefined, new AbortController().signal)).rejects.toMatchObject({ status })
    expect(calls.at(-1)).toBe('cleanup')
    if (phaseToFail !== 'result') expect(calls).not.toContain('result')
  }
})

it('uses a fresh cleanup deadline after cancellation and avoids uploading when already cancelled', async () => {
  const stop = new AbortController()
  const { calls, transcribe } = fixture((phase, _url, options) => {
    if (phase === 'submit') {
      stop.abort()
      options.signal?.throwIfAborted()
    }
    if (phase === 'cleanup') expect(options.signal?.aborted).toBe(false)
  })
  await expect(transcribe(Buffer.alloc(3200), undefined, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(calls).toEqual(['upload', 'submit', 'cleanup'])
  calls.length = 0
  await expect(transcribe(Buffer.alloc(3200), undefined, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(calls).toEqual([])
})

it('treats a silent result as success and never sends a speaker count for auto detection', async () => {
  const { transcribe, calls } = fixture((phase, _url, options) => {
    if (phase === 'submit') expect(JSON.parse(options.body as string).parameters).toEqual({ channel_id: [0], diarization_enabled: true })
    if (phase === 'result') return Response.json({ transcripts: [] })
    if (phase === 'cleanup') return new Response(null, { status: 404 })
  })
  await expect(transcribe(Buffer.alloc(3200), undefined, new AbortController().signal)).resolves.toEqual([])
  expect(calls).toEqual(['upload', 'submit', 'poll', 'result', 'cleanup'])
})

it('signs OSS header requests and presigned downloads with and without a security token', () => {
  const now = new Date('2025-04-11T06:41:24Z')
  // Reference vectors produced independently with Alibaba's oss2 2.19.1 ProviderAuthV4.
  for (const [securityToken, putSignature, deleteSignature, getSignature] of [
    ['FixtureToken', 'e61593170d370619f5211fd3b54538ca0548d7b030037dc294d494e664a38e81',
      'ad636e5a4f2e189d0eafa73dbc404857c313c200e4f4505b1d302dabc66382c9', 'd802dc54ab4907f141fc1ae3cc2a504b067cb2f8d70407c12a37650d9ebbf846'],
    ['', 'bf20a4815b7469984fd7937230e654eed8802b57369652ccb9ce5a16eb377d1a',
      'e0a95c35e12a71665faa804040b88194bb42167eed597947c16eba62a74a5664', 'bb585960266b8bf167a82fae0579ce60c1287646599997304d415a2d4eee632b'],
  ]) {
    const object = ossObject({ ...oss, securityToken }, 'a.wav')
    const upload = new Headers(object.headers('PUT', now))
    const remove = new Headers(object.headers('DELETE', now))
    const signed = object.downloadUrl(now)
    expect(upload.get('x-oss-date')).toBe('20250411T064124Z')
    expect(upload.get('x-oss-security-token')).toBe(securityToken || null)
    expect(remove.get('x-oss-security-token')).toBe(securityToken || null)
    expect(signed.searchParams.get('x-oss-security-token')).toBe(securityToken || null)
    expect(upload.get('authorization')).toMatch(new RegExp(`Signature=${putSignature}$`))
    expect(remove.get('authorization')).toMatch(new RegExp(`Signature=${deleteSignature}$`))
    expect(signed.searchParams.get('x-oss-signature')).toBe(getSignature)
    expect(signed.href).not.toContain(oss.secret)
  }
})
