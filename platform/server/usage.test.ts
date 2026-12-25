import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import type { ModelInfo } from '../../contracts/models.js'
import { UsageStore } from './usage.js'

const first: ModelInfo = {
  id: 'm1', providerId: 'p1', providerName: '测试服务', name: '测试模型', model: 'alpha',
  capabilities: ['text'], endpoint: 'https://provider.invalid/private', isDefault: false,
  source: 'saved', hasKey: true, currency: 'CNY', inputPrice: 2, outputPrice: 5,
}

function setup(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, usage: new UsageStore(db) }
}

test('按模型和场景独立汇总，保留每次调用的价格和名称，人民币与美元分开累计', t => {
  const { db, usage } = setup(t)
  assert.deepEqual(usage.report(), { groups: [], recent: [] })
  const stat = { durationMs: 25, success: true, inputTokens: 100, outputTokens: 10 }
  usage.record(first, 'task', stat)
  usage.record(first, 'actor', stat)
  usage.record({ ...first, id: 'm2' }, 'task', stat)
  usage.record({ ...first, inputPrice: 5, name: '改名' }, 'task', { ...stat, durationMs: 50 })
  usage.record({ ...first, currency: 'USD', name: '改名' }, 'task', { ...stat, success: false })

  const { groups, recent } = new UsageStore(db).report()
  assert.equal(groups.length, 3)
  assert.deepEqual(groups[0], {
    modelId: first.id, model: first.model, providerName: first.providerName, name: '改名', scene: 'task',
    calls: 3, successes: 2, durationMs: 100, inputTokens: 300, outputTokens: 30,
    unknownTokens: 0, unknownCost: 0, costs: { CNY: 0.0008, USD: 0.00025 },
  })
  assert.equal(recent[0].success, false)
  assert.equal(recent[0].currency, 'USD')
  assert.equal(recent[1].cost, 0.00055)
  assert.equal(recent[4].cost, 0.00025)
  assert.equal(recent[4].name, first.name)
  assert.match(recent[4].createdAt, /^\d{4}-\d\d-\d\dT/)
})

test('缺失用量或报价保持未知，明确零价与零用量允许计算为零', t => {
  const { usage } = setup(t)
  const stat = { durationMs: 15, success: true, inputTokens: 10, outputTokens: 12 }
  usage.record(first, 'analysis', { durationMs: 10, success: false })
  usage.record(first, 'analysis', { ...stat, outputTokens: undefined })
  usage.record({ ...first, inputPrice: undefined }, 'analysis', stat)
  usage.record({ ...first, outputPrice: undefined }, 'analysis', stat)
  usage.record({ ...first, inputPrice: 0, outputPrice: 0 }, 'chat', stat)
  usage.record(first, 'chat', { ...stat, inputTokens: 0, outputTokens: 0 })
  const { groups, recent } = usage.report()
  assert.deepEqual(recent.map(item => item.cost), [0, 0, null, null, null, null])
  assert.equal(recent[4].inputTokens, 10)
  assert.equal(recent[4].outputTokens, null)
  assert.equal(recent[5].inputTokens, null)
  assert.deepEqual(groups[0].costs, { CNY: 0 })
  assert.equal(groups[0].unknownTokens, 0)
  assert.deepEqual(groups[1].costs, {})
  assert.equal(groups[1].unknownTokens, 2)
  assert.equal(groups[1].unknownCost, 4)
})

test('最近明细仅保留最新 50 条，全部调用参与汇总，额外私密字段不入库', t => {
  const { db, usage } = setup(t)
  const model = { ...first, apiKey: 'secret-key', endpoint: 'https://test.invalid/secret-url' }
  const details = { prompt: 'secret-prompt', response: 'secret-response', error: 'secret-error' }
  for (let i = 1; i <= 60; i++) {
    usage.record(model, 'test', { ...details, durationMs: i, success: false })
  }
  const { groups, recent } = usage.report()
  assert.equal(recent.length, 50)
  assert.equal(recent[0].durationMs, 60)
  assert.equal(recent[49].durationMs, 11)
  assert.equal(groups[0].calls, 60)
  assert.equal(groups[0].successes, 0)
  assert.equal(groups[0].unknownCost, 60)
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM model_usage').all()), /secret-/)
})
