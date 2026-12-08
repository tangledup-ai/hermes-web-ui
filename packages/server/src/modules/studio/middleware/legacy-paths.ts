import type { Middleware } from 'koa'

const studioPrefixes = [
  'update', 'session-categories', 'search/sessions', 'group-chat-link', 'group-chat',
  'app-uploads', 'performance', 'workflows', 'sessions', 'workspace', 'files',
  'usage', 'logs', 'mcu', 'stt', 'tts', 'voice/proxy',
]

export const realtimeLegacyPaths = [
  { legacy: '/api/hermes/realtime/agent-query', canonical: '/api/studio/realtime/agent-query', local: false },
  { legacy: '/api/hermes/realtime/terminal-command', canonical: '/api/studio/realtime/terminal-command', local: false },
]

const paths: Array<{ legacy: string; canonical: string; local: boolean }> = [
  { legacy: '/api/update/identity', canonical: '/api/studio/update/identity', local: false },
  { legacy: '/api/hermes/sessions/search', canonical: '/api/studio/search/sessions', local: true },
  { legacy: '/api/hermes/download', canonical: '/api/studio/files/download', local: true },
  ...realtimeLegacyPaths,
  ...studioPrefixes.map(name => ({
    legacy: `/api/hermes/${name}`,
    canonical: `/api/studio/${name}`,
    local: ['update', 'search/sessions', 'group-chat', 'sessions', 'workspace', 'files', 'usage', 'logs', 'tts'].includes(name),
  })),
]

function matches(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + '/')
}

export function canonicalPathForLegacy(path: string): string | undefined {
  const entry = paths.find(item => matches(path, item.legacy))
  return entry ? entry.canonical + path.slice(entry.legacy.length) : undefined
}

export const legacyPaths: Middleware = async (ctx, next) => {
  const path = ctx.path
  const entry = paths.find(item => matches(path, item.legacy) || matches(path, item.canonical))
  if (!entry) return next()

  const legacy = matches(path, entry.legacy)
  const canonical = legacy ? entry.canonical + path.slice(entry.legacy.length) : path
  ctx.state.studioPath = canonical
  if (legacy) {
    ctx.set('Deprecation', 'true')
    ctx.set('X-Hermes-Studio-Canonical-Path', canonical)
  }
  const original = ctx.url
  const suffix = canonical.slice(entry.canonical.length)
  ctx.url = (entry.local ? entry.legacy + suffix : canonical) + original.slice(path.length)
  try {
    await next()
  } finally {
    ctx.url = original
  }
}
