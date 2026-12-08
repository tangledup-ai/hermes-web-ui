import Router from '@koa/router'
import * as ctrl from '../controllers/meeting-asr'
import { requireSuperAdmin } from '../modules/studio/middleware/account-auth'

export const meetingAsrRoutes = new Router()

meetingAsrRoutes.get('/api/studio/meeting-asr/device-consent', ctrl.readDeviceConsent)
meetingAsrRoutes.put('/api/studio/meeting-asr/device-consent', ctrl.updateDeviceConsent)
meetingAsrRoutes.get('/api/studio/meeting-asr/status', ctrl.meetingAsrStatus)
meetingAsrRoutes.post('/api/studio/meeting-asr/start', ctrl.startMeetingAsr)
meetingAsrRoutes.get('/api/studio/models/meeting-transcription', ctrl.readMeetingTranscriptionSettings)
meetingAsrRoutes.put('/api/studio/models/meeting-transcription', requireSuperAdmin, ctrl.writeMeetingTranscriptionSettings)
meetingAsrRoutes.post('/api/studio/meeting-asr/transcribe/file', ctrl.startFileTranscription)
meetingAsrRoutes.get('/api/studio/meeting-asr/transcribe/status/:jobId', ctrl.fileTranscriptionStatus)
meetingAsrRoutes.post('/api/studio/meeting-asr/report/stream', ctrl.streamMeetingReport)
meetingAsrRoutes.post('/api/studio/meeting-asr/assist/start', ctrl.startMeetingAssist)
meetingAsrRoutes.post('/api/studio/meeting-asr/assist/sentence', ctrl.addMeetingAssistSentence)
meetingAsrRoutes.post('/api/studio/meeting-asr/assist/context', ctrl.updateMeetingAssistContext)
meetingAsrRoutes.post('/api/studio/meeting-asr/assist/analyze', ctrl.analyzeMeetingAssistRoom)
meetingAsrRoutes.post('/api/studio/meeting-asr/assist/stop', ctrl.stopMeetingAssist)
