import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { randomBytes, timingSafeEqual } from 'crypto'
import { config } from '../config'
import { checkToken, recordTokenFailure, extractIp } from './login-limiter'
import type { Context } from 'koa'

const APP_HOME = config.appHome
const TOKEN_FILE = join(APP_HOME, '.token')

async function readToken(): Promise<string> {
  const token = (await readFile(TOKEN_FILE, 'utf-8')).trim()
  if (!token) throw new Error('Studio authentication token file is empty')
  return token
}

/**
 * Get or create the auth token. Returns null if auth is disabled.
 */
export async function getToken(): Promise<string | null> {
  if (process.env.AUTH_DISABLED === '1' || process.env.AUTH_DISABLED === 'true') {
    return null
  }

  if (process.env.AUTH_TOKEN) {
    return process.env.AUTH_TOKEN
  }

  try {
    return await readToken()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  await mkdir(APP_HOME, { recursive: true })
  const token = randomBytes(32).toString('hex')
  const temporaryDir = await mkdtemp(join(APP_HOME, '.token-'))
  const temporaryFile = join(temporaryDir, 'value')
  try {
    await writeFile(temporaryFile, token + '\n', { flag: 'wx', mode: 0o600 })
    // Publish the complete credential without replacing another process's token.
    await link(temporaryFile, TOKEN_FILE)
    return token
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return await readToken()
  } finally {
    await rm(temporaryDir, { recursive: true, force: true }).catch(() => {})
  }
}

export function acceptsToken(expected: string | null, provided: unknown): boolean {
  if (expected === null) return true
  if (typeof provided !== 'string' || !provided) return false
  const expectedBytes = Buffer.from(expected)
  const providedBytes = Buffer.from(provided)
  return expectedBytes.length === providedBytes.length && timingSafeEqual(expectedBytes, providedBytes)
}

export function rejectUnauthorized(ctx: Context): void {
  ctx.set('Content-Type', 'application/json')
  ctx.status = 401
  ctx.body = { error: 'Unauthorized' }
}

/**
 * Koa middleware: check Authorization header or query token.
 * No path whitelisting — applied globally after public routes.
 */
export function requireAuth(token: string | null) {
  return async (ctx: any, next: () => Promise<void>) => {
    const auth = ctx.headers.authorization || ''
    const provided = auth.startsWith('Bearer ')
      ? auth.slice(7)
      : (ctx.query.token as string) || ''

    if (!acceptsToken(token, provided)) {
      // Skip auth for non-API paths (SPA static files)
      const lowerPath = ctx.path.toLowerCase()
      if (!lowerPath.startsWith('/api') && !lowerPath.startsWith('/v1') && !lowerPath.startsWith('/upload')) {
        await next()
        return
      }

      if (provided) {
        const ip = extractIp(ctx)
        const result = checkToken(ip)
        if (!result.allowed) {
          ctx.status = result.status
          ctx.body = { error: 'Too many login attempts, please try again later' }
          return
        }
        recordTokenFailure(ip)
      }
      rejectUnauthorized(ctx)
      return
    }

    await next()
  }
}
