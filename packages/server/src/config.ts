import { resolve } from 'path'
import { homedir } from 'os'

type Environment = Record<string, string | undefined>

export function getListenHost(env: Environment = process.env): string {
  const host = env.BIND_HOST?.trim()
  return host || '0.0.0.0'
}

function configuredStateDir(env: Environment): string | undefined {
  return env.HERMES_WEB_UI_HOME?.trim() || env.HERMES_WEBUI_STATE_DIR?.trim()
}

export function getWebUiHome(env: Environment = process.env): string {
  const directory = configuredStateDir(env)
  return directory ? resolve(directory) : resolve(homedir(), '.hermes-web-ui')
}

export function getStudioDataDir(env: Environment = process.env): string {
  if (configuredStateDir(env) || env.NODE_ENV === 'production') return getWebUiHome(env)
  // Preserve the original SQLite location for existing development installs.
  return resolve(process.cwd(), 'packages/server/data')
}

const appHome = getWebUiHome()

export const config = {
  port: parseInt(process.env.PORT || '8648', 10),
  // Default to IPv4 for stable WSL/Windows browser access. Use BIND_HOST=:: explicitly for IPv6.
  host: getListenHost(),
  appHome,
  uploadDir: resolve(process.env.UPLOAD_DIR?.trim() || resolve(appHome, 'upload')),
  dataDir: getStudioDataDir(),
  logFile: resolve(appHome, 'logs', 'server.log'),
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map(origin => origin.trim()).filter(Boolean),
  /** Session store: 'local' (self-built SQLite) or 'remote' (Hermes CLI) */
  sessionStore: (process.env.SESSION_STORE || 'local') as 'local' | 'remote',
}
