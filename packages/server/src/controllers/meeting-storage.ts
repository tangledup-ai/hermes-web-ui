import type { Context } from 'koa'
import { setTimeout as delay } from 'node:timers/promises'
import { audioRange, browserRecordingMetadata, deviceMetadata, meetingSentences, validateDeviceWebm } from '../modules/meetings/archive-input'
import { deleteArchivedMeeting, deviceAudioSize, hasStagedDeviceMeeting, prepareDeviceUpload, publishedDeviceMetadata, publishDeviceRecording, readDeviceAudio, stageDeviceMeeting, stageDeviceTranscript } from '../modules/meetings/device-archive'
import { meetingScope } from '../modules/meetings/http-scope'
import { browserAudioBytes, browserAudioInfo, browserRecordingReceipt, listMeetingIds, listMeetingSummaries, loadMeeting, publishBrowserRecording, storeBrowserAudio, storeMeeting } from '../modules/meetings/metadata'
import { validMeetingId } from '../modules/meetings/meeting-id'
import { audioLimit, identifyAudio } from '../modules/speech/audio'
import { SpeechError } from '../modules/speech/errors'
import { parseRecording, readRecordingBytes } from '../modules/speech/recording-request'
import { runSpeechRequest } from '../modules/speech/request-scope'

export { getMeetingReport } from './meeting-report'

function meetingResource(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  const id = ctx.params.meetingId
  if (!validMeetingId(id)) {
    ctx.status = 400
    ctx.body = { error: 'Invalid meeting ID' }
    return
  }
  return { ...scope, id }
}

function handleError(ctx: Context, err: unknown): void {
  if (!(err instanceof SpeechError)) throw err
  if (!ctx.req.complete) ctx.set('Connection', 'close')
  ctx.status = err.status
  ctx.body = { error: err.message }
}

export function listMeetings(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  if (ctx.query.view === 'summary') {
    const details = listMeetingSummaries(scope.userId, scope.profile)
    ctx.body = { meetings: details.map(detail => detail.id), details }
    return
  }
  ctx.body = { meetings: listMeetingIds(scope.userId, scope.profile) }
}

export function getMeeting(ctx: Context) {
  const resource = meetingResource(ctx)
  if (!resource) return
  const meeting = loadMeeting(resource.userId, resource.profile, resource.id)
  if (!meeting) {
    ctx.status = 404
    ctx.body = { error: 'Meeting not found' }
    return
  }
  ctx.body = meeting
}

export function saveMeeting(ctx: Context) {
  const resource = meetingResource(ctx)
  if (!resource) return
  const data = ctx.request.body as Record<string, unknown>
  if (!ctx.is('application/json') || !ctx.request.rawBody || Array.isArray(data) ||
      (data.id !== undefined && data.id !== resource.id)) {
    ctx.status = 400
    ctx.body = { error: 'Meeting metadata must match the requested meeting ID' }
    return
  }
  try {
    if (ctx.get('X-Keli-Device') === 'h618') stageDeviceMeeting(resource, resource.id, deviceMetadata(data))
    else {
      if (hasStagedDeviceMeeting(resource, resource.id)) throw new SpeechError(409, 'Meeting archive is still being uploaded')
      const existing = loadMeeting(resource.userId, resource.profile, resource.id)
      const device = publishedDeviceMetadata(resource, resource.id) ?? (existing?.source === 'h618' ? existing : undefined)
      if (device) {
        // Report and speaker edits are editable. The recording's original capture details come from the archive.
        const { source, createdAt, markers, captureStatus } = device
        storeMeeting(resource.userId, resource.profile, resource.id, { ...existing, ...data, source, createdAt, markers, captureStatus })
      } else {
        if (data.source === 'h618') throw new SpeechError(409, 'H618 recordings require a device archive')
        storeMeeting(resource.userId, resource.profile, resource.id, data)
      }
    }
    ctx.body = { success: true }
  } catch (err) {
    handleError(ctx, err)
  }
}

export function deleteMeeting(ctx: Context) {
  const resource = meetingResource(ctx)
  if (!resource) return
  deleteArchivedMeeting(resource, resource.id)
  ctx.state.meetingLive.remove(resource, resource.id)
  ctx.body = { success: true }
}

export function getMeetingTranscript(ctx: Context) {
  const resource = meetingResource(ctx)
  if (!resource) return
  const meeting = loadMeeting(resource.userId, resource.profile, resource.id)
  if (!meeting) return handleError(ctx, new SpeechError(404, 'Meeting not found'))
  ctx.body = { sentences: Array.isArray(meeting.sentences) ? meeting.sentences : [] }
}

export function saveMeetingTranscript(ctx: Context) {
  const resource = meetingResource(ctx)
  if (!resource) return
  try {
    const sentences = meetingSentences(ctx.request.body)
    if (ctx.get('X-Keli-Device') === 'h618') stageDeviceTranscript(resource, resource.id, sentences)
    else {
      const meeting = loadMeeting(resource.userId, resource.profile, resource.id)
      if (!meeting) throw new SpeechError(404, 'Meeting not found')
      storeMeeting(resource.userId, resource.profile, resource.id, { ...meeting, sentences })
    }
    ctx.body = { success: true }
  } catch (err) {
    handleError(ctx, err)
  }
}

export async function uploadDeviceRecording(ctx: Context) {
  const resource = meetingResource(ctx)
  if (!resource) return
  try {
    if (ctx.get('X-Keli-Device') !== 'h618') throw new SpeechError(403, 'H618 recording header is required')
    const key = ctx.get('X-Keli-Idempotency-Key')
    if (!validMeetingId(key)) throw new SpeechError(400, 'Invalid recording idempotency key')
    if (!ctx.request.is('audio/webm')) throw new SpeechError(415, 'Expected audio/webm')
    const staged = prepareDeviceUpload(resource, resource.id, key)
    const audio = await runSpeechRequest(ctx, resource.profile, signal => readRecordingBytes(ctx.req, audioLimit, signal))
    if (!audio.length) throw new SpeechError(400, 'Audio is required')
    if (!staged.idempotency_key) validateDeviceWebm(audio)
    const { receipt, published } = publishDeviceRecording(resource, resource.id, key, audio, staged)
    if (published) ctx.state.meetingLive.saved(resource, resource.id, published.startedAt, published.sentences)
    ctx.body = receipt
  } catch (err) {
    handleError(ctx, err)
  }
}

export function getDeviceRecording(ctx: Context) {
  const resource = meetingResource(ctx)
  if (!resource) return
  const deviceLength = deviceAudioSize(resource, resource.id)
  const browser = deviceLength === undefined ? browserAudioInfo(resource.userId, resource.profile, resource.id) : undefined
  const length = deviceLength ?? browser?.size
  if (!length) return handleError(ctx, new SpeechError(404, 'Recording not found'))
  ctx.set('Accept-Ranges', 'bytes')
  ctx.set('X-Content-Type-Options', 'nosniff')
  const range = ctx.get('Range')
  const bounds = audioRange(range, length)
  if (!bounds) {
    ctx.set('Content-Range', `bytes */${length}`)
    ctx.status = 416
    return
  }
  const [start, end] = bounds
  const size = end - start + 1
  ctx.type = browser?.media_type ?? 'audio/webm'
  ctx.length = size
  if (range) {
    ctx.set('Content-Range', `bytes ${start}-${end}/${length}`)
    ctx.status = 206
  } else ctx.status = 200
  if (ctx.method === 'HEAD') return
  const data = browser ? browserAudioBytes(resource.userId, resource.profile, resource.id, start, size)
    : readDeviceAudio(resource, resource.id, start, size)
  ctx.body = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
}

export async function uploadBrowserRecording(ctx: Context) {
  const resource = meetingResource(ctx)
  if (!resource) return
  const findMeeting = () => loadMeeting(resource.userId, resource.profile, resource.id)
  try {
    const assertBrowser = () => {
      if (findMeeting()?.source === 'h618' || hasStagedDeviceMeeting(resource, resource.id)) {
        throw new SpeechError(409, 'Use the H618 recording upload for this meeting')
      }
    }
    if (ctx.request.is('multipart/form-data')) {
      assertBrowser()
      const previousReceipt = browserRecordingReceipt(resource, resource.id)
      const { fields, recording } = await runSpeechRequest(ctx, resource.profile, signal =>
        parseRecording(ctx.req, signal, 'audio', { fields: 1, fieldSize: 1024 * 1024, allowRawPcm: false }))
      const metadata = browserRecordingMetadata(fields.get('metadata') ?? '', resource.id)
      assertBrowser()
      publishBrowserRecording(resource, resource.id, metadata, recording, previousReceipt)
    } else {
      const recording = await runSpeechRequest(ctx, resource.profile, async signal => {
        const audio = identifyAudio(await readRecordingBytes(ctx.req, audioLimit, signal), ctx.get('Content-Type'))
        // The existing browser can send the audio concurrently with the first metadata PUT.
        for (let attempt = 0; attempt < 10 && !findMeeting(); attempt++) await delay(50, undefined, { signal })
        return audio
      })
      assertBrowser()
      if (!findMeeting()) throw new SpeechError(404, 'Meeting not found')
      storeBrowserAudio(resource.userId, resource.profile, resource.id, recording)
    }
    ctx.body = { success: true }
  } catch (error) {
    handleError(ctx, error)
  }
}
