import { realpath } from 'fs/promises'
import { isAbsolute, relative, sep } from 'path'

export function isChild(root: string, path: string): boolean {
  const child = relative(root, path)
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

export async function resolveExistingChild(root: string, path: string): Promise<string> {
  const denied = () => Object.assign(new Error('Path is outside its allowed directory'), { code: 'OUTSIDE_DIRECTORY' })
  if (!isChild(root, path)) throw denied()
  const [actualRoot, actualPath] = await Promise.all([realpath(root), realpath(path)])
  if (!isChild(actualRoot, actualPath)) throw denied()
  return actualPath
}
