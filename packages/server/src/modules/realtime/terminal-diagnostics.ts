import { lstat, opendir, realpath } from 'node:fs/promises'
import { arch, release, type } from 'node:os'
import { relative, resolve } from 'node:path'
import { profilePath } from '../../services/hermes/hermes-profile'
import { isSensitivePath } from '../../services/hermes/file-provider'
import { resolveExistingChild } from '../../services/path-boundary'
import { SpeechError } from '../speech/errors'

const supported = /^(?:(?:\/usr)?\/bin\/)?(printf|echo|pwd|uname|ls)$/
const machineNames: Record<string, string> = { x64: 'x86_64', arm64: 'aarch64', ia32: 'i686' }
const outputLimit = 3072
const entriesLimit = 128
const closedPaths = new Set(['profiles', 'config.yaml', 'auth.json', 'credentials.json', 'state.db', 'user.md', 'soul.md'])
const invalid = () => new SpeechError(400, 'Invalid terminal diagnostic arguments')
const denied = () => new SpeechError(403, 'Terminal diagnostic is outside the allowed scope')

function listed(name: string): boolean {
  return !name.startsWith('.') && !closedPaths.has(name.toLowerCase()) && !isSensitivePath(name)
}

async function listDirectory(profile: string, args: string[], signal: AbortSignal) {
  const names = args[0] === '-1' ? args.slice(1) : args
  const path = names[0] ?? '.'
  if (names.length > 1) throw invalid()
  const root = profilePath(profile)
  let target = root
  if (path !== '.') {
    if (path.includes('\\') || path.includes(':') || path.split('/').some(part => !part || part.startsWith('-') || !listed(part))) throw denied()
    try {
      target = await resolveExistingChild(root, resolve(root, path))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'OUTSIDE_DIRECTORY') throw denied()
      throw new SpeechError(404, 'Diagnostic directory is unavailable')
    }
  }
  try {
    if (!(await lstat(target)).isDirectory()) throw new SpeechError(404, 'Diagnostic directory is unavailable')
    // A symlink into another part of the Profile must obey the same name restrictions.
    if (path !== '.' && relative(await realpath(root), target).split(/[\\/]/).some(part => !listed(part))) throw denied()
    const entries: string[] = []
    for await (const entry of await opendir(target)) {
      signal.throwIfAborted()
      if (!entry.isSymbolicLink() && listed(entry.name)) entries.push(entry.name.replace(/\p{C}/gu, '�'))
      if (entries.length >= entriesLimit) break
    }
    return entries.length ? entries.sort().join('\n') + '\n' : ''
  } catch (error) {
    if (error instanceof SpeechError || signal.aborted) throw error
    throw new SpeechError(404, 'Diagnostic directory is unavailable')
  }
}

function formatText(args: string[]) {
  const [format = '', ...values] = args
  if (format.replace(/%%|%s/gu, '').includes('%')) throw invalid()
  let index = 0
  return format.replace(/%%|%s/gu, token => token === '%%' ? '%' : values[index++] ?? '')
}

function machine(args: string[]) {
  if (args.length === 0) return type() + '\n'
  if (args.some(arg => !/^-[srm]+$/.test(arg))) throw invalid()
  const flags = args.join('')
  const machineArch = machineNames[arch()] ?? arch()
  return [flags.includes('s') && type(), flags.includes('r') && release(), flags.includes('m') && machineArch]
    .filter(Boolean).join(' ') + '\n'
}

export async function terminalDiagnostic(profile: string, input: unknown, signal: AbortSignal) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid()
  const request = input as Record<string, unknown>
  if (Object.keys(request).some(key => key !== 'command' && key !== 'args')) throw invalid()
  if (typeof request.command !== 'string' || !request.command.trim() || request.command.length > 512) throw invalid()
  const match = supported.exec(request.command.trim())
  if (!match) throw new SpeechError(403, 'Unsupported realtime diagnostic command')
  const args = request.args ?? []
  if (!Array.isArray(args) || args.length > 64 ||
      args.some(value => typeof value !== 'string' || value.length > 4000 || value.includes('\0'))) throw invalid()
  signal.throwIfAborted()

  let stdout: string
  switch (match[1]) {
    case 'pwd':
      if (args.length) throw invalid()
      stdout = profilePath(profile) + '\n'
      break
    case 'uname':
      stdout = machine(args)
      break
    case 'echo':
      stdout = args[0] === '-n' ? args.slice(1).join(' ') : args.join(' ') + '\n'
      break
    case 'printf':
      stdout = formatText(args)
      break
    case 'ls':
      stdout = await listDirectory(profile, args, signal)
      break
    default:
      throw denied()
  }
  const bytes = Buffer.from(stdout)
  const truncated = bytes.length > outputLimit
  let length = truncated ? outputLimit : bytes.length
  while (truncated && (bytes[length] & 0xc0) === 0x80) length--
  return { ok: true, exitCode: 0, stdout: bytes.toString('utf8', 0, length), stderr: '', truncated }
}
