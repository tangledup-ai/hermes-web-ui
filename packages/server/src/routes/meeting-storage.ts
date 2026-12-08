import Router from '@koa/router'
import * as ctrl from '../controllers/meeting-storage'

export const meetingStorageRoutes = new Router()

meetingStorageRoutes.get('/api/studio/meeting-storage', ctrl.listMeetings)
meetingStorageRoutes.get('/api/studio/meeting-storage/:meetingId', ctrl.getMeeting)
meetingStorageRoutes.put('/api/studio/meeting-storage/:meetingId', ctrl.saveMeeting)
meetingStorageRoutes.delete('/api/studio/meeting-storage/:meetingId', ctrl.deleteMeeting)
meetingStorageRoutes.get('/api/studio/meeting-storage/:meetingId/transcript', ctrl.getMeetingTranscript)
meetingStorageRoutes.put('/api/studio/meeting-storage/:meetingId/transcript', ctrl.saveMeetingTranscript)
meetingStorageRoutes.put('/api/studio/meeting-storage/:meetingId/device-recording', ctrl.uploadDeviceRecording)
meetingStorageRoutes.get('/api/studio/meeting-storage/:meetingId/audio', ctrl.getDeviceRecording)
meetingStorageRoutes.post('/api/studio/meeting-storage/:meetingId/audio', ctrl.uploadBrowserRecording)
meetingStorageRoutes.get('/api/studio/meeting-storage/:meetingId/json', ctrl.getMeetingReport)
