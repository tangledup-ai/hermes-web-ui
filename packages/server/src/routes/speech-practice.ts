import Router from '@koa/router'
import * as ctrl from '../controllers/speech-practice'

export const speechPracticeRoutes = new Router()

speechPracticeRoutes.post('/api/studio/speech-practice/omni-analysis', ctrl.analyzePractice)
speechPracticeRoutes.post('/api/studio/speech-practice/report', ctrl.savePracticeReport)
