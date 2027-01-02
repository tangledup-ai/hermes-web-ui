import { homedir } from 'node:os'
import { resolve } from 'node:path'

export const DEFAULT_STUDIO_HOME_DIR_NAME = '.hermes-web-ui'
export const LEGACY_STUDIO_HOME_DIR_NAME = DEFAULT_STUDIO_HOME_DIR_NAME

export function resolveExplicitStudioHome(env = process.env) {
  const explicit = env.HERMES_WEB_UI_HOME?.trim()
    || env.HERMES_WEBUI_STATE_DIR?.trim()
  return explicit ? resolve(explicit) : null
}

// Quant must never read another installation's credentials by default.
export function resolveStudioHome(env = process.env, userHome = homedir()) {
  return resolveExplicitStudioHome(env) || resolve(userHome, DEFAULT_STUDIO_HOME_DIR_NAME)
}
