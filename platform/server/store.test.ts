import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { RunEvent, RunResult } from '../../contracts/index.js'
import { runSpecSchema } from '../../contracts/lab.js'
import { RunStore } from './store.js'

const spec = runSpecSchema.parse({ name: 'SQLite 测试', target: 'web-demo' })

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'lab-store-'))
  const connections = new Set<DatabaseSync>()
  t.after(() => {
    for (const db of connections) db.close()
    rmSync(root, { recursive: true, force: true })
  })
  function open() {
    const db = new DatabaseSync(join(root, 'lab.sqlite'))
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON')
    connections.add(db)
    return db
  }
  return { root, open }
}

function event(runId: string, seq: number, type: RunEvent['type']): RunEvent {
  return { runId, seq, type, atMs: seq, data: {} }
}
function result(runId: string): RunResult {
  return {
    runId, mode: 'explore', executionStatus: 'completed', artifactStatus: 'complete',
    goalStatus: 'achieved', assertionStatus: 'not_applicable', reason: '完成',
    steps: 1, durationMs: 3, modelCalls: 0, features: [],
  }
}
function legacy(root: string) {
  const id = randomUUID()
  const dir = join(root, id)
  mkdirSync(dir)
  const events = [event(id, 1, 'start'), event(id, 2, 'action'), event(id, 3, 'finish')]
  writeFileSync(join(dir, 'lab.json'), JSON.stringify({ id, spec, createdAt: '2026-01-01T00:00:00.000Z' }))
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result(id)))
  const log = join(dir, 'trace.jsonl')
  const trace = events.map(e => JSON.stringify(e)).join('\n') + '\n'
  writeFileSync(log, trace)
  return { id, dir, log, events, trace }
}
const neverRun = async (): Promise<never> => { throw new Error('不应自动重放历史') }

test('旧工作台迁移保留原件，忽略 CLI 与无效清单，再次启动从库读取配置、结果和轨迹', t => {
  const { root, open } = fixture(t)
  const { id, dir, log, trace, events } = legacy(root)
  const cli = legacy(root)
  rmSync(join(cli.dir, 'lab.json'))
  const damaged = legacy(root)
  writeFileSync(join(damaged.dir, 'lab.json'), '{')
  const first = new RunStore(open(), root, neverRun)
  assert.equal(readFileSync(log, 'utf8'), trace)
  assert.deepEqual(first.list().map(run => run.id), [id])
  const initial = first.detail(id, 0)
  assert.deepEqual(initial.run.spec, spec)
  assert.deepEqual(initial.result, result(id))
  assert.deepEqual(initial.events, events)
  writeFileSync(log, 'not json')
  const second = new RunStore(open(), root, neverRun)
  assert.deepEqual(second.detail(id, 0), initial)
  rmSync(dir, { recursive: true })
  const third = new RunStore(open(), root, neverRun)
  assert.deepEqual(third.detail(id, 1).events, events.slice(1))
  assert.deepEqual(third.detail(id, 99).events, [])
})

test('仅迁移连续同源事件，缺失、损坏或未提交的轨迹不得标记为完整', t => {
  const { root, open } = fixture(t)
  const wrong = legacy(root)
  writeFileSync(wrong.log, JSON.stringify(event(randomUUID(), 1, 'start')) + '\n')
  const gap = legacy(root)
  writeFileSync(gap.log, JSON.stringify(gap.events[0]) + '\n' + JSON.stringify(gap.events[2]) + '\n')
  const truncated = legacy(root)
  writeFileSync(truncated.log, truncated.trace.trimEnd())
  const missing = legacy(root)
  rmSync(missing.log)
  const other = legacy(root)
  writeFileSync(join(other.dir, 'result.json'), JSON.stringify(result(missing.id)))
  const normal = legacy(root)
  const store = new RunStore(open(), root, neverRun)
  for (const [sample, count] of [[wrong, 0], [gap, 1], [truncated, 2], [missing, 0]] as const) {
    const detail = store.detail(sample.id, 0)
    assert.equal(detail.result?.artifactStatus, 'incomplete')
    assert.deepEqual(detail.events, sample.events.slice(0, count))
  }
  assert.equal(store.detail(other.id, 0).run.status, 'error')
  assert.equal(store.detail(other.id, 0).result?.runId, other.id)
  assert.equal(store.detail(normal.id, 0).result?.artifactStatus, 'complete')
})

test('运行中就能跨连接按游标读取，独占直到收尾，重启不重试未结束的任务', async t => {
  const { root, open } = fixture(t)
  const db = open()
  let resume!: () => void
  const wait = new Promise<void>(resolve => { resume = resolve })
  const owner = new RunStore(db, root, async (_, { runId, onEvent }) => {
    onEvent(event(runId, 1, 'start'))
    onEvent(event(runId, 2, 'action'))
    await wait
    onEvent(event(runId, 3, 'finish'))
    return result(runId)
  })
  const { id } = owner.start(spec)
  await setImmediate()
  const reader = new RunStore(open(), root, neverRun)
  assert.equal(reader.detail(id, 1).run.steps, 1)
  assert.deepEqual(reader.detail(id, 1).events, [event(id, 2, 'action')])
  assert.throws(() => reader.start(spec), /已有任务/)
  resume()
  await setImmediate()
  assert.equal(reader.detail(id, 2).result?.artifactStatus, 'complete')
  assert.deepEqual(reader.detail(id, 2).events, [event(id, 3, 'finish')])
  assert.ok(!readdirSync(root).includes(id))
  const interrupted = randomUUID()
  db.prepare(`INSERT INTO runs (id, spec, created_at, status)
    VALUES (?, ?, ?, 'running')`).run(interrupted, JSON.stringify(spec), new Date().toISOString())
  const restored = new RunStore(open(), root, neverRun)
  assert.equal(restored.detail(interrupted, 0).run.status, 'error')
  assert.equal(restored.detail(interrupted, 0).result?.artifactStatus, 'incomplete')
  assert.equal(restored.detail(id, 0).run.status, 'completed')
})

test('事件与摘要同事务，写入失败时保留已提交前缀并中止执行', async t => {
  const { root, open } = fixture(t)
  const db = open()
  const store = new RunStore(db, root, async (_, { runId, onEvent }) => {
    onEvent(event(runId, 1, 'start'))
    onEvent(event(runId, 2, 'action'))
    return result(runId)
  })
  db.exec(`CREATE TRIGGER fail_summary BEFORE UPDATE OF event_count ON runs
    WHEN NEW.event_count = 2 BEGIN SELECT RAISE(ABORT, 'failure'); END`)
  const { id } = store.start(spec)
  await setImmediate()
  const { events, run, result: end } = store.detail(id, 0)
  assert.deepEqual(events, [event(id, 1, 'start')])
  assert.equal(run.status, 'error')
  assert.equal(run.steps, 0)
  assert.equal(end?.artifactStatus, 'incomplete')
})
