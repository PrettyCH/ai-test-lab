import { randomUUID } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { z } from 'zod'
import { maxImageBytes, type ChatTurn, type Persona, type Thread, type ThreadSummary } from '../../contracts/chat.js'
import { buildMessages, parseReply, type ChatContext } from '../../packages/chat/index.js'
import { completeJson, withImage } from '../../packages/models/completion.js'
import { RequestError } from './http.js'
import type { ModelRouter } from './routing.js'
import type { RunStore } from './store.js'

const prompt = z.strictObject({
  modelId: z.uuid().optional(),
  text: z.string().trim().min(1).max(3000),
  mode: z.enum(['task', 'persona', 'analysis', 'vision']),
  image: z.string().max(4 * Math.ceil(maxImageBytes / 3) + 32).optional(),
  threadId: z.uuid().optional(),
  runId: z.uuid().optional(),
  personaId: z.uuid().optional(),
})

// Only explicit inline images are accepted. Never let a provider fetch an
// arbitrary file or URL. The request payload does not enter the conversation.
function validateImage(image: string) {
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image)
  if (!match) return false
  const bytes = Buffer.from(match[2], 'base64')
  if (bytes.length > maxImageBytes || bytes.length < 16 || bytes.toString('base64') !== match[2]) return false
  if (match[1] === 'png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  return bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
}

const personaSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  profile: z.string().trim().min(1).max(1200),
})

function summary(row: Record<string, SQLOutputValue>): ThreadSummary {
  return {
    id: String(row.id), title: String(row.title), mode: row.mode as ThreadSummary['mode'],
    updatedAt: String(row.updated_at),
    runId: row.run_id ? String(row.run_id) : undefined,
    personaId: row.persona_id ? String(row.persona_id) : undefined,
  }
}

export class ChatStore {
  constructor(private readonly db: DatabaseSync, private readonly router: ModelRouter, private readonly runs: RunStore) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS personas (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, profile TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, mode TEXT NOT NULL,
        run_id TEXT REFERENCES runs(id),
        persona_id TEXT REFERENCES personas(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL, turns TEXT NOT NULL CHECK(json_valid(turns))
      ) STRICT;
    `)
  }

  personas(): Persona[] {
    return this.db.prepare('SELECT id, name, profile FROM personas ORDER BY rowid DESC').all()
      .map(r => ({ id: String(r.id), name: String(r.name), profile: String(r.profile) }))
  }

  savePersona(input: unknown): Persona {
    const parsed = personaSchema.safeParse(input)
    if (!parsed.success) throw new RequestError(400, '请填写人物名称和画像')
    const persona = { id: randomUUID(), ...parsed.data }
    this.db.prepare('INSERT INTO personas(id, name, profile) VALUES (?, ?, ?)')
      .run(persona.id, persona.name, persona.profile)
    return persona
  }

  removePersona(id: string) {
    if (!this.db.prepare('DELETE FROM personas WHERE id = ?').run(id).changes) {
      throw new RequestError(404, '没有该测试人物')
    }
  }

  list(): ThreadSummary[] {
    return this.db.prepare(`SELECT id, title, mode, run_id, persona_id, updated_at
      FROM conversations ORDER BY updated_at DESC, rowid DESC`).all().map(summary)
  }

  thread(id: string): Thread {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id)
    if (!row) throw new RequestError(404, '没有这段对话')
    return { ...summary(row), turns: JSON.parse(String(row.turns)) }
  }

  remove(id: string) {
    if (!this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id).changes) {
      throw new RequestError(404, '没有这段对话')
    }
  }

  async send(input: unknown, signal: AbortSignal): Promise<Thread> {
    const parsed = prompt.safeParse(input)
    if (!parsed.success) throw new RequestError(400, '请选择模型、对话类型并填写 1 至 3000 字的消息')
    const { mode, text, modelId, threadId, runId, personaId, image } = parsed.data
    if (mode === 'vision' ? !image || !validateImage(image) : image !== undefined) {
      throw new RequestError(400, '仅图片分析可上传一张不超过 3 MB 的 PNG 或 JPEG 图片')
    }
    if ((mode === 'analysis') !== Boolean(runId) || (personaId && mode !== 'task')) {
      throw new RequestError(400, '请检查选中的运行记录或测试人物')
    }
    const old = threadId ? this.thread(threadId) : undefined
    if (old && (old.mode !== mode || old.runId !== runId || old.personaId !== personaId)) {
      throw new RequestError(409, '这段对话的上下文已改变，请新建对话')
    }
    if (old && old.turns.length >= 40) throw new RequestError(409, '已达到单段对话上限，请新建对话')
    const run = runId ? this.runs.detail(runId, 0) : undefined
    if (run && (!run.result || run.run.status === 'running')) throw new RequestError(409, '请先选择已结束的运行记录')
    const persona = personaId ? this.personas().find(p => p.id === personaId) : undefined
    if (personaId && !persona) throw new RequestError(404, '没有该测试人物')
    const { config, model } = this.router.select(mode === 'persona' ? 'chat' : mode,
      modelId ?? old?.turns.at(-1)?.modelId)
    const history: ChatContext['history'] = []
    for (const turn of old?.turns.slice(-4) ?? []) {
      history.push({ role: 'user', content: turn.text }, { role: 'assistant', content: JSON.stringify(turn.reply) })
    }
    const messages = buildMessages({ mode, text, history, run, persona: persona && { name: persona.name, profile: persona.profile } })
    const promptMessages = image
      ? [...messages.slice(0, -1), withImage(messages.at(-1)!.content, image)] : messages
    const reply = await completeJson(config, promptMessages, signal, content => parseReply(mode, content))
    signal.throwIfAborted()
    const turn: ChatTurn = { text, reply, modelId: model.id, model: config.model, createdAt: new Date().toISOString() }
    const id = threadId ?? randomUUID()
    // Do not keep a transaction open during inference. Only commit a successful
    // pair if the conversation still exists at the version we sent.
    if (old) {
      const result = this.db.prepare(`UPDATE conversations SET turns = json_insert(turns, '$[#]', json(?)), updated_at = ?
        WHERE id = ? AND json_array_length(turns) = ? AND persona_id IS ?`)
        .run(JSON.stringify(turn), turn.createdAt, id, old.turns.length, personaId ?? null)
      if (!result.changes) throw new RequestError(409, '对话已更新，请重新打开后再试')
    } else {
      if (personaId && !this.db.prepare('SELECT 1 FROM personas WHERE id = ?').get(personaId)) {
        throw new RequestError(409, '已删除该测试人物')
      }
      this.db.prepare(`INSERT INTO conversations(id, title, mode, run_id, persona_id, updated_at, turns)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(id, Array.from(text.replace(/\s+/g, ' ')).slice(0, 36).join(''), mode, runId ?? null,
          personaId ?? null, turn.createdAt, JSON.stringify([turn]))
    }
    return this.thread(id)
  }
}
