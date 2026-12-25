import Koa from 'koa'
import cors from '@koa/cors'
import bodyParser from '@koa/bodyparser'
import serve from 'koa-static'
import send from 'koa-send'
import { registerRoutes } from '../routes'
import { requireAccountOrBootstrap } from '../modules/studio/middleware/account-auth'
import { corsOrigin } from '../modules/studio/middleware/client-origin'
import { legacyPaths } from '../modules/studio/middleware/legacy-paths'
import { McuTurns } from '../modules/speech/mcu-turns'
import { mcuBackend } from '../modules/speech/mcu-backend'
import { MeetingLive } from '../modules/meetings/live'
import { MeetingFileJobs } from '../modules/meetings/file-jobs'
import { MeetingAssist } from '../modules/meetings/assist'
import { McuRelay } from '../modules/studio/services/mcu-relay'
import { verifyAccountCredentials } from '../controllers/auth'

export function createHttpApp(
  authToken: string | null, clientDir: string, mcuTurns = new McuTurns(mcuBackend), meetingLive = new MeetingLive(),
  meetingFileJobs = new MeetingFileJobs(), meetingAssist = new MeetingAssist(),
  mcuRelay = McuRelay.fromEnvironment(mcuTurns, verifyAccountCredentials),
): Koa {
  const app = new Koa()
  app.use(cors({ origin: ctx => corsOrigin(ctx.get('Origin')) ?? '' }))
  const parseBody = bodyParser({ encoding: 'utf-8', parsedMethods: ['POST', 'PUT', 'PATCH', 'DELETE'] })
  app.use((ctx, next) => {
    // Practice media may be large. Read it only after authentication and capacity checks.
    if (ctx.method === 'POST' && /^\/api\/studio\/speech-practice\/(?:omni-analysis|report)\/?$/i.test(ctx.path)) return next()
    return parseBody(ctx, next)
  })
  app.use(legacyPaths)
  app.use(async (ctx, next) => {
    ctx.state.mcuTurns = mcuTurns
    ctx.state.mcuRelay = mcuRelay
    ctx.state.meetingLive = meetingLive
    ctx.state.meetingFileJobs = meetingFileJobs
    ctx.state.meetingAssist = meetingAssist
    await next()
  })

  // Local routes and their authentication run before the gateway and the SPA.
  const proxy = registerRoutes(app, requireAccountOrBootstrap(authToken))
  app.use(proxy)
  const staticFiles = serve(clientDir)
  app.use(async (ctx, next) => {
    if (/^\/(?:api|v1|health|livez|upload|webhook)(?:\/|$)/i.test(ctx.path)) return next()
    await staticFiles(ctx, async () => {
      if (ctx.method !== 'GET' && ctx.method !== 'HEAD') return next()
      await send(ctx, 'index.html', { root: clientDir })
    })
  })
  return app
}
