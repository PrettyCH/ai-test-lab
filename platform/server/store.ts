import { randomUUID } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { eventSchema, runSchema, type RunEvent, type RunResult } from '../../contracts/index.js'
import { runSpecSchema, type RunDetail, type RunSpec, type RunSummary } from '../../contracts/lab.js'
import type { ModelConfig } from '../../contracts/models.js'
import type { RunOptions } from '../../packages/lab/index.js'
import { RequestError } from './http.js'
import { legacyRuns } from './migration.js'

type Execute = (spec: RunSpec, options: RunOptions) => Promise<RunResult>

interface ActiveRun {
  controller: AbortController
  summary: RunSummary
  done: Promise<void>
}

const columns = `id, spec, created_at, finished_at, status, steps, duration_ms,
  observed, discovered, assertion, reason`

function summaryOf(row: Record<string, SQLOutputValue>): RunSummary {
  return {
    id: String(row.id), spec: runSpecSchema.parse(JSON.parse(String(row.spec))),
    createdAt: String(row.created_at), status: row.status as RunSummary['status'],
    steps: Number(row.steps), durationMs: Number(row.duration_ms),
    observed: Number(row.observed), discovered: Number(row.discovered),
    ...(row.finished_at && { finishedAt: String(row.finished_at) }),
    ...(row.assertion && { assertion: row.assertion as RunSummary['assertion'] }),
    ...(row.reason && { reason: String(row.reason) }),
  }
}

function resultOf(row: Record<string, SQLOutputValue>, run: RunSummary) {
  const result = row.result ? runSchema.parse(JSON.parse(String(row.result))) : undefined
  if (result && (result.runId !== run.id || result.mode !== run.spec.mode)) throw new RequestError(500, '运行结果标识不匹配')
  return result
}

function failed(summary: RunSummary, cancelled: boolean): RunResult {
  return {
    runId: summary.id, mode: summary.spec.mode,
    executionStatus: cancelled ? 'cancelled' : 'error',
    goalStatus: 'unmet',
    assertionStatus: summary.spec.mode === 'check' ? 'inconclusive' : 'not_applicable',
    artifactStatus: 'incomplete',
    reason: cancelled ? '已取消运行' : '执行中断，未获得完整结果',
    steps: summary.steps, durationMs: summary.durationMs, modelCalls: 0, features: [],
  }
}

function account(summary: RunSummary, event: RunEvent, seen: Set<string>) {
  summary.durationMs = event.atMs
  if (event.type === 'action' || event.type === 'reset') summary.steps++
  if (event.type === 'decision' && Array.isArray(event.data.candidates)) {
    for (const item of event.data.candidates) if (typeof item?.id === 'string') seen.add(item.id)
    summary.discovered = seen.size
  }
  if (event.type === 'feedback' && !event.data.replay && event.data.status === 'observed') summary.observed++
}

export class RunStore {
  private active?: ActiveRun

  constructor(private readonly db: DatabaseSync, root: string, private readonly execute: Execute) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, spec TEXT NOT NULL CHECK (json_valid(spec)),
        created_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL,
        steps INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
        observed INTEGER NOT NULL DEFAULT 0, discovered INTEGER NOT NULL DEFAULT 0,
        assertion TEXT, reason TEXT, result TEXT CHECK (result IS NULL OR json_valid(result)),
        event_count INTEGER NOT NULL DEFAULT 0, owner_pid INTEGER
      ) STRICT;
      CREATE INDEX IF NOT EXISTS runs_created ON runs (created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS runs_single_active ON runs (status) WHERE status = 'running';
      CREATE TABLE IF NOT EXISTS run_events (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL CHECK (seq > 0), event TEXT NOT NULL CHECK (json_valid(event)),
        PRIMARY KEY (run_id, seq)
      ) STRICT, WITHOUT ROWID;
    `)

    // A second local server may have opened the DB before failing to bind its port.
    // Recover stale jobs only if their owning process is no longer alive.
    this.transaction(() => {
      const row = db.prepare("SELECT * FROM runs WHERE status = 'running'").get()
      if (!row) return
      if (row.owner_pid) {
        try { process.kill(Number(row.owner_pid), 0); return }
        catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err }
      }
      this.finish(failed(summaryOf(row), false))
    })

    const known = db.prepare('SELECT 1 FROM runs WHERE id = ?')
    const insert = db.prepare('INSERT INTO run_events (run_id, seq, event) VALUES (?, ?, ?)')
    for (const { meta, events, result } of legacyRuns(root, id => !!known.get(id))) {
      this.transaction(() => {
        if (known.get(meta.id)) return
        db.prepare(`INSERT INTO runs (id, spec, created_at, status, event_count)
          VALUES (?, ?, ?, 'error', ?)`).run(meta.id, JSON.stringify(meta.spec), meta.createdAt, events.length)
        const summary: RunSummary = { ...meta, status: 'error', steps: 0, durationMs: 0, observed: 0, discovered: 0 }
        const seen = new Set<string>()
        for (const event of events) {
          insert.run(meta.id, event.seq, JSON.stringify(event))
          account(summary, event, seen)
        }
        const end = result ?? failed(summary, false)
        const at = new Date(Date.parse(meta.createdAt) + end.durationMs)
        this.finish(end, meta.finishedAt ?? (Number.isFinite(at.getTime()) ? at.toISOString() : meta.createdAt))
      })
    }
  }

  private transaction(write: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      write()
      this.db.exec('COMMIT')
    } catch (error) {
      // Some SQLite errors (e.g. SQLITE_FULL) already rolled back the transaction.
      try { this.db.exec('ROLLBACK') } catch { /* no transaction left */ }
      throw error
    }
  }

  private finish(result: RunResult, at = new Date().toISOString()) {
    this.db.prepare(`UPDATE runs SET finished_at = ?, status = ?, steps = ?, duration_ms = ?,
      observed = ?, discovered = ?, assertion = ?, reason = ?, result = ?, owner_pid = NULL
      WHERE id = ?`).run(at, result.executionStatus, result.steps, result.durationMs,
      result.features.filter(f => f.status === 'observed').length, result.features.length,
      result.assertionStatus, result.reason, JSON.stringify(result), result.runId)
  }

  list(): RunSummary[] {
    return this.db.prepare('SELECT ' + columns + ' FROM runs ORDER BY created_at DESC, rowid DESC').all().map(summaryOf)
  }

  result(id: string) {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id)
    if (!row) throw new RequestError(404, '没有这次运行')
    const result = resultOf(row, summaryOf(row))
    if (!result) throw new RequestError(409, '没有可用的运行结果')
    return result
  }

  detail(id: string, after: number): RunDetail {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id)
    if (!row) throw new RequestError(404, '没有这次运行')
    const run = summaryOf(row)
    const events = this.db.prepare(`SELECT seq, event FROM run_events
      WHERE run_id = ? AND seq > ? AND seq <= ? ORDER BY seq`).all(id, after, row.event_count).map((item, index) => {
      const event = eventSchema.parse(JSON.parse(String(item.event)))
      if (event.runId !== id || event.seq !== item.seq || event.seq !== after + index + 1) {
        throw new RequestError(500, '运行轨迹不完整')
      }
      return event
    })
    if (events.length !== Math.max(0, Number(row.event_count) - after)) throw new RequestError(500, '运行轨迹不完整')
    return { run, events, result: resultOf(row, run) }
  }

  start(spec: RunSpec, modelConfig?: ModelConfig) {
    const id = randomUUID()
    const summary: RunSummary = {
      id, spec, createdAt: new Date().toISOString(), status: 'running',
      steps: 0, durationMs: 0, discovered: 0, observed: 0,
    }
    const started = this.db.prepare(`INSERT INTO runs (id, spec, created_at, status, owner_pid)
      VALUES (?, ?, ?, 'running', ?) ON CONFLICT (status) WHERE status = 'running' DO NOTHING`)
    if (this.active || !started.run(id, JSON.stringify(spec), summary.createdAt, process.pid).changes) {
      throw new RequestError(409, '已有任务正在执行，请等待结束或取消后再试')
    }
    const job = { summary, controller: new AbortController(), done: Promise.resolve() }
    this.active = job
    // Return the ID immediately. Keep the slot occupied until cleanup completes.
    job.done = Promise.resolve().then(() => this.process(job, modelConfig))
    return summary
  }

  cancel(id: string) {
    if (!this.db.prepare('SELECT 1 FROM runs WHERE id = ?').get(id)) throw new RequestError(404, '没有这次运行')
    if (this.active?.summary.id !== id) throw new RequestError(409, '该次运行已结束或由其他进程执行')
    this.active.controller.abort()
    return this.active.summary
  }

  async shutdown() {
    const job = this.active
    job?.controller.abort()
    await job?.done
  }

  private async process(job: ActiveRun, modelConfig?: ModelConfig) {
    const { summary, controller } = job
    const seen = new Set<string>()
    let result: RunResult
    let count = 0
    let finished = false
    let traceOK = true
    const onEvent = (raw: RunEvent) => {
      if (!traceOK || this.active !== job) throw new Error('任务已结束')
      try {
        const event = eventSchema.parse(raw)
        if (event.runId !== summary.id || event.seq !== count + 1 || finished ||
          (count === 0) !== (event.type === 'start')) throw new Error('事件顺序错误')
        const next = { ...summary }
        account(next, event, seen)
        this.transaction(() => {
          this.db.prepare('INSERT INTO run_events (run_id, seq, event) VALUES (?, ?, ?)')
            .run(summary.id, event.seq, JSON.stringify(event))
          this.db.prepare(`UPDATE runs SET steps = ?, duration_ms = ?, observed = ?, discovered = ?,
            event_count = ? WHERE id = ?`).run(next.steps, next.durationMs, next.observed,
              next.discovered, event.seq, summary.id)
        })
        Object.assign(summary, next)
        count++
        finished = event.type === 'finish'
      } catch {
        traceOK = false
        controller.abort()
        throw new Error('轨迹写入失败')
      }
    }
    try {
      const raw = await this.execute(summary.spec, { runId: summary.id, signal: controller.signal, onEvent, modelConfig })
      if (raw.runId !== summary.id || raw.mode !== summary.spec.mode || !traceOK) throw new Error('运行结果标识不匹配')
      result = runSchema.parse({ ...raw, artifactStatus: finished ? 'complete' : 'incomplete' })
    } catch {
      result = failed(summary, traceOK && controller.signal.aborted)
    }

    try {
      this.finish(result)
    } catch {
      // The active run already exists. Try a much smaller terminal write.
      try {
        this.finish({ ...failed(summary, false), reason: '未能保存完整的运行记录，请检查磁盘空间' })
      } catch {
        console.error('工作台数据库无法写入，请检查磁盘空间并重启工作台')
      }
    } finally {
      this.active = undefined
    }
  }
}
