import type { Context } from 'koa'
import { meetingEnvironment, readMeetingAsrSettings, selectedMeetingProvider } from '../modules/meetings/asr-settings'
import { readDeviceConsent as loadDeviceConsent, writeDeviceConsent } from '../modules/meetings/device-consent'
import { meetingScope } from '../modules/meetings/http-scope'
import { closeInvalidRealtimeSessions } from '../modules/studio/services/login-sessions'
import { miniMaxSettings } from '../modules/meetings/file-provider'
import { realtimeConfiguration } from '../modules/realtime/settings'

export { fileTranscriptionStatus, startFileTranscription } from './meeting-file'
export { streamMeetingReport } from './meeting-report'
export { readMeetingTranscriptionSettings, writeMeetingTranscriptionSettings } from './meeting-settings'
export { startMeetingAssist, addMeetingAssistSentence, updateMeetingAssistContext, analyzeMeetingAssistRoom, stopMeetingAssist } from './meeting-assist'

export function readDeviceConsent(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  ctx.body = loadDeviceConsent(scope.userId, scope.profile)
}

export function updateDeviceConsent(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  const { provider, granted } = (ctx.request.body ?? {}) as { provider?: unknown; granted?: unknown }
  if ((provider !== 'dashscope' && provider !== 'minimax') || typeof granted !== 'boolean') {
    ctx.status = 400
    ctx.body = { error: 'A supported transcription provider and boolean consent are required' }
    return
  }
  ctx.body = writeDeviceConsent(scope.userId, scope.profile, provider, granted)
  closeInvalidRealtimeSessions()
}

type Reader = (key: string) => string

function serviceStatus(read: Reader, realtimeOnly = false) {
  const provider = selectedMeetingProvider(read)
  let error: string | null = null
  try {
    if (provider === 'minimax') {
      if (!miniMaxSettings(read)) error = 'MiniMax is not configured for this Profile'
    } else if (!readMeetingAsrSettings(read).apiKey && (realtimeOnly || !miniMaxSettings(read))) {
      error = 'DashScope is not configured for this Profile'
    }
  } catch {
    error = provider === 'minimax' ? 'Invalid MiniMax configuration for this Profile' : 'Invalid DashScope configuration for this Profile'
  }
  return { isRunning: error === null, asrPort: null, diarizePort: null, pid: null, uptime: null, error }
}

async function meetingServiceEnvironment(profile: string) {
  try { return await meetingEnvironment(profile) } catch { return undefined }
}

async function browserStatus(profile: string, read: Reader) {
  const status = serviceStatus(read)
  if (status.isRunning) return status
  const omni = await realtimeConfiguration(profile).catch(() => undefined)
  return omni?.dedicated ? { ...status, isRunning: true, error: null } : status
}

function unavailable() {
  return { isRunning: false, asrPort: null, diarizePort: null, pid: null, uptime: null, error: 'Meeting transcription settings are unavailable' }
}

export async function meetingAsrStatus(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  const read = await meetingServiceEnvironment(scope.profile)
  ctx.body = read ? await browserStatus(scope.profile, read) : unavailable()
}

export async function startMeetingAsr(ctx: Context) {
  const scope = meetingScope(ctx)
  if (!scope) return
  const read = await meetingServiceEnvironment(scope.profile)
  const device = ctx.get('X-Keli-Device') === 'h618'
  if (device && read) {
    const consent = loadDeviceConsent(scope.userId, scope.profile)
    if (!consent.granted || consent.provider !== selectedMeetingProvider(read)) {
      ctx.status = 403
      ctx.body = { status: 'error', error: 'device_consent_required' }
      return
    }
  }
  const input = ctx.request.body as Record<string, unknown> | undefined
  if (input && (Array.isArray(input) || Object.keys(input).length !== 0)) {
    ctx.status = 400
    ctx.body = { status: 'error', error: 'Configure the transcription provider in the Profile before starting' }
    return
  }
  const status = !read ? unavailable() : device ? serviceStatus(read, true) : await browserStatus(scope.profile, read)
  if (!status.isRunning) ctx.status = 503
  ctx.body = { ...status, status: status.isRunning ? 'already_running' : 'error' }
}
