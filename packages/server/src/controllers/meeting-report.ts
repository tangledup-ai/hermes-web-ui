import { Readable } from 'node:stream'
import type { Context } from 'koa'
import { meetingScope } from '../modules/meetings/http-scope'
import { validMeetingId } from '../modules/meetings/meeting-id'
import { loadMeeting, loadMeetingReport, storeMeetingReport } from '../modules/meetings/metadata'
import { buildMeetingReport, reportTranscriptDigest, storedReportSources, submittedReportSources } from '../modules/meetings/report'
import { SpeechError } from '../modules/speech/errors'
import { runSpeechRequest } from '../modules/speech/request-scope'

const frame = (payload: object) => `data: ${JSON.stringify(payload)}\n\n`

export function streamMeetingReport(ctx: Context) {
  const owner = meetingScope(ctx)
  if (!owner) return
  const body = ctx.request.body as { sessionId?: unknown; profile?: unknown; transcript?: unknown }
  const id = body?.sessionId
  if (!validMeetingId(id)) {
    ctx.status = 400
    ctx.body = { error: 'A valid meeting ID is required' }
    return
  }
  if (body.profile !== undefined && body.profile !== owner.profile) {
    ctx.status = 403
    ctx.body = { error: 'Profile is not available for this user' }
    return
  }
  const meeting = loadMeeting(owner.userId, owner.profile, id)
  try {
    const stored = storedReportSources(meeting?.sentences)
    const submitted = meeting?.source === 'h618' ? [] : submittedReportSources(body.transcript)
    const sameSnapshot = stored.length === submitted.length && stored.every((source, index) =>
      source.index === submitted[index].index && (source.text === submitted[index].text ||
        source.text === submitted[index].text.replace(/^\[[^\]]*\]\s+/, '')) &&
      (source.startMs === null ? null : Math.floor(source.startMs / 1000) * 1000) === submitted[index].startMs)
    // The browser can request its first report just before its initial metadata PUT finishes.
    const sources = !submitted.length || sameSnapshot ? stored : submitted
    const fromStorage = sources === stored
    if (!sources.length) throw new SpeechError(meeting ? 400 : 404, 'No meeting transcript is available')
    const title = typeof meeting?.title === 'string' ? meeting.title : '会议报告'
    const reportFor = async function* () {
      yield ': meeting report\n\n'
      try {
        const report = await runSpeechRequest(ctx, owner.profile, signal => buildMeetingReport(owner.profile, title, sources, signal))
        if (ctx.res.destroyed) return
        const latest = loadMeeting(owner.userId, owner.profile, id)
        const unchanged = latest && reportTranscriptDigest(storedReportSources(latest.sentences)) === report.transcriptSha256
        if (fromStorage && !unchanged) throw new SpeechError(409, 'Meeting transcript changed while generating the report')
        if (unchanged) storeMeetingReport(owner.userId, owner.profile, id, report)
        yield frame({ text: report.markdown, transcriptSha256: report.transcriptSha256, references: report.references, method: report.method })
        yield 'data: [DONE]\n\n'
      } catch (error) {
        if (ctx.res.destroyed) return
        const message = error instanceof SpeechError ? error.message : 'Meeting report generation failed'
        yield frame({ error: { message, type: 'meeting_report_failed' } })
      }
    }
    ctx.type = 'text/event-stream'
    ctx.set('X-Accel-Buffering', 'no')
    ctx.body = Readable.from(reportFor())
  } catch (error) {
    if (!(error instanceof SpeechError)) throw error
    ctx.status = error.status
    ctx.body = { error: error.message }
  }
}

export function getMeetingReport(ctx: Context) {
  const owner = meetingScope(ctx)
  if (!owner) return
  const id = ctx.params.meetingId
  if (!validMeetingId(id)) {
    ctx.status = 400
    ctx.body = { error: 'Invalid meeting ID' }
    return
  }
  const meeting = loadMeeting(owner.userId, owner.profile, id)
  const report = loadMeetingReport(owner.userId, owner.profile, id)
  if (!meeting || !report || report.transcriptSha256 !== reportTranscriptDigest(storedReportSources(meeting.sentences))) {
    ctx.status = 404
    ctx.body = { error: 'Current meeting report not found' }
    return
  }
  ctx.body = report
}
