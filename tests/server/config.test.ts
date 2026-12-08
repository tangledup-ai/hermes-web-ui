import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { getListenHost, getStudioDataDir, getWebUiHome } from '../../packages/server/src/config'

describe('server config', () => {
  it('defaults to an IPv4 bind host', () => {
    expect(getListenHost({})).toBe('0.0.0.0')
  })

  it('uses BIND_HOST when provided', () => {
    expect(getListenHost({ BIND_HOST: ' :: ' })).toBe('::')
  })

  it('ignores blank BIND_HOST values', () => {
    expect(getListenHost({ BIND_HOST: ' ' })).toBe('0.0.0.0')
  })

  it('uses the configured Studio home for both files and database', () => {
    const env = { HERMES_WEB_UI_HOME: ' studio-data ', HERMES_WEBUI_STATE_DIR: 'legacy' }
    expect(getWebUiHome(env)).toBe(resolve('studio-data'))
    expect(getStudioDataDir(env)).toBe(resolve('studio-data'))
  })

  it('accepts the earlier state variable and preserves the development database location without overrides', () => {
    expect(getStudioDataDir({ HERMES_WEB_UI_HOME: ' ', HERMES_WEBUI_STATE_DIR: 'instance-b' })).toBe(resolve('instance-b'))
    expect(getStudioDataDir({})).toBe(resolve('packages/server/data'))
  })
})
