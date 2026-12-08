import { createReadStream, existsSync, writeFileSync } from 'fs'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import * as hermesCli from '../../services/hermes/hermes-cli'
import { SessionDeleter } from '../../services/hermes/session-deleter'
import { getGatewayManagerInstance } from '../../services/gateway-bootstrap'
import { logger } from '../../services/logger'
import { smartCloneCleanup } from '../../services/hermes/profile-credentials'
import type { Context } from 'koa'
import { getActiveProfileName, isProfileName, listProfileNames } from '../../services/hermes/hermes-profile'
import { accessibleProfiles, currentProfile, loginIdentity } from '../../modules/studio/middleware/account-auth'
import { selectLegacyProfile } from '../auth'

const MAX_PROFILE_UPLOAD_BYTES = 50 * 1024 * 1024

export async function list(ctx: any) {
  try {
    const user = loginIdentity(ctx)?.user
    const known = user ? accessibleProfiles(user) : null
    const profiles = (await hermesCli.listProfiles()).filter(profile => !known || known.includes(profile.name))

    // Override active flag from the authoritative source (active_profile file)
    // CLI output may be stale, but the file is written by hermes profile use
    const activeProfileName = user?.role === 'admin' ? currentProfile(user) : getActiveProfileName()

    // Check if CLI's active flag matches the file (warn if inconsistent)
    const cliActive = profiles.find(p => p.active)
    if (cliActive?.name !== activeProfileName) {
      logger.warn('[listProfiles] CLI active flag (%s) differs from active_profile file (%s) - using file as authoritative source',
        cliActive?.name || 'none', activeProfileName)
    }

    const remoteManager = process.env.HERMES_GATEWAY_HOST?.trim() ? getGatewayManagerInstance() : null
    // The CLI runs in the Web UI container and cannot see the Agent's process table.
    ctx.body = { profiles: await Promise.all(profiles.map(async profile => {
      const status = await remoteManager?.detectStatus(profile.name)
      return {
        ...profile,
        active: profile.name === activeProfileName,
        gateway: status ? (status.running ? 'running' : 'stopped') : profile.gateway,
      }
    })) }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
}

export async function runtimeStatuses(ctx: Context): Promise<void> {
  const user = loginIdentity(ctx)?.user
  const profiles = user ? accessibleProfiles(user) : listProfileNames()
  const active = user?.role === 'admin' ? currentProfile(user) : getActiveProfileName()
  const manager = getGatewayManagerInstance()
  ctx.body = { profiles: await Promise.all(profiles.map(async name => ({
    name,
    active: name === active,
    gateway: { running: Boolean(manager && (await manager.detectStatus(name)).running) },
  }))) }
}

export async function create(ctx: any) {
  const { name, clone } = ctx.request.body as { name?: string; clone?: boolean }
  if (!name) {
    ctx.status = 400
    ctx.body = { error: 'Missing profile name' }
    return
  }
  try {
    const output = await hermesCli.createProfile(name, clone)

    // clone=true 时执行智能清理：
    //   - 删除 .env 中的独占平台凭据（Weixin / Telegram / Slack / ...）
    //   - 禁用 config.yaml 中对应的平台节点
    // 避免新 profile 与源 profile 共享同一个 bot token 导致互斥冲突。
    let strippedCredentials: string[] = []
    let disabledPlatforms: string[] = []
    let strippedConfigCredentials: string[] = []
    if (clone) {
      try {
        const cleanup = smartCloneCleanup(name)
        strippedCredentials = cleanup.strippedCredentials
        disabledPlatforms = cleanup.disabledPlatforms
        strippedConfigCredentials = cleanup.strippedConfigCredentials
        if (
          strippedCredentials.length > 0 ||
          disabledPlatforms.length > 0 ||
          strippedConfigCredentials.length > 0
        ) {
          logger.info(
            'Smart clone cleanup for "%s": stripped %d env credentials (%s), disabled %d platforms (%s), stripped %d config credentials (%s)',
            name,
            strippedCredentials.length, strippedCredentials.join(','),
            disabledPlatforms.length, disabledPlatforms.join(','),
            strippedConfigCredentials.length, strippedConfigCredentials.join(','),
          )
        }
      } catch (err: any) {
        // 清理失败不应阻断 profile 创建，仅记日志
        logger.error(err, 'Smart clone cleanup failed for "%s"', name)
      }
    }

    const mgr = getGatewayManagerInstance()
    if (mgr) {
      try { await mgr.start(name) } catch (err: any) {
        logger.error(err, 'Failed to start gateway for profile "%s"', name)
      }
    }
    ctx.body = {
      success: true,
      message: output.trim(),
      strippedCredentials,
      disabledPlatforms,
      strippedConfigCredentials,
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
}

export async function get(ctx: any) {
  try {
    const profile = await hermesCli.getProfile(ctx.params.name)
    ctx.body = { profile }
  } catch (err: any) {
    ctx.status = err.message.includes('not found') ? 404 : 500
    ctx.body = { error: err.message }
  }
}

export async function remove(ctx: any) {
  const { name } = ctx.params
  if (name === 'default') {
    ctx.status = 400
    ctx.body = { error: 'Cannot delete the default profile' }
    return
  }
  try {
    const mgr = getGatewayManagerInstance()
    if (mgr) { try { await mgr.stop(name) } catch { } }
    const ok = await hermesCli.deleteProfile(name)
    if (ok) {
      ctx.body = { success: true }
    } else {
      ctx.status = 500
      ctx.body = { error: 'Failed to delete profile' }
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
}

export async function rename(ctx: any) {
  const { new_name } = ctx.request.body as { new_name?: string }
  if (!new_name) {
    ctx.status = 400
    ctx.body = { error: 'Missing new_name' }
    return
  }
  try {
    const ok = await hermesCli.renameProfile(ctx.params.name, new_name)
    if (ok) {
      ctx.body = { success: true }
    } else {
      ctx.status = 500
      ctx.body = { error: 'Failed to rename profile' }
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
}

export async function switchProfile(ctx: any) {
  if (loginIdentity(ctx)?.user.role === 'admin') return selectLegacyProfile(ctx)
  const { name } = ctx.request.body as { name?: string }
  if (!name) {
    ctx.status = 400
    ctx.body = { error: 'Missing profile name' }
    return
  }
  try {
    const output = await hermesCli.useProfile(name)

    // Verify the active_profile file immediately (Hermes CLI writes synchronously)
    // Quick verification with 2 retries to handle edge cases (filesystem delays, concurrency)
    const { getActiveProfileName } = await import('../../services/hermes/hermes-profile')
    let actualActive = getActiveProfileName()

    // Quick retry (max 2 times, 100ms delay each)
    for (let i = 0; i < 2; i++) {
      if (actualActive === name) break
      logger.debug('[switchProfile] Quick retry %d: current=%s, expected=%s', i + 1, actualActive, name)
      await new Promise(r => setTimeout(r, 100))
      actualActive = getActiveProfileName()
    }

    if (actualActive !== name) {
      logger.error('[switchProfile] Verification failed: active_profile is %s (expected %s)', actualActive, name)
      ctx.status = 500
      ctx.body = { error: `Profile switch verification failed - active profile is ${actualActive}` }
      return
    }

    // Update GatewayManager to match the authoritative source
    const mgr = getGatewayManagerInstance()
    if (mgr) { mgr.setActiveProfile(name) }

    try {
      const detail = await hermesCli.getProfile(name)
      logger.debug('Profile detail.path = %s', detail.path)
      if (!existsSync(join(detail.path, 'config.yaml'))) {
        try { await hermesCli.setupReset() } catch { }
      }
      const profileEnv = join(detail.path, '.env')
      if (!existsSync(profileEnv)) {
        writeFileSync(profileEnv, '# Hermes Agent Environment Configuration\n', 'utf-8')
        logger.info('Created .env for: %s', detail.path)
      }
    } catch (err: any) {
      logger.error(err, 'Ensure config failed')
    }

    const drainResult = await SessionDeleter.getInstance().drain(name)
    SessionDeleter.getInstance().switchProfile(name)
    logger.info('[switchProfile] drain result for profile "%s": %d deleted, %d failed', name, drainResult.deleted.length, drainResult.failed.length)
    if (drainResult.failed.length > 0) {
      logger.warn({ profile: name, failed: drainResult.failed }, 'Failed to drain some pending session deletes after profile switch')
    }

    ctx.body = {
      success: true,
      message: output.trim(),
      drained_session_deletes: drainResult.deleted.length,
      failed_session_deletes: drainResult.failed.length,
    }
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  }
}

export async function exportProfile(ctx: Context) {
  const { name } = ctx.params
  if (!isProfileName(name)) {
    ctx.status = 400
    ctx.body = { error: 'Invalid profile name' }
    return
  }
  const directory = await mkdtemp(join(tmpdir(), 'hermes-profile-export-'))
  const filename = `hermes-profile-${name}.tar.gz`
  const outputPath = join(directory, filename)
  let download: ReturnType<typeof createReadStream> | undefined
  try {
    await hermesCli.exportProfile(name, outputPath)
    if (!existsSync(outputPath)) {
      ctx.status = 500
      ctx.body = { error: 'Export file not found' }
      return
    }
    ctx.attachment(filename)
    ctx.set('Content-Type', 'application/gzip')
    download = createReadStream(outputPath)
    download.once('close', () => { void rm(directory, { recursive: true, force: true }).catch(() => {}) })
    ctx.body = download
  } catch (err: any) {
    ctx.status = 500
    ctx.body = { error: err.message }
  } finally {
    if (!download) await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

export async function importProfile(ctx: any) {
  const contentType = ctx.get('content-type') || ''
  if (!contentType.startsWith('multipart/form-data')) {
    ctx.status = 400
    ctx.body = { error: 'Expected multipart/form-data' }
    return
  }
  const boundary = '--' + contentType.split('boundary=')[1]
  if (!boundary || boundary === '--undefined') {
    ctx.status = 400
    ctx.body = { error: 'Missing boundary' }
    return
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of ctx.req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > MAX_PROFILE_UPLOAD_BYTES) {
      ctx.req.resume()
      ctx.status = 413
      ctx.body = { error: 'Profile archive upload exceeds 50 MiB' }
      return
    }
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks).toString('latin1')
  const parts = body.split(boundary).slice(1, -1)
  for (const part of parts) {
    const headerEnd = part.indexOf('\r\n\r\n')
    if (headerEnd === -1) continue
    const header = part.substring(0, headerEnd)
    const data = part.substring(headerEnd + 4, part.length - 2)
    const filenameMatch = header.match(/filename="([^"]+)"/)
    if (!filenameMatch) continue
    const filename = Buffer.from(filenameMatch[1], 'latin1').toString('utf8')
    if (!/\.(?:gz|zip|tgz)$/i.test(filename)) continue
    if (/[\\/:\u0000-\u001f]/.test(filename)) {
      ctx.status = 400
      ctx.body = { error: 'Invalid archive filename' }
      return
    }
    const directory = await mkdtemp(join(tmpdir(), 'hermes-profile-import-'))
    try {
      const archivePath = join(directory, filename)
      await writeFile(archivePath, Buffer.from(data, 'latin1'), { flag: 'wx', mode: 0o600 })
      const result = await hermesCli.importProfile(archivePath)
      ctx.body = { success: true, message: result.trim() }
    } catch (err: any) {
      ctx.status = 500
      ctx.body = { error: err.message }
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
    }
    return
  }
  ctx.status = 400
  ctx.body = { error: 'No archive file found (.gz, .zip, .tgz)' }
}
