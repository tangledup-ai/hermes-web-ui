import Router from '@koa/router'
import * as ctrl from '../../controllers/hermes/stt'

export const sttRoutes = new Router()
export const mcuPromptRoutes = new Router()

mcuPromptRoutes.get('/api/studio/mcu/audio/:file', ctrl.getMcuAudio)
sttRoutes.post('/api/studio/mcu/voice-turn', ctrl.mcuVoiceTurn)

sttRoutes.post('/api/studio/stt/transcribe', ctrl.transcribe)
sttRoutes.post('/api/studio/voice/proxy/:profile/v1/audio/transcriptions', ctrl.proxyTranscription)
sttRoutes.get('/api/studio/stt/settings', ctrl.getSettings)
sttRoutes.put('/api/studio/stt/settings/active', ctrl.updateActive)
sttRoutes.put('/api/studio/stt/settings/:provider', ctrl.updateSettings)
sttRoutes.delete('/api/studio/stt/settings/:provider', ctrl.removeSettings)
sttRoutes.delete('/api/studio/stt/settings/:provider/secret/:secretName', ctrl.removeSecret)
sttRoutes.delete('/api/studio/stt/settings/:provider/base-url-preset', ctrl.removePreset)
sttRoutes.get('/api/studio/stt/profile-status', ctrl.getProfileStatus)
sttRoutes.get('/api/studio/stt/profile-status/missing-audio', ctrl.getMissingAudio)
sttRoutes.get('/api/studio/stt/local-model', ctrl.getLocalModel)
sttRoutes.post('/api/studio/stt/local-model/download', ctrl.downloadLocalModel)
sttRoutes.post('/api/studio/stt/local-stream', ctrl.createLocalStream)
sttRoutes.post('/api/studio/stt/local-stream/:sessionId/chunk', ctrl.writeLocalChunk)
sttRoutes.post('/api/studio/stt/local-stream/:sessionId/finish', ctrl.finalizeLocalStream)
sttRoutes.delete('/api/studio/stt/local-stream/:sessionId', ctrl.discardLocalStream)
