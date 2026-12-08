import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const reference = '749408d8aba879612340680ed2c86ab362bd8480'
const expectedDigest = '37ce2408c0bf33061141efb846b8b72b43c83bb13ecb9ff4ec8b2bdadf9d293b'
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE'])
const root = fileURLToPath(new URL('../', import.meta.url))

function readFrozenInventory() {
  const plan = readFileSync(new URL('../docs/quant-compatibility-plan.md', import.meta.url), 'utf8')
  const marker = '## 附录 · 参考版本 HTTP 路径和方法'
  const start = plan.indexOf(marker)
  if (start === -1) throw new Error('找不到冻结的 HTTP 附录')

  const inventory = new Set()
  for (const line of plan.slice(start).split(/\r?\n/)) {
    if (!line.startsWith('- ')) continue
    const match = line.match(/^- `([A-Z]+(?:, [A-Z]+)*) (\/[^`\s]*)`$/)
    if (!match) throw new Error(`无效的附录条目 ${line}`)
    const [, verbs, path] = match
    for (const method of verbs.split(', ')) {
      const operation = `${method} ${path}`
      if (!methods.has(method)) throw new Error(`未知的 HTTP 方法 ${method}`)
      if (inventory.has(operation)) throw new Error(`重复的 HTTP 操作 ${operation}`)
      inventory.add(operation)
    }
  }

  const digest = createHash('sha256').update([...inventory].sort().join('\n')).digest('hex')
  if (digest !== expectedDigest) throw new Error(`HTTP 附录与 ${reference} 的冻结基准不一致`)
  return inventory
}

function readOpenApiInventory(input) {
  const document = JSON.parse(input)
  if (!document?.paths || typeof document.paths !== 'object' || Array.isArray(document.paths)) {
    throw new Error('OpenAPI 文档缺少 paths 对象')
  }

  const inventory = new Set()
  for (const [path, pathItem] of Object.entries(document.paths)) {
    if (path.startsWith('x-')) continue
    if (!path.startsWith('/') || !pathItem || typeof pathItem !== 'object' || Array.isArray(pathItem)) {
      throw new Error(`无效的 OpenAPI 路径 ${path}`)
    }

    if ('$ref' in pathItem) throw new Error(`请先解析 Path Item 引用 ${path}`)
    for (const key of Object.keys(pathItem)) {
      const method = key.toUpperCase()
      if (key === key.toLowerCase() && methods.has(method)) inventory.add(`${method} ${path}`)
    }
  }
  return inventory
}

function compare(expected, candidate) {
  const missing = [...expected].filter(operation => !candidate.has(operation)).sort()
  const extra = [...candidate].filter(operation => !expected.has(operation)).sort()
  console.log(`匹配 ${expected.size - missing.length}/${expected.size} 项，缺少 ${missing.length} 项，新增 ${extra.length} 项`)
  for (const operation of missing) console.log(`- ${operation}`)
  for (const operation of extra) console.log(`+ ${operation}`)
  if (missing.length || extra.length) process.exitCode = 1
}

try {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args[0]?.startsWith('-') && args[0] !== '--verify-reference')) {
    throw new Error('用法 npm run contract:check -- [候选 OpenAPI JSON 路径 | --verify-reference]')
  }

  const expected = readFrozenInventory()
  const count = new Set([...expected].map(operation => operation.split(' ')[1])).size
  console.log(`冻结基准 ${reference.slice(0, 9)}，${count} 个路径、${expected.size} 项 HTTP 操作`)

  if (args[0] === '--verify-reference') {
    const source = execFileSync('git', ['show', `${reference}:docs/openapi.json`], { cwd: root, encoding: 'utf8' })
    compare(expected, readOpenApiInventory(source))
  } else if (args[0]) {
    compare(expected, readOpenApiInventory(readFileSync(args[0], 'utf8')))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
