import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ModelInfo, ProviderInfo, UsageGroup } from '../../contracts/models.js'
import { ModelFields, modelInput, ProviderFields, providerInput } from './model-forms.js'
import { UsageSummary, usageTotal } from './model-usage.js'
import { Models, SceneRoute } from './models.js'

const provider: ProviderInfo = {
  id: 'provider', name: '自有服务', endpoint: 'https://models.example/v1/chat/completions', protocol: 'openai', hasKey: true,
}
const item: ModelInfo = {
  id: 'first', source: 'saved', name: '日常测试', model: 'test-model-1', currency: 'CNY', capabilities: ['text'],
  providerId: provider.id, providerName: provider.name, endpoint: provider.endpoint, hasKey: true, isDefault: true,
}

function form(updates: Record<string, string> = {}) {
  const data = new FormData()
  for (const [key, value] of Object.entries({ name: provider.name, model: item.model, providerId: provider.id,
    endpoint: provider.endpoint, capabilities: 'text', currency: 'CNY', ...updates })) data.set(key, value)
  return data
}

test('模型页提供四类管理入口，说明由使用者提供服务', () => {
  const page = renderToStaticMarkup(createElement(Models, { models: [], async refresh() {} }))
  for (const label of ['服务商','模型列表','场景路由','调用统计','外部调用费用']) assert.ok(page.includes(label))
  assert.doesNotMatch(page, /环境变量|连接成功/)
})

test('仅在服务商页填写密钥，新增、编辑和模型配置均不回显密钥', () => {
  const persisted = { ...provider, apiKey: 'unexpected-secret' }
  const editing = renderToStaticMarkup(createElement(ProviderFields, { item: persisted, linked: 2 }))
  assert.match(editing, /type="password"/)
  assert.match(editing, /留空保留原密钥/)
  assert.match(editing, /name="clearKey"/)
  assert.match(editing, /2 个模型/)
  const creating = renderToStaticMarkup(createElement(ProviderFields, { linked: 0 }))
  assert.doesNotMatch(creating, /name="clearKey"|留空保留原密钥/)
  const model = renderToStaticMarkup(createElement(ModelFields, { item, providers: [persisted] }))
  assert.doesNotMatch(model, /name="apiKey"|name="endpoint"/)
  assert.doesNotMatch(editing + model, /unexpected-secret/)
  assert.match(model, /每百万 Token/)
})

test('留空保留密钥，更换地址需要明确清除或输入新密钥', () => {
  const { name, endpoint, protocol } = provider
  const next = 'http://127.0.0.1:9901/v1/chat/completions'
  assert.deepEqual(providerInput(form({ apiKey: '', isDefault: 'true' }), provider), { name, protocol, endpoint })
  assert.throws(() => providerInput(form({ endpoint: next, apiKey: '   ' }), provider), /重新输入/)
  assert.deepEqual(providerInput(form({ endpoint: next, clearKey: 'on' }), provider), { name, protocol, endpoint: next, clearKey: true })
  assert.deepEqual(providerInput(form({ endpoint: next, apiKey: 'new-test-key' }), provider), {
    name, protocol, endpoint: next, apiKey: 'new-test-key',
  })
  assert.deepEqual(providerInput(form({ endpoint: next })), { name, protocol, endpoint: next })
})

test('拒绝站外明文 HTTP、URL 中的凭据、查询、片段和无效密钥', () => {
  for (const endpoint of ['http://models.example/chat', 'https://usr:pwd@models.example/', 'https://models.example/?token=xxx',
    'https://models.example/chat#fragment', 'file:///tmp/data', 'xxx']) {
    assert.throws(() => providerInput(form({ endpoint })), /地址/)
  }
  assert.throws(() => providerInput(form({ apiKey: 'white space' })), /API Key/)
})

test('模型配置按能力多选，价格未知和零价分离，提交不带密钥', () => {
  const payload = form({ name: item.name, inputPrice: '0', outputPrice: ' ', apiKey: 'not-shared', source: 'env' })
  payload.append('capabilities', 'vision')
  const { providerId, model, name, currency } = item
  assert.deepEqual(modelInput(payload), { providerId, model, name, currency, inputPrice: 0, capabilities: ['text','vision'] })
  for (const price of ['-1', 'NaN', 'Infinity', '1000000001']) {
    assert.throws(() => modelInput(form({ outputPrice: price })), /单价/)
  }
  assert.throws(() => modelInput(form({ capabilities: '' })), /能力/)
})

test('视觉路由仅列视觉模型，文本路由接受推理模型', () => {
  const models: ModelInfo[] = [item, { ...item, id: 'second', name: '图像专用', isDefault: false, capabilities: ['vision'] },
    { ...item, id: 'third', name: '推理专用', isDefault: false, capabilities: ['reasoning'] }]
  const render = (scene: 'actor' | 'vision') => renderToStaticMarkup(createElement(SceneRoute, {
    scene, models, selected: null, busy: false, save() { assert.fail() },
  }))
  assert.match(render('actor'), /跟随默认 · 日常测试/)
  assert.match(render('actor'), /推理专用/)
  assert.doesNotMatch(render('actor'), /图像专用/)
  assert.match(render('vision'), /图像专用/)
  assert.doesNotMatch(render('vision'), /日常测试|推理专用/)
})

test('费用按币种分别汇总，未上报用量不按零价展示，平均耗时按真实调用数计算', () => {
  const sample: UsageGroup = { modelId: item.id, model: item.model, name: item.name, providerName: provider.name,
    scene: 'actor', calls: 2, successes: 1, durationMs: 1500, unknownTokens: 1, inputTokens: 30, outputTokens: 10,
    costs: { CNY: 0.1 }, unknownCost: 1 }
  const groups: UsageGroup[] = [
    sample,
    { ...sample, scene: 'test', calls: 1, durationMs: 300, costs: { USD: 0 }, unknownTokens: 0, unknownCost: 0 },
    { ...sample, scene: 'task', calls: 1, durationMs: 200, costs: {}, unknownTokens: 1, inputTokens: 0, outputTokens: 0 },
  ]
  const total = usageTotal(groups)
  assert.deepEqual(total.costs, { CNY: 0.1, USD: 0 })
  assert.equal(total.unknownCost, 2)
  assert.equal(total.unknownTokens, 2)
  assert.equal(total.calls, 4)
  const html = renderToStaticMarkup(createElement(UsageSummary, { report: { groups, recent: [] } }))
  assert.match(html, /500 ms/)
  assert.match(html, /0.1 CNY · 0 USD/)
  assert.match(html, /未知/)
  const missing = renderToStaticMarkup(createElement(UsageSummary, { report: { groups: [groups[2]], recent: [] } }))
  assert.match(missing, /已记录 Token<\/small><strong>未知/)
  assert.match(missing, /已估算费用<\/small><strong>未知/)
})
