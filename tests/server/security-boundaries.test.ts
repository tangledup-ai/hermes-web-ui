import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'

const cli = vi.hoisted(() => ({ exportProfile: vi.fn(), importProfile: vi.fn() }))
vi.mock('../../packages/server/src/services/hermes/hermes-cli', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../packages/server/src/services/hermes/hermes-cli')>(),
  ...cli,
}))

it('keeps configuration, skills, cron output and profile archives inside their boundaries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quant-boundaries-'))
  const home = join(root, 'hermes')
  vi.stubEnv('HERMES_HOME', home)
  vi.stubEnv('HERMES_WEB_UI_HOME', join(root, 'studio'))
  const skill = join(home, 'skills', 'sample')
  const cron = join(home, 'cron', 'output', 'job')
  await Promise.all([mkdir(skill, { recursive: true }), mkdir(cron, { recursive: true })])
  await writeFile(join(home, 'config.yaml'), 'section:\n  keep: true\n')
  await writeFile(join(skill, 'example.md'), 'skill file')
  await writeFile(join(skill, 'SKILL.md'), '# Sample skill')
  await writeFile(join(cron, 'report.md'), 'job output')
  await writeFile(join(home, 'private.md'), 'fixture outside the allowed directory')
  if (process.platform !== 'win32') {
    await symlink(join(home, 'private.md'), join(skill, 'outside.md'))
    await symlink(join(home, 'private.md'), join(cron, 'outside.md'))
    await symlink(cron, join(home, 'skills', 'outside-directory'))
    const linkedSkill = join(home, 'skills', 'outside-metadata')
    await mkdir(linkedSkill)
    await symlink(join(home, 'private.md'), join(linkedSkill, 'SKILL.md'))
    await symlink(join(root, 'missing-outside.md'), join(home, 'pending.md'))
  }
  cli.exportProfile.mockImplementation(async (_profile: string, file: string) => {
    await writeFile(file, 'archive fixture')
    return ''
  })
  cli.importProfile.mockImplementation(async (file: string) => {
    expect(basename(file)).toBe('sample.tar.gz')
    expect(await readFile(file, 'utf8')).toBe('archive fixture')
    expect(await stat(dirname(file))).toBeDefined()
    return 'imported'
  })
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { closeDb } = await import('../../packages/server/src/db')
  const server = createHttpApp('fixture-token', root).listen(0, '127.0.0.1')

  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    const call = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${address.port}${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: 'Bearer fixture-token' },
    })
    const update = (section: string, values: object) => call('/api/hermes/config', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ section, values }),
    })
    expect((await update('section', { add: 'value' })).status).toBe(200)
    expect((await update('constructor', {})).status).toBe(400)
    expect((await update('section', { rows: [{ ['__proto__']: {} }] })).status).toBe(400)
    expect(await (await call('/api/hermes/config?section=section')).json()).toEqual({ section: { keep: true, add: 'value' } })

    const fileRequest = (path: string, body: object, method: string) => call(`/api/hermes/files/${path}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    expect((await fileRequest('write', { path: 'regular.md', content: 'supported' }, 'PUT')).status).toBe(200)
    expect((await fileRequest('copy', { srcPath: 'regular.md', destPath: '.env' }, 'POST')).status).toBe(403)
    expect((await fileRequest('delete', { path: '.', recursive: true }, 'DELETE')).status).toBe(403)
    if (process.platform !== 'win32') {
      expect((await fileRequest('write', { path: 'pending.md', content: 'rejected' }, 'PUT')).status).toBe(404)
      await expect(stat(join(root, 'missing-outside.md'))).rejects.toHaveProperty('code', 'ENOENT')
    }

    expect(await (await call('/api/hermes/skills/misc/sample/example.md')).json()).toEqual({ content: 'skill file' })
    expect(await (await call('/api/hermes/skills/misc/sample/files')).json()).toMatchObject({
      files: expect.arrayContaining([expect.objectContaining({ name: 'example.md' })]),
    })
    expect(await (await call('/api/cron-history/job/report.md')).json()).toMatchObject({ content: 'job output' })
    if (process.platform !== 'win32') {
      const catalog = await (await call('/api/hermes/skills')).json()
      expect(JSON.stringify(catalog)).toContain('sample')
      expect(JSON.stringify(catalog)).not.toContain('outside-metadata')
      expect((await call('/api/hermes/skills/misc/sample/outside.md')).status).toBe(403)
      expect((await call('/api/hermes/skills/misc/outside-directory/files')).status).toBe(403)
      expect((await call('/api/cron-history/job/outside.md')).status).toBe(403)
      expect(await (await call('/api/cron-history?jobId=job')).json()).toMatchObject({ runs: [{ fileName: 'report.md' }] })
    }

    const exportArchive = () => call('/api/hermes/profiles/default/export', { method: 'POST' })
    const archives = await Promise.all([exportArchive(), exportArchive()])
    for (const archive of archives) {
      expect(archive.headers.get('content-disposition')).toContain('hermes-profile-default.tar.gz')
      expect(await archive.text()).toBe('archive fixture')
    }
    const paths = cli.exportProfile.mock.calls.map(([, file]) => file)
    expect(new Set(paths).size).toBe(2)
    const body = new FormData()
    body.append('file', new Blob(['archive fixture']), 'sample.tar.gz')
    const imported = await call('/api/hermes/profiles/import', { method: 'POST', body })
    expect(await imported.json()).toEqual({ success: true, message: 'imported' })
    await expect(stat(dirname(cli.importProfile.mock.calls[0][0]))).rejects.toHaveProperty('code', 'ENOENT')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    closeDb()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
