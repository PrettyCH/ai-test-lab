import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { ModelStore } from './models.js'

const remote = { name: '测试模型', endpoint: 'https://example.test/v1/chat/completions', model: 'example-model' }
const local = { name: '本机模型', endpoint: 'http://127.0.0.1:4000/chat', model: 'local' }
const secret = 'only-a-test-api-key'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'model-catalog-'))
  const path = join(root, 'lab.sqlite')
  const db = new DatabaseSync(path)
  const store = new ModelStore(db, root)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { root, path, db, store, keyFile: join(root, 'model.key') }
}

test('多模型默认项和加密配置跨连接保留，列表、编辑和数据库不显示密钥', t => {
  const { store, keyFile, path, root } = fixture(t)
  assert.equal(store.resolve(), undefined)
  const first = store.create(local)
  assert.equal(first.isDefault, true)
  assert.equal(existsSync(keyFile), false)
  const second = store.create({ ...remote, apiKey: secret })
  assert.equal(second.hasKey, true)
  assert.equal(second.isDefault, false)
  assert.equal(statSync(keyFile).size, 32)
  if (process.platform !== 'win32') assert.equal(statSync(keyFile).mode & 0o777, 0o600)
  store.setDefault(second.id)
  const updated = store.update(second.id, { ...remote, name: '已重命名' })
  assert.equal(updated.isDefault, true)
  assert.equal(updated.hasKey, true)
  assert.equal(JSON.stringify([first, second, updated, store.list()]).includes(secret), false)
  assert.equal(readFileSync(path).includes(secret), false)
  const other = new DatabaseSync(path)
  try {
    const restored = new ModelStore(other, root)
    assert.deepEqual(restored.list(), store.list())
    assert.equal(restored.resolve()?.apiKey, secret)
    assert.deepEqual(restored.resolve(first.id), { endpoint: local.endpoint, model: local.model })
    restored.remove(second.id)
    assert.equal(restored.resolve(), undefined)
    assert.equal(restored.resolve(first.id)?.model, local.model)
    assert.throws(() => restored.resolve(second.id), /未找到/)
    assert.throws(() => restored.setDefault('unknown'), /未找到/)
    restored.remove(first.id)
    assert.deepEqual(restored.list(), [])
  } finally {
    other.close()
  }
})

test('更换服务地址必须替换或清除原密钥，无法把密文移到另一条配置或地址', t => {
  const { store, db } = fixture(t)
  const first = store.create({ ...remote, apiKey: secret })
  const second = store.create({ ...remote, apiKey: 'different-key' })
  assert.throws(() => store.update(first.id, local), /更换地址/)
  assert.throws(() => store.update(first.id, { ...local, apiKey: secret, clearKey: true }), /同时/)
  assert.equal(store.resolve(first.id)?.endpoint, remote.endpoint)
  db.prepare('UPDATE providers SET encrypted_key = (SELECT encrypted_key FROM providers WHERE id = ?) WHERE id = ?')
    .run(first.id, second.id)
  assert.throws(() => store.resolve(second.id), /无法解密/)
  db.prepare('UPDATE providers SET endpoint = ? WHERE id = ?').run(local.endpoint, first.id)
  assert.throws(() => store.resolve(first.id), /无法解密/)
  store.update(first.id, { ...remote, apiKey: 'replacement-key' })
  assert.equal(store.resolve(first.id)?.apiKey, 'replacement-key')
  const cleared = store.update(first.id, { ...local, clearKey: true })
  assert.equal(cleared.hasKey, false)
  assert.equal(store.resolve(first.id)?.apiKey, undefined)
})

test('缺失或替换密钥文件会阻断解密与新增加密配置，保留目录及原记录', t => {
  const { store, keyFile } = fixture(t)
  const saved = store.create({ ...remote, apiKey: secret })
  const original = readFileSync(keyFile)
  rmSync(keyFile)
  assert.throws(() => store.resolve(), /model.key/)
  assert.throws(() => store.create({ ...local, apiKey: 'new-key' }), /model.key/)
  assert.equal(existsSync(keyFile), false)
  assert.equal(store.list().length, 1)
  writeFileSync(keyFile, Buffer.alloc(32), { mode: 0o600 })
  assert.throws(() => store.resolve(), /model.key/)
  assert.throws(() => store.create({ ...local, apiKey: 'new-key' }), /model.key/)
  writeFileSync(keyFile, original)
  assert.equal(store.resolve()?.apiKey, secret)
  rmSync(keyFile)
  store.update(saved.id, { ...remote, clearKey: true })
  store.update(saved.id, { ...remote, apiKey: 're-entered' })
  assert.equal(store.resolve()?.apiKey, 're-entered')
  assert.notDeepEqual(readFileSync(keyFile), original)
})

test('拒绝不安全的端点、无效密钥和多余参数，错误不泄漏敏感内容', t => {
  const { store } = fixture(t)
  const invalid = [
    'http://test.example', 'ftp://localhost/path', 'https://user:pass@example.test',
    'https://test.example/path?key=' + secret, 'https://test.example/path#' + secret,
    'not-a-url', 'https://test.example/' + secret,
  ].map(endpoint => ({ ...remote, endpoint, apiKey: secret }))
  for (const input of [...invalid, { ...local, extra: 1 }, { ...local, apiKey: 'split\r\nheader' }]) {
    assert.throws(() => store.create(input), (error: Error) => !error.message.includes(secret))
  }
  assert.deepEqual(store.list(), [])
  assert.equal(store.create({ ...local, endpoint: 'http://[::1]:8000/path' }).hasKey, false)
})

test('工作台不读取或回退服务进程的模型、地址和密钥', t => {
  const values = { AI_TEST_ENDPOINT: remote.endpoint, AI_TEST_MODEL: remote.model, AI_TEST_API_KEY: secret }
  for (const [key, value] of Object.entries(values)) {
    const prev = process.env[key]
    t.after(() => {
      if (prev === undefined) delete process.env[key]
      else process.env[key] = prev
    })
    process.env[key] = value
  }
  const { store, keyFile, path } = fixture(t)
  assert.deepEqual(store.list(), [])
  assert.deepEqual(store.providers(), [])
  assert.equal(store.resolve(), undefined)
  assert.throws(() => store.resolve('env'), /未找到/)
  const first = store.create(local)
  assert.equal(store.resolve()?.model, local.model)
  assert.equal(store.resolve(first.id)?.apiKey, undefined)
  assert.equal(existsSync(keyFile), false)
  assert.equal(readFileSync(path).includes(secret), false)
  assert.throws(() => store.setDefault('env'), /未找到/)
  assert.throws(() => store.setRoute('chat', 'env'), /未找到/)
})

const provider = { name: '本机服务', protocol: 'openai', endpoint: local.endpoint, apiKey: secret }
const definition = { name: '模型', model: 'test', capabilities: ['text'], currency: 'CNY' }

test('服务商复用密钥并可统一更新，模型改绑后不会携带原密钥', t => {
  const { store } = fixture(t)
  const service = store.createProvider(provider)
  const entry = { ...definition, providerId: service.id }
  const first = store.create(entry)
  const second = store.create({ ...entry, name: '模型 B', model: 'reasoner', capabilities: ['reasoning'] })
  assert.equal(first.providerId, service.id)
  assert.equal(second.providerName, provider.name)
  assert.equal(store.resolve(first.id)?.apiKey, secret)
  assert.equal(store.resolve(second.id)?.apiKey, secret)
  assert.equal(JSON.stringify([service, store.list(), store.providers()]).includes(secret), false)
  assert.throws(() => store.removeProvider(service.id), /改绑/)
  assert.throws(() => store.update(first.id, { ...local, clearKey: true }), /服务商管理/)
  assert.throws(() => store.updateProvider(service.id, { ...provider, endpoint: remote.endpoint, apiKey: undefined }), /更换地址/)
  assert.throws(() => store.updateProvider(service.id, { ...provider, clearKey: true }), /同时/)
  store.updateProvider(service.id, { ...provider, name: '服务商改名', apiKey: undefined })
  assert.equal(store.resolve(second.id)?.apiKey, secret)
  const replacement = 'new-credential'
  store.updateProvider(service.id, { ...provider, endpoint: remote.endpoint, apiKey: replacement })
  assert.equal(store.resolve(first.id)?.apiKey, replacement)
  assert.equal(store.resolve(second.id)?.endpoint, remote.endpoint)
  const other = store.createProvider({ ...provider, apiKey: undefined })
  store.update(second.id, { ...entry, providerId: other.id })
  assert.deepEqual(store.resolve(second.id), { endpoint: local.endpoint, model: definition.model })
  store.remove(first.id)
  assert.equal(store.providers().length, 2)
  store.removeProvider(service.id)
  assert.equal(store.providers().length, 1)
})

test('首个文本或推理模型设为默认，场景与模型能力一致，删除不自动转移费用', t => {
  const { store, db, root } = fixture(t)
  const { id } = store.createProvider(provider)
  const vision = { ...definition, providerId: id, capabilities: ['vision'] }
  const reasoning = { ...vision, capabilities: ['reasoning'] }
  const multimodal = { ...vision, capabilities: ['text', 'vision'], inputPrice: 0, outputPrice: 2.5, currency: 'USD' }
  const v = store.create(vision)
  assert.equal(store.resolve(), undefined)
  assert.throws(() => store.setDefault(v.id), /文本/)
  const r = store.create(reasoning)
  assert.equal(r.isDefault, true)
  assert.throws(() => store.update(r.id, vision), /默认/)
  assert.deepEqual(store.list().find(item => item.id === r.id)?.capabilities, ['reasoning'])
  const m = store.create(multimodal)
  assert.equal(m.inputPrice, 0)
  assert.equal(m.outputPrice, 2.5)
  assert.equal(m.currency, 'USD')
  assert.throws(() => store.setRoute('chat', v.id), /不兼容/)
  assert.throws(() => store.setRoute('vision', r.id), /不兼容/)
  assert.throws(() => store.setRoute('unknown', r.id), /不支持/)
  store.setRoute('actor', r.id)
  store.setRoute('task', m.id)
  store.setRoute('vision', m.id)
  const other = new ModelStore(db, root)
  assert.deepEqual(other.routes(), { actor: r.id, chat: null, analysis: null, task: m.id, vision: m.id })
  assert.throws(() => other.update(m.id, reasoning), /场景路由/)
  assert.throws(() => other.remove(r.id), /场景路由/)
  other.setRoute('actor', null)
  other.remove(r.id)
  assert.equal(other.resolve(), undefined)
  assert.equal(other.create(reasoning).isDefault, false)
  other.setDefault(m.id)
  assert.equal(other.resolve()?.model, definition.model)
})

test('非法能力、价格、协议与混入密钥的模型写入被拒绝', t => {
  const { store } = fixture(t)
  assert.throws(() => store.createProvider({ ...provider, protocol: 'other' }))
  assert.throws(() => store.createProvider({ ...provider, name: secret }))
  const { id } = store.createProvider(provider)
  for (const change of [
    { capabilities: [] }, { capabilities: ['text', 'text'] }, { capabilities: ['invalid'] },
    { inputPrice: -1 }, { outputPrice: Infinity }, { currency: 'AUD' }, { apiKey: secret },
    { endpoint: remote.endpoint }, { providerId: randomUUID() }, { providerId: 'env' },
  ]) {
    assert.throws(() => store.create({ ...definition, providerId: id, ...change }))
  }
  assert.deepEqual(store.list(), [])
})

test('旧目录就地迁移，同一端点的多个密钥保留原加密绑定、默认项和模型编号，重复启动幂等', t => {
  const root = mkdtempSync(join(tmpdir(), 'old-catalog-'))
  const db = new DatabaseSync(join(root, 'lab.sqlite'))
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
  db.exec(`
    CREATE TABLE models (id TEXT PRIMARY KEY, name TEXT NOT NULL, endpoint TEXT NOT NULL, model TEXT NOT NULL, encrypted_key BLOB) STRICT;
    CREATE TABLE model_settings (id INTEGER PRIMARY KEY CHECK (id = 1), default_id TEXT, key_hash TEXT) STRICT;
  `)
  const first = randomUUID()
  const second = randomUUID()
  const key = randomBytes(32)
  const insert = db.prepare('INSERT INTO models VALUES (?, ?, ?, ?, ?)')
  for (const [id, credential] of [[first, secret], [second, 'other-key']]) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(JSON.stringify([id, remote.endpoint])))
    const payload = Buffer.concat([cipher.update(credential, 'utf8'), cipher.final()])
    insert.run(id, remote.name, remote.endpoint, remote.model, Buffer.concat([nonce, cipher.getAuthTag(), payload]))
  }
  db.prepare('INSERT INTO model_settings VALUES (1, ?, ?)').run(second, createHash('sha256').update(key).digest('hex'))
  const store = new ModelStore(db, root)
  assert.deepEqual(store.list().map(item => item.id), [first, second])
  assert.equal(store.providers().length, 2)
  assert.throws(() => store.resolve(first), /model.key/)
  writeFileSync(join(root, 'model.key'), key, { mode: 0o600 })
  const restored = new ModelStore(db, root)
  assert.deepEqual(restored.list(), store.list())
  assert.equal(restored.resolve(first)?.apiKey, secret)
  assert.equal(restored.resolve(second)?.apiKey, 'other-key')
  assert.equal(restored.resolve()?.apiKey, 'other-key')
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('迁移原有环境默认项时停止使用该项，不把其他已保存模型当作替代服务', t => {
  const root = mkdtempSync(join(tmpdir(), 'old-model-default-'))
  const db = new DatabaseSync(':memory:')
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
  db.exec(`
    CREATE TABLE models (id TEXT PRIMARY KEY, name TEXT NOT NULL, endpoint TEXT NOT NULL, model TEXT NOT NULL, encrypted_key BLOB) STRICT;
    CREATE TABLE model_settings (id INTEGER PRIMARY KEY CHECK(id = 1), default_id TEXT, key_hash TEXT) STRICT;
    INSERT INTO model_settings(id, default_id) VALUES (1, 'env');
  `)
  const saved = randomUUID()
  db.prepare('INSERT INTO models(id, name, endpoint, model) VALUES (?, ?, ?, ?)')
    .run(saved, remote.name, remote.endpoint, remote.model)
  const store = new ModelStore(db, root)
  assert.equal(store.resolve(), undefined)
  assert.throws(() => store.resolve('env'), /未找到/)
  assert.equal(store.resolve(saved)?.model, remote.model)
  assert.equal(store.create(local).isDefault, false)
  store.setDefault(saved)
  assert.equal(store.resolve()?.model, remote.model)
})
