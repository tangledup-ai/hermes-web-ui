import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'

const script = new URL('../../scripts/check-http-contracts.mjs', import.meta.url)
const plan = new URL('../../docs/quant-compatibility-plan.md', import.meta.url)

function createFixture(context, editPlan = text => text) {
  const root = mkdtempSync(join(tmpdir(), 'quant-http-contract-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'))
  mkdirSync(join(root, 'docs'))
  const entry = join(root, 'scripts', 'check-http-contracts.mjs')
  copyFileSync(script, entry)
  writeFileSync(join(root, 'docs', 'quant-compatibility-plan.md'), editPlan(readFileSync(plan, 'utf8')))
  return { root, run: (...args) => spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8' }) }
}

test('validates the frozen inventory without any Git metadata', context => {
  const { run } = createFixture(context)
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /604.*718/)
})

test('detects a different method or path even when the operation count is unchanged', context => {
  const { run } = createFixture(context, text => text.replace('- `GET /health`', '- `HEAD /health`'))
  const result = run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /冻结基准不一致/)
})

test('reports a duplicated operation separately from a fingerprint mismatch', context => {
  const { run } = createFixture(context, text => text.replace('- `GET /health`', '- `GET /health`\n- `GET /health`'))
  const result = run()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /重复的 HTTP 操作 GET \/health/)
})

test('reports missing operations and unexpected additions in a candidate', context => {
  const { root, run } = createFixture(context)
  const candidate = join(root, 'candidate.json')
  writeFileSync(candidate, JSON.stringify({ paths: { '/health': { get: {} }, '/untracked': { post: {} } } }))
  const result = run(candidate)
  assert.equal(result.status, 1)
  assert.match(result.stdout, /1\/718.*717.*1/)
  assert.match(result.stdout, /^\+ POST \/untracked$/m)
  assert.match(result.stdout, /^- GET \/livez$/m)
})

test('requires references to be resolved rather than silently omitting operations', context => {
  const { root, run } = createFixture(context)
  const candidate = join(root, 'candidate.json')
  writeFileSync(candidate, JSON.stringify({ paths: { '/health': { $ref: './health.json' } } }))
  const result = run(candidate)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /请先解析 Path Item 引用 \/health/)
})
