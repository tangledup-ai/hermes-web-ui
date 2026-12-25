import type Koa from 'koa'
import os from 'os'
import { resolve } from 'path'
import { mkdir } from 'fs/promises'
import { readFileSync } from 'fs'
import { config } from './config'
import { getToken } from './services/auth'
import { initLoginLimiter } from './services/login-limiter'
import { initGatewayManager, getGatewayManagerInstance } from './services/gateway-bootstrap'
import { bindShutdown } from './services/shutdown'
import { setupTerminalWebSocket } from './routes/hermes/terminal'
import { startVersionCheck } from './routes/health'
import { createHttpApp } from './bootstrap/http'
import { McuTurns } from './modules/speech/mcu-turns'
import { mcuBackend } from './modules/speech/mcu-backend'
import { registerMcuSocket } from './modules/speech/mcu-socket'
import { McuRelay } from './modules/studio/services/mcu-relay'
import { verifyAccountCredentials } from './controllers/auth'
import { asrWebSocketPath, diarizeWebSocketPath, setupMeetingAsrWebSocket } from './modules/meetings/asr-websocket'
import { MeetingLive, registerMeetingLiveSocket } from './modules/meetings/live'
import { MeetingFileJobs } from './modules/meetings/file-jobs'
import { MeetingAssist } from './modules/meetings/assist'
import { registerMeetingAssistSocket } from './modules/meetings/assist-socket'
import { realtimeRequestUrl } from './modules/studio/middleware/client-origin'
import { omniRealtimePath, setupOmniRealtime } from './modules/realtime/websocket'
import { setGroupChatServer } from './routes/hermes/group-chat'
import { setChatRunServer } from './routes/hermes/chat-run'
import { GroupChatServer } from './services/hermes/group-chat'
import { ChatRunSocket } from './services/hermes/chat-run-socket'
import { getHermesHome } from './services/hermes/hermes-profile'
import { logger } from './services/logger'

// Injected by esbuild at build time; fallback to reading package.json in dev mode
declare const __APP_VERSION__: string
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined'
  ? __APP_VERSION__
  : (() => { try { return JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf-8')).version } catch { return 'dev' } })()

// Global error handlers
process.on('uncaughtException', (err) => {
  logger.fatal(err, 'Uncaught exception')
  process.exit(1)
})

process.on('unhandledRejection', (reason) => {
  logger.error(reason, 'Unhandled rejection')
})

let server: any = null
let servers: any[] = []
let chatRunServer: any = null

interface ListenResult {
  primary: any
  servers: any[]
}

function listen(app: Koa, port: number, host: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = app.listen(port, host)
    s.once('listening', () => resolve(s))
    s.once('error', reject)
  })
}

async function listenWithFallback(app: Koa, port: number, host?: string): Promise<ListenResult> {
  const bindHost = host || '0.0.0.0'
  console.log(`[bootstrap] listening on ${bindHost}:${port}`)
  const primary = await listen(app, port, bindHost)
  return { primary, servers: [primary] }
}

/**
 * 安全获取网络接口信息（兼容 Termux/proot 环境）
 * 在 proot 环境中 os.networkInterfaces() 会抛出权限错误（errno 13）
 */
function safeNetworkInterfaces() {
  try {
    return os.networkInterfaces()
  } catch {
    return {}
  }
}

export async function bootstrap() {
  console.log(`hermes-web-ui v${APP_VERSION} starting...`)
  process.env.HERMES_HOME = getHermesHome()
  await mkdir(config.uploadDir, { recursive: true })
  await mkdir(config.dataDir, { recursive: true })

  const authToken = await getToken()
  await initLoginLimiter()

  await initGatewayManager()
  console.log('[bootstrap] gateway manager initialized')
  await new Promise(resolve => setTimeout(resolve, 1000))
  // Initialize all web-ui SQLite tables
  const { initAllStores } = await import('./db/hermes/init')
  // Wait 1 second before initializing stores to ensure all resources are ready
  initAllStores()
  await new Promise(resolve => setTimeout(resolve, 1000))
  console.log('[bootstrap] all stores initialized')

  // Sync Hermes sessions from all profiles (only if local DB is empty)
  const { syncAllHermesSessionsOnStartup } = await import('./services/hermes/session-sync')
  await syncAllHermesSessionsOnStartup()
  console.log('[bootstrap] Hermes session sync completed')

  const mcuTurns = new McuTurns(mcuBackend)
  const mcuRelay = McuRelay.fromEnvironment(mcuTurns, verifyAccountCredentials)
  const meetingLive = new MeetingLive()
  const meetingFileJobs = new MeetingFileJobs()
  const meetingAssist = new MeetingAssist()
  const app = createHttpApp(authToken, resolve(__dirname, '..', 'client'), mcuTurns, meetingLive, meetingFileJobs, meetingAssist, mcuRelay)
  if (authToken) logger.info('Auth enabled')

  // Start server using the configured bind host. Default is IPv4 for WSL stability.
  const listenResult = await listenWithFallback(app, config.port, config.host)
  server = listenResult.primary
  servers = listenResult.servers
  console.log('[bootstrap] app.listen called')

  const closeTerminal = setupTerminalWebSocket(servers)
  const closeMeetingAsr = setupMeetingAsrWebSocket(servers, undefined, meetingLive)
  const closeOmni = setupOmniRealtime(servers)
  console.log('[bootstrap] terminal websocket setup')

  // Group chat Socket.IO (must be after server is created)
  const groupChatServer = new GroupChatServer(servers)
  registerMcuSocket(groupChatServer.getIO(), mcuTurns)
  registerMeetingLiveSocket(groupChatServer.getIO(), meetingLive)
  registerMeetingAssistSocket(groupChatServer.getIO(), meetingAssist)
  setGroupChatServer(groupChatServer)
  groupChatServer.setGatewayManager(getGatewayManagerInstance())

  // Chat run Socket.IO — shares the same Server instance, just adds /chat-run namespace
  chatRunServer = new ChatRunSocket(groupChatServer.getIO(), getGatewayManagerInstance())
  setChatRunServer(chatRunServer)
  chatRunServer.init()

  // Session deleter — periodically drain pending session deletes
  const { SessionDeleter } = await import('./services/hermes/session-deleter')
  const sessionDeleter = SessionDeleter.getInstance()
  const activeProfile = process.env.PROFILE || 'default'
  sessionDeleter.start(activeProfile)
  console.log('[bootstrap] session deleter started, profile=%s', activeProfile)

  // Catch-all: destroy upgrades outside the registered realtime endpoints.
  servers.forEach((httpServer) => {
    httpServer.on('upgrade', (req: any, socket: any) => {
      const path = realtimeRequestUrl(req)?.pathname
      const terminalUpgrade = closeTerminal && path === '/api/hermes/terminal'
      if (!terminalUpgrade && path !== asrWebSocketPath && path !== diarizeWebSocketPath && path !== omniRealtimePath && !path?.startsWith('/socket.io/')) {
        socket.destroy()
      }
    })
  })

  const interfaces = safeNetworkInterfaces()
  const localIp = Object.values(interfaces).flat().find(i => i?.family === 'IPv4' && !i?.internal)?.address || 'localhost'
  console.log(`Server: http://localhost:${config.port} (LAN: http://${localIp}:${config.port})`)
  console.log(`Log: ${config.logFile}`)
  logger.info('Server: http://localhost:%d (LAN: http://%s:%d)', config.port, localIp, config.port)

  // Restore group chat agents after server is ready.
  groupChatServer.restoreWhenReady()

  servers.forEach((httpServer) => {
    httpServer.on('error', (err: any) => {
      console.error('[bootstrap] server error:', err.code || err.message)
      logger.error({ err }, 'Server error')
    })
  })

  bindShutdown(servers, groupChatServer, chatRunServer, async () => {
    mcuRelay.close()
    meetingFileJobs.close()
    meetingAssist.close()
    await Promise.all([closeTerminal?.(), closeMeetingAsr(), closeOmni()])
  })
  startVersionCheck()
  if (process.connected) process.send?.({ type: 'studio-ready' }, () => {})
}

bootstrap()
