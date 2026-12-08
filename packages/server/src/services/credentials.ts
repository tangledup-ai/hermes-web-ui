import { readFile, writeFile, mkdir, unlink } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { config } from '../config'
import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const APP_HOME = config.appHome
const CREDENTIALS_FILE = join(APP_HOME, '.credentials')

export interface Credentials {
  username: string
  password_hash: string
  salt: string
  created_at: number
}

const LEGACY_SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const STUDIO_SCRYPT = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const STUDIO_SALT_PREFIX = 's2:'

const derive = promisify(scrypt) as (password: string, salt: string, size: number, options: typeof STUDIO_SCRYPT) => Promise<Buffer>

export async function buildCredentials(username: string, password: string): Promise<Credentials> {
  const salt = STUDIO_SALT_PREFIX + randomBytes(16).toString('hex')
  const hash = await derive(password, salt, 64, STUDIO_SCRYPT)
  return { username, password_hash: hash.toString('hex'), salt, created_at: Date.now() }
}

export async function passwordMatches(credentials: Credentials, password: string): Promise<boolean> {
  const expected = Buffer.from(credentials.password_hash, 'hex')
  if (expected.length !== 64) return false
  const options = isLegacyPassword(credentials) ? LEGACY_SCRYPT : STUDIO_SCRYPT
  return timingSafeEqual(expected, await derive(password, credentials.salt, 64, options))
}

export function isLegacyPassword(credentials: Credentials): boolean {
  return !credentials.salt.startsWith(STUDIO_SALT_PREFIX)
}

export async function getCredentials(): Promise<Credentials | null> {
  try {
    const data = await readFile(CREDENTIALS_FILE, 'utf-8')
    const credentials = JSON.parse(data) as Credentials
    if (!credentials || typeof credentials.username !== 'string' || !credentials.username ||
        !/^[0-9a-f]{128}$/i.test(credentials.password_hash) || !/^(?:s2:)?[0-9a-f]{32}$/i.test(credentials.salt) ||
        !Number.isFinite(credentials.created_at)) throw new Error('Invalid legacy Studio credential file')
    return credentials
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function setCredentials(username: string, password: string): Promise<Credentials> {
  const cred = await buildCredentials(username, password)
  await mkdir(APP_HOME, { recursive: true })
  await writeFile(CREDENTIALS_FILE, JSON.stringify(cred, null, 2), { mode: 0o600 })
  return cred
}

export async function deleteCredentials(): Promise<void> {
  try {
    await unlink(CREDENTIALS_FILE)
  } catch {
    // File may not exist
  }
}

export async function verifyCredentials(username: string, password: string): Promise<boolean> {
  const cred = await getCredentials()
  if (!cred) return false
  if (cred.username !== username) return false
  return passwordMatches(cred, password)
}

export function credentialsFileExists(): boolean {
  return existsSync(CREDENTIALS_FILE)
}
