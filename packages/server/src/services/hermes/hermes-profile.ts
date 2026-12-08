import { resolve, join } from 'path'
import { homedir } from 'os'
import { readFileSync, existsSync, lstatSync, readdirSync } from 'fs'

export function getHermesHome(): string {
  const directory = process.env.HERMES_HOME?.trim() || process.env.HERMES_HOME_DIR?.trim()
  return directory ? resolve(directory) : resolve(homedir(), '.hermes')
}

const HERMES_BASE = getHermesHome()
const PROFILES_ROOT = join(HERMES_BASE, 'profiles')

export function isProfileName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
}

export function profilePath(name: string): string {
  if (!isProfileName(name)) throw new Error('Invalid profile name')
  if (name === 'default') return HERMES_BASE
  const root = lstatSync(PROFILES_ROOT, { throwIfNoEntry: false })
  if (root && !root.isDirectory()) throw new Error('The profiles root must be a directory')
  const directory = join(PROFILES_ROOT, name)
  const entry = lstatSync(directory, { throwIfNoEntry: false })
  if (entry && !entry.isDirectory()) throw new Error('Profile must be a directory')
  return directory
}

export function listProfileNames(): string[] {
  if (!lstatSync(PROFILES_ROOT, { throwIfNoEntry: false })?.isDirectory()) return ['default']
  return ['default', ...readdirSync(PROFILES_ROOT, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && isProfileName(entry.name) && entry.name !== 'default')
    .map(entry => entry.name).sort()]
}

/**
 * Get the active profile's home directory.
 * default → ~/.hermes/
 * other   → ~/.hermes/profiles/{name}/
 */
export function getActiveProfileDir(): string {
  return getProfileDir(getActiveProfileName())
}

/**
 * Get the active profile's config.yaml path.
 */
export function getActiveConfigPath(): string {
  return join(getActiveProfileDir(), 'config.yaml')
}

/**
 * Get the active profile's auth.json path.
 */
export function getActiveAuthPath(): string {
  return join(getActiveProfileDir(), 'auth.json')
}

/**
 * Get the active profile's .env path.
 */
export function getActiveEnvPath(): string {
  return join(getActiveProfileDir(), '.env')
}

/**
 * Get the active profile name.
 */
export function getActiveProfileName(): string {
  const activeFile = join(HERMES_BASE, 'active_profile')
  try {
    const name = readFileSync(activeFile, 'utf-8').trim()
    if (isProfileName(name) && existsSync(profilePath(name))) return name
  } catch {
    // The catalog or selection file may be missing during first launch.
  }
  return 'default'
}

/**
 * Get profile directory by name.
 * default → ~/.hermes/
 * other   → ~/.hermes/profiles/{name}/
 */
export function getProfileDir(name?: string): string {
  if (isProfileName(name)) {
    try {
      const directory = profilePath(name)
      if (existsSync(directory)) return directory
    } catch { }
  }
  return HERMES_BASE
}
