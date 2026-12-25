import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { runSpecSchema } from '../../contracts/lab.js'
import { getPlatform, type Platform, type SavedTask } from '../../contracts/tasks.js'
import { RequestError } from './http.js'

function taskSpec(input: unknown) {
  const parsed = runSpecSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new RequestError(400, issue.code === 'custom' ? issue.message : '请检查探索任务参数 ' + issue.path.join('.'))
  }
  if (parsed.data.mode !== 'explore') throw new RequestError(400, '仅可保存探索任务')
  if (parsed.data.modelId === 'env') throw new RequestError(400, '请在工作台选择自己的决策模型')
  return parsed.data
}

function checkId(id: string) {
  if (!z.uuid().safeParse(id).success) throw new RequestError(400, '任务标识无效')
}

// A task is an editable configuration. Each run keeps its own copy of the spec.
export class TaskStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL CHECK (platform IN ('web', 'android')),
        spec TEXT NOT NULL CHECK (json_valid(spec)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS tasks_by_platform ON tasks(platform, updated_at DESC);
    `)
  }

  list(platform: Platform): SavedTask[] {
    if (platform !== 'web' && platform !== 'android') throw new RequestError(400, '请选择 Web 或 Android')
    return this.db.prepare(`
      SELECT id, spec, created_at, updated_at FROM tasks
      WHERE platform = ? ORDER BY updated_at DESC, rowid DESC
    `).all(platform).map(row => ({
      id: String(row.id),
      spec: runSpecSchema.parse(JSON.parse(String(row.spec))),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }))
  }

  create(input: unknown): SavedTask {
    const spec = taskSpec(input)
    const id = randomUUID()
    const now = new Date().toISOString()
    this.db.prepare(`
      INSERT INTO tasks (id, platform, spec, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
    `).run(id, getPlatform(spec.target), JSON.stringify(spec), now, now)
    return { id, spec, createdAt: now, updatedAt: now }
  }

  update(id: string, input: unknown): SavedTask {
    checkId(id)
    const spec = taskSpec(input)
    const updatedAt = new Date().toISOString()
    const row = this.db.prepare(`
      UPDATE tasks SET spec = ?, updated_at = ? WHERE id = ? AND platform = ? RETURNING created_at
    `).get(JSON.stringify(spec), updatedAt, id, getPlatform(spec.target))
    if (!row) {
      if (!this.db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(id)) throw new RequestError(404, '没有该探索任务')
      throw new RequestError(400, '编辑任务时不能切换平台')
    }
    return { id, spec, createdAt: String(row.created_at), updatedAt }
  }

  remove(id: string): void {
    checkId(id)
    const result = this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
    if (!result.changes) throw new RequestError(404, '没有该探索任务')
  }
}
