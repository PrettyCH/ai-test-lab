import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  supports, type ModelConfig, type ModelInfo, type ModelInput, type ModelRoutes,
  type ModelScene, type ProviderInfo, type ProviderInput,
} from '../../contracts/models.js'
import { RequestError } from './http.js'
import { ProviderVault } from './provider-vault.js'

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}\p{Cs}]+$/u)
const providerInput = z.strictObject({
  name: text(80),
  protocol: z.literal('openai'),
  endpoint: text(2048),
  apiKey: z.string().trim().min(1).max(4096).regex(/^[!-~]+$/).optional(),
  clearKey: z.boolean().optional(),
})
const price = z.number().min(0).max(1_000_000_000).optional()
const capabilities = z.array(z.enum(['text', 'reasoning', 'vision'])).min(1).max(3)
  .refine(items => new Set(items).size === items.length)
const modelInput = z.strictObject({
  name: text(80), model: text(200), providerId: z.uuid(),
  capabilities, currency: z.enum(['CNY', 'USD']), inputPrice: price, outputPrice: price,
})
// Keep the original single-model API for older local clients.
const legacyInput = providerInput.omit({ protocol: true }).extend({ model: text(200) })
const scenes = z.enum(['chat', 'task', 'analysis', 'actor', 'vision'])

function rejectPublicKey(key: string | undefined, fields: string[]) {
  if (key && fields.some(field => field === key || (key.length >= 8 && field.includes(key)))) {
    throw new RequestError(400, '请勿将密钥写入公开名称、模型 ID 或服务地址')
  }
}

function validateProvider(input: unknown): ProviderInput {
  const parsed = providerInput.safeParse(input)
  if (!parsed.success) throw new RequestError(400, '请检查服务商名称、协议、地址和密钥格式')
  const value = parsed.data
  const url = URL.parse(value.endpoint)
  if (!url || !/^https?:\/\//i.test(value.endpoint) || /[\s\\?#]/.test(value.endpoint) ||
    url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new RequestError(400, '请填写完整的 HTTPS 或本机 HTTP 模型地址，不含凭据、查询参数和片段')
  }
  if (value.apiKey && value.clearKey) throw new RequestError(400, '不能同时设置和清除密钥')
  rejectPublicKey(value.apiKey, [value.name, value.endpoint])
  return value
}

function initialize(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, protocol TEXT NOT NULL CHECK(protocol = 'openai'),
      endpoint TEXT NOT NULL, encrypted_key BLOB
    ) STRICT;
    CREATE TABLE IF NOT EXISTS model_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1), default_id TEXT, key_hash TEXT,
      default_chosen INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    INSERT OR IGNORE INTO model_settings(id) VALUES(1);
  `)
  const legacy = db.prepare("SELECT 1 FROM pragma_table_info('models') WHERE name = 'encrypted_key'").get()
  if (!db.prepare("SELECT 1 FROM pragma_table_info('model_settings') WHERE name = 'default_chosen'").get()) {
    db.exec('ALTER TABLE model_settings ADD COLUMN default_chosen INTEGER NOT NULL DEFAULT 0')
  }
  if (legacy) db.exec('ALTER TABLE models RENAME TO legacy_models')
  db.exec(`
    CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, model TEXT NOT NULL,
      provider_id TEXT NOT NULL REFERENCES providers(id),
      capabilities TEXT NOT NULL CHECK(json_valid(capabilities)),
      currency TEXT NOT NULL CHECK(currency IN ('USD','CNY')),
      input_price REAL, output_price REAL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS models_by_provider ON models(provider_id);
    CREATE TABLE IF NOT EXISTS model_routes (
      scene TEXT PRIMARY KEY, model_id TEXT NOT NULL REFERENCES models(id)
    ) STRICT;
  `)
  if (!legacy) return
  // Preserve [id, endpoint] exactly, so old AES-GCM authentication still works.
  // Equal endpoints may use different accounts. Never merge their credentials.
  db.exec(`
    INSERT INTO providers(id, name, protocol, endpoint, encrypted_key)
      SELECT id, name, 'openai', endpoint, encrypted_key FROM legacy_models ORDER BY rowid;
    INSERT INTO models(id, name, model, provider_id, capabilities, currency)
      SELECT id, name, model, id, '["text"]', 'CNY' FROM legacy_models ORDER BY rowid;
    UPDATE model_settings SET default_id = COALESCE(default_id, (SELECT id FROM models ORDER BY rowid LIMIT 1));
    UPDATE model_settings SET default_chosen = 1 WHERE EXISTS (SELECT 1 FROM models);
    UPDATE model_settings SET default_id = NULL WHERE default_id NOT IN (SELECT id FROM models);
    DROP TABLE legacy_models;
  `)
}

// The workbench only resolves credentials entered by the workspace owner.
export class ModelStore {
  private readonly vault: ProviderVault

  constructor(private readonly db: DatabaseSync, root: string) {
    this.vault = new ProviderVault(db, root)
    this.write(() => initialize(db))
  }

  private write<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* implicit SQLite rollback */ }
      throw error
    }
  }

  providers(): ProviderInfo[] {
    return this.db.prepare(`SELECT id, name, endpoint, encrypted_key IS NOT NULL AS has_key
      FROM providers ORDER BY rowid`).all().map(row => ({
      id: String(row.id), name: String(row.name), protocol: 'openai',
      endpoint: String(row.endpoint), hasKey: Boolean(row.has_key),
    }))
  }

  private provider(id: string) {
    const value = this.providers().find(p => p.id === id)
    if (!value) throw new RequestError(404, '未找到该服务商')
    return value
  }

  private insertProvider(id: string, p: ProviderInput) {
    const key = p.apiKey ? this.vault.encrypt(id, p.endpoint, p.apiKey) : null
    this.db.prepare('INSERT INTO providers(id, name, protocol, endpoint, encrypted_key) VALUES (?, ?, ?, ?, ?)')
      .run(id, p.name, p.protocol, p.endpoint, key)
    return this.provider(id)
  }

  createProvider(input: unknown): ProviderInfo {
    return this.write(() => this.insertProvider(randomUUID(), validateProvider(input)))
  }

  private editProvider(prev: ProviderInfo, p: ProviderInput) {
    if (prev.hasKey && prev.endpoint !== p.endpoint && !p.apiKey && !p.clearKey) {
      throw new RequestError(400, '更换地址时请重新输入密钥或明确清除原密钥')
    }
    if (p.apiKey || p.clearKey) {
      const key = p.apiKey ? this.vault.encrypt(prev.id, p.endpoint, p.apiKey) : null
      this.db.prepare('UPDATE providers SET name = ?, endpoint = ?, encrypted_key = ? WHERE id = ?')
        .run(p.name, p.endpoint, key, prev.id)
      if (p.clearKey) this.vault.forgetUnusedKey()
    } else {
      this.db.prepare('UPDATE providers SET name = ?, endpoint = ? WHERE id = ?').run(p.name, p.endpoint, prev.id)
    }
    return this.provider(prev.id)
  }

  updateProvider(id: string, input: unknown): ProviderInfo {
    return this.write(() => this.editProvider(this.provider(id), validateProvider(input)))
  }

  removeProvider(id: string): void {
    this.write(() => {
      this.provider(id)
      if (this.db.prepare('SELECT 1 FROM models WHERE provider_id = ?').get(id)) {
        throw new RequestError(409, '请先移除或改绑该服务商下的模型')
      }
      this.db.prepare('DELETE FROM providers WHERE id = ?').run(id)
      this.vault.forgetUnusedKey()
    })
  }

  list(): ModelInfo[] {
    return this.db.prepare(`
      SELECT m.*, p.name AS provider_name, p.endpoint, p.encrypted_key IS NOT NULL AS has_key,
        m.id = s.default_id AS is_default
      FROM models m JOIN providers p ON m.provider_id = p.id JOIN model_settings s ON s.id = 1
      ORDER BY m.rowid
    `).all().map(row => ({
      id: String(row.id), name: String(row.name), model: String(row.model),
      providerId: String(row.provider_id), providerName: String(row.provider_name),
      endpoint: String(row.endpoint), hasKey: Boolean(row.has_key), source: 'saved',
      isDefault: Boolean(row.is_default), capabilities: capabilities.parse(JSON.parse(String(row.capabilities))),
      currency: row.currency as ModelInfo['currency'],
      ...(row.input_price !== null && { inputPrice: Number(row.input_price) }),
      ...(row.output_price !== null && { outputPrice: Number(row.output_price) }),
    }))
  }

  private find(id: string) {
    const item = this.list().find(model => model.id === id)
    if (!item) throw new RequestError(404, '未找到该模型')
    return item
  }

  private parseModel(id: string, input: unknown, prev?: ModelInfo): ModelInput {
    const parsed = modelInput.safeParse(input)
    if (parsed.success) {
      this.provider(parsed.data.providerId)
      return parsed.data
    }
    const legacy = legacyInput.safeParse(input)
    if (!legacy.success) throw new RequestError(400, '请检查模型配置、服务商、能力标签和价格')
    const { model, ...fields } = legacy.data
    const provider = validateProvider({ ...fields, protocol: 'openai' })
    rejectPublicKey(provider.apiKey, [model])
    if (!prev) {
      this.insertProvider(id, provider)
      return { name: fields.name, model, providerId: id, capabilities: ['text'], currency: 'CNY' }
    }
    if (provider.endpoint !== prev.endpoint || provider.apiKey || provider.clearKey) {
      if (prev.providerId !== id || this.db.prepare('SELECT 1 FROM models WHERE provider_id = ? AND id <> ?').get(prev.providerId, id)) {
        throw new RequestError(409, '请在服务商管理中编辑服务地址和密钥')
      }
      this.editProvider(this.provider(id), { ...provider, name: prev.providerName })
    }
    return { ...prev, name: fields.name, model }
  }

  private save(input: unknown, existingId?: string) {
    return this.write(() => {
      const id = existingId ?? randomUUID()
      const prev = existingId === undefined ? undefined : this.find(existingId)
      const value = this.parseModel(id, input, prev)
      this.db.prepare(`
        INSERT INTO models(id, name, model, provider_id, capabilities, currency, input_price, output_price)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, model = excluded.model,
          provider_id = excluded.provider_id, capabilities = excluded.capabilities, currency = excluded.currency,
          input_price = excluded.input_price, output_price = excluded.output_price
      `).run(id, value.name, value.model, value.providerId, JSON.stringify(value.capabilities), value.currency,
        value.inputPrice ?? null, value.outputPrice ?? null)
      const item = this.find(id)
      if (item.isDefault && !supports(item, 'chat')) throw new RequestError(409, '请先选择其他默认文本模型')
      for (const [scene, modelId] of Object.entries(this.routes())) {
        if (modelId === id && !supports(item, scene as ModelScene)) throw new RequestError(409, '请先解除不兼容的场景路由')
      }
      if (supports(item, 'chat')) {
        this.db.prepare('UPDATE model_settings SET default_id = ?, default_chosen = 1 WHERE default_chosen = 0').run(id)
      }
      return this.find(id)
    })
  }

  create(input: unknown): ModelInfo { return this.save(input) }
  update(id: string, input: unknown): ModelInfo { return this.save(input, id) }

  remove(id: string): void {
    this.write(() => {
      this.find(id)
      if (this.db.prepare('SELECT 1 FROM model_routes WHERE model_id = ?').get(id)) {
        throw new RequestError(409, '请先解除该模型的场景路由')
      }
      this.db.prepare('DELETE FROM models WHERE id = ?').run(id)
      this.db.prepare('UPDATE model_settings SET default_id = NULL WHERE default_id = ?').run(id)
    })
  }

  setDefault(id: string): void {
    this.write(() => {
      if (!supports(this.find(id), 'chat')) throw new RequestError(400, '默认模型需要支持文本或推理')
      this.db.prepare('UPDATE model_settings SET default_id = ?, default_chosen = 1 WHERE id = 1').run(id)
    })
  }

  routes(): ModelRoutes {
    const result: ModelRoutes = { chat: null, task: null, analysis: null, actor: null, vision: null }
    for (const row of this.db.prepare('SELECT scene, model_id FROM model_routes').all()) {
      result[scenes.parse(row.scene)] = String(row.model_id)
    }
    return result
  }

  setRoute(scene: string, modelId: string | null): void {
    if (!scenes.safeParse(scene).success) throw new RequestError(400, '不支持的模型场景')
    this.write(() => {
      if (modelId === null) {
        this.db.prepare('DELETE FROM model_routes WHERE scene = ?').run(scene)
        return
      }
      if (!supports(this.find(modelId), scene as ModelScene)) throw new RequestError(400, '模型能力与该场景不兼容')
      this.db.prepare('INSERT INTO model_routes(scene, model_id) VALUES (?, ?) ON CONFLICT(scene) DO UPDATE SET model_id = excluded.model_id')
        .run(scene, modelId)
    })
  }

  // The raw credential only exists in memory for the caller of resolve().
  resolve(id?: string): ModelConfig | undefined {
    const selected = id === undefined ? this.list().find(item => item.isDefault) : this.find(id)
    if (!selected) return
    const config: ModelConfig = { endpoint: selected.endpoint, model: selected.model }
    if (selected.hasKey) {
      const row = this.db.prepare('SELECT encrypted_key FROM providers WHERE id = ?').get(selected.providerId)
      if (!(row?.encrypted_key instanceof Uint8Array)) throw new RequestError(409, '模型配置已变更，请重试')
      config.apiKey = this.vault.decrypt(selected.providerId, selected.endpoint, row.encrypted_key)
    }
    return config
  }
}
