import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'
import * as hermesCli from '../services/hermes/hermes-cli'
import { getGatewayManagerInstance } from '../services/gateway-bootstrap'
import type { Context } from 'koa'

declare const __APP_VERSION__: string

type PackageInfo = {
  name: string
  version: string
}

function readPackageInfo(): PackageInfo | null {
  const candidatePaths = [
    // ts-node dev: packages/server/src/controllers -> repo root
    resolve(__dirname, '../../../../package.json'),
    // bundled server: dist/server -> repo root/package root
    resolve(__dirname, '../../package.json'),
    // fallback for dev/test processes started at the repo root
    resolve(process.cwd(), 'package.json'),
  ]

  for (const packagePath of candidatePaths) {
    if (!existsSync(packagePath)) continue

    try {
      const pkg = JSON.parse(readFileSync(packagePath, 'utf-8'))
      if (pkg?.name && pkg?.version) {
        return {
          name: String(pkg.name),
          version: String(pkg.version),
        }
      }
    } catch {
      // Try the next candidate path.
    }
  }

  return null
}

const PACKAGE_INFO = readPackageInfo()
const LOCAL_VERSION = typeof __APP_VERSION__ !== 'undefined'
  ? __APP_VERSION__
  : PACKAGE_INFO?.version || ''

let cachedLatestVersion = ''
let cachedHermesVersion = ''
let hermesVersionExpiresAt = 0
let hermesVersionRead: Promise<string> | undefined

function readHermesVersion(): Promise<string> {
  if (Date.now() < hermesVersionExpiresAt) return Promise.resolve(cachedHermesVersion)
  hermesVersionRead ??= hermesCli.getVersion().then(raw => {
    cachedHermesVersion = raw.split('\n')[0].replace('Hermes Agent ', '')
    hermesVersionExpiresAt = Date.now() + (cachedHermesVersion ? 60_000 : 5_000)
    return cachedHermesVersion
  }).finally(() => {
    hermesVersionRead = undefined
  })
  return hermesVersionRead
}

export async function checkLatestVersion(): Promise<void> {
  try {
    const packageName = PACKAGE_INFO?.name || 'hermes-web-ui'
    const registryName = encodeURIComponent(packageName)
    const res = await fetch(`https://registry.npmjs.org/${registryName}/latest`, { signal: AbortSignal.timeout(10000) })
    if (res.ok) {
      const data = await res.json() as { version: string }
      cachedLatestVersion = data.version
      if (LOCAL_VERSION && cachedLatestVersion !== LOCAL_VERSION) {
        console.log(`Update available: ${LOCAL_VERSION} → ${cachedLatestVersion}`)
      }
    }
  } catch { /* ignore */ }
}

export function startVersionCheck(): void {
  void readHermesVersion()
  setTimeout(checkLatestVersion, 5000)
  setInterval(checkLatestVersion, 30 * 60 * 1000)
}

export function livenessCheck(ctx: Context): void {
  ctx.body = { status: 'ok' }
}

async function isGatewayHealthy(): Promise<boolean> {
  try {
    const upstream = getGatewayManagerInstance()?.getUpstream()
    if (!upstream) return false
    const res = await fetch(`${upstream.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(5000) })
    await res.body?.cancel()
    return res.ok
  } catch {
    return false
  }
}

export async function healthCheck(ctx: Pick<Context, 'body'>): Promise<void> {
  const [hermesVersion, gatewayOk] = await Promise.all([readHermesVersion(), isGatewayHealthy()])
  ctx.body = {
    status: gatewayOk ? 'ok' : 'error',
    platform: 'hermes-agent',
    version: hermesVersion,
    gateway: gatewayOk ? 'running' : 'stopped',
    webui_version: LOCAL_VERSION,
    webui_latest: cachedLatestVersion,
    webui_update_available: Boolean(LOCAL_VERSION && cachedLatestVersion && cachedLatestVersion !== LOCAL_VERSION),
    node_version: process.versions.node,
  }
}
