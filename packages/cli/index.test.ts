import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { eventSchema, runSchema } from '../../contracts/index.js'

test('CLI 保存可关联证据的运行结果，真实价差以独立退出码报告', t => {
  const work = mkdtempSync(join(tmpdir(), 'ai-test-cli-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const entry = fileURLToPath(new URL('./index.ts', import.meta.url))
  const child = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), entry,
    'check', '--scenario', 'mismatch', '--json'], { cwd: work, encoding: 'utf8', timeout: 20_000 })
  assert.equal(child.status, 2, child.stderr)
  const run = runSchema.parse(JSON.parse(child.stdout))
  const dir = join(work, 'output', run.runId)
  assert.equal(run.artifactStatus, 'complete')
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')), run)
  const events = readFileSync(join(dir, 'trace.jsonl'), 'utf8').trim().split('\n')
    .map(line => eventSchema.parse(JSON.parse(line)))
  assert.equal(events.at(-1)?.type, 'finish')
  assert.ok(events.every(e => e.runId === run.runId))
  const evidence = events.filter(e => e.type === 'observation' && run.price?.evidenceIds.includes(String(e.data.id)))
  assert.equal(evidence.length, 2)
})

test('CLI 使用本地模拟的模型端点做选择，遇到认证分支后继续其他入口', async t => {
  const { createServer } = await import('node:http')
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const work = mkdtempSync(join(tmpdir(), 'ai-test-model-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const requests: string[] = []
  const endpoint = createServer(async (req, res) => {
    const parts = []
    for await (const part of req) parts.push(part)
    const body = Buffer.concat(parts).toString()
    requests.push(body)
    const { candidates } = JSON.parse(JSON.parse(body).messages[1].content) as {
      candidates: { id: string, name: string, effect: unknown }[]
    }
    const selected = candidates.find(c => c.name === '收藏') ?? candidates[0]
    const content = JSON.stringify({ id: selected.id, effect: selected.effect })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 42, completion_tokens: 7 } }))
  })
  await new Promise<void>((resolve, reject) => {
    endpoint.once('error', reject)
    endpoint.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => endpoint.close())
  const address = endpoint.address()
  assert.ok(address && typeof address === 'object')
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./index.ts', import.meta.url)),
    'explore', '--actor', 'model', '--goal', '优先收藏', '--json',
  ], {
    cwd: work, timeout: 20_000,
    env: { ...process.env, AI_TEST_MODEL: 'local-stub', AI_TEST_API_KEY: 'mock-secret-key',
      AI_TEST_ENDPOINT: 'http://127.0.0.1:' + address.port + '/v1/chat/completions' },
  })
  const run = runSchema.parse(JSON.parse(stdout))
  assert.equal(run.modelCalls, requests.length)
  assert.ok(requests.length > 1)
  assert.match(requests[0], /优先收藏/)
  assert.doesNotMatch(requests.join(''), /删除搜索记录|mock-secret-key|模拟验证码/)
  assert.equal(run.features.find(f => f.name === '收藏')?.status, 'auth_required')
  assert.equal(run.features.find(f => f.name === '仅看有货')?.status, 'observed')
  const trace = readFileSync(join(work, 'output', run.runId, 'trace.jsonl'), 'utf8')
  assert.doesNotMatch(trace, /mock-secret-key|模拟验证码/)
  const events = trace.trim().split('\n').map(line => eventSchema.parse(JSON.parse(line)))
  assert.equal(events.find(e => e.type === 'action')?.data.target, '收藏')
  assert.deepEqual(events.find(e => e.type === 'decision')?.data.usage, { input: 42, output: 7 })
})
