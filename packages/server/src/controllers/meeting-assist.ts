import type { Context } from 'koa'
import { accessibleProfiles, loginIdentity } from '../modules/studio/middleware/account-auth'
import { currentLoginIdentity } from '../modules/studio/services/login-sessions'
import { assistCaption, assistContext, assistOptions, validAssistId } from '../modules/meetings/assist-input'
import { readDeviceConsent } from '../modules/meetings/device-consent'
import { meetingScope } from '../modules/meetings/http-scope'
import { meetingConfiguration, selectedMeetingProvider } from '../modules/meetings/asr-settings'
import { meetingSettingsVersion } from '../modules/meetings/settings-store'
import type { MeetingAssist } from '../modules/meetings/assist'
import { SpeechError } from '../modules/speech/errors'

function assistOperation(action: 'start' | 'sentence' | 'context' | 'analyze' | 'stop') {
  return async (ctx: Context) => {
    const owner = meetingScope(ctx)
    if (!owner) return
    const data = ctx.request.body as Record<string, unknown> | undefined
    const id = data?.sessionId
    const assist = ctx.state.meetingAssist as MeetingAssist
    try {
      if (!validAssistId(id) || !data || !ctx.is('application/json')) throw new SpeechError(400, 'Invalid meeting assistant session')
      if (action === 'start') {
        const identity = loginIdentity(ctx)!
        const options = assistOptions(data, owner.profile)
        const native = ctx.get('X-Keli-Device') === 'h618'
        let deviceSettingsVersion: number | undefined
        if (native) {
          const { version, read } = await meetingConfiguration(owner.profile)
          deviceSettingsVersion = version
          const consent = readDeviceConsent(owner.userId, owner.profile)
          if (!consent.granted || consent.provider !== selectedMeetingProvider(read) || options.modelProfile !== owner.profile || options.provider) {
            throw new SpeechError(403, 'H618 meeting assistant requires device consent')
          }
          options.deviceProvider = consent.provider
        }
        const permitted = () => {
          try {
            const active = currentLoginIdentity(identity)
            if (!active) return false
            const profiles = accessibleProfiles(active.user)
            if (!profiles.includes(owner.profile) || !profiles.includes(options.modelProfile)) return false
            if (!native) return true
            const consent = readDeviceConsent(owner.userId, owner.profile)
            return consent.granted && consent.provider === options.deviceProvider && meetingSettingsVersion(owner.profile) === deviceSettingsVersion
          } catch {
            return false
          }
        }
        const started = assist.start(owner, id, options, identity, permitted)
        ctx.body = { status: 'started', sessionId: id, sceneTemplate: started.scene, profile: started.modelProfile }
        return
      }
      if (action === 'sentence') assist.sentence(owner, id, assistCaption(data))
      if (action === 'context') assist.context(owner, id, assistContext(data.speechContext))
      if (action === 'analyze') assist.requestAnalysis(owner, id, data.speechContext === undefined ? undefined : assistContext(data.speechContext))
      if (action === 'stop') assist.stop(owner, id)
      ctx.body = { status: 'ok' }
    } catch (error) {
      if (!(error instanceof SpeechError)) throw error
      ctx.status = error.status
      ctx.body = { error: error.message }
    }
  }
}

export const startMeetingAssist = assistOperation('start')
export const addMeetingAssistSentence = assistOperation('sentence')
export const updateMeetingAssistContext = assistOperation('context')
export const analyzeMeetingAssistRoom = assistOperation('analyze')
export const stopMeetingAssist = assistOperation('stop')
