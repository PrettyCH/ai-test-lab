import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Configure } from './config.js'
import { Chat, Evidence, Proposal } from './chat.js'
import { draft } from './shared.js'
import type { ModelInfo } from '../../contracts/models.js'

const models: ModelInfo[] = [
  { id: 'daily', source: 'saved', providerId: 'lab', providerName: '我的服务', currency: 'CNY',
    capabilities: ['text'], isDefault: true, name: '日常测试', model: 'alpha', endpoint: 'https://example.test/chat', hasKey: true },
]

test('Chat 无模型指向管理页，进入分析页显示选中的记录及原始判定', () => {
  const entry = renderToStaticMarkup(createElement(Chat, { runs: [], models: [], configure() {} }))
  assert.match(entry, /href="#models"/)
  assert.match(entry, /href="#web\/templates"/)
  assert.doesNotMatch(entry, /限制为 15 步/)
  const manual = renderToStaticMarkup(createElement(Chat, { runs: [], models: [], initialMode: 'persona', configure() {} }))
  assert.match(manual, /手动填写人物/)
  assert.match(entry, /创建人物/)
  const runs = [{ id: 'example', spec: draft('web-demo'), status: 'completed' as const, steps: 4,
    durationMs: 1500, observed: 0, discovered: 0, assertion: 'failed' as const, createdAt: new Date().toISOString() }]
  const page = renderToStaticMarkup(createElement(Chat, { runs, models, initialRun: 'example', configure() {} }))
  assert.match(page, /断言失败/)
  assert.match(page, /href="#run\/example"/)
  assert.match(page, /日常测试/)
  assert.doesNotMatch(page, /example\.test/)
})

test('对话按场景过滤并选用模型，图片分析需要单独配置视觉能力', () => {
  const props = { runs: [], models, configure() {} }
  const empty = renderToStaticMarkup(createElement(Chat, { ...props, initialMode: 'vision' }))
  assert.doesNotMatch(empty, /日常测试|type="file"/)
  assert.match(empty, /添加自己的视觉模型/)
  const catalog: ModelInfo[] = [...models,
    { ...models[0], id: 'v', model: 'beta', name: '图片测试', isDefault: false, capabilities: ['vision'] },
    { ...models[0], id: 'r', model: 'reason', name: '规划测试', isDefault: false, capabilities: ['reasoning'] },
  ]
  const picture = renderToStaticMarkup(createElement(Chat, { ...props, models: catalog, initialMode: 'vision' }))
  assert.match(picture, /请选择模型/)
  assert.match(picture, /图片测试/)
  assert.doesNotMatch(picture, /日常测试|规划测试/)
  assert.match(picture, /accept="image\/png,image\/jpeg"/)
  const task = renderToStaticMarkup(createElement(Chat, { ...props, models: catalog, routes: { task: 'r' } }))
  assert.match(task, /value="r" selected=""/)
  assert.doesNotMatch(task, /图片测试/)
  assert.match(task, /服务商可能收费/)
})

test('人物和任务输出均需人工确认，模型返回的标记按文字显示', () => {
  const props = { configure() { assert.fail() }, save() { assert.fail() } }
  const persona = { name: '购物新手', profile: '<script>bad()</script>' }
  const user = renderToStaticMarkup(createElement(Proposal, { ...props, reply: { content: '完成', persona } }))
  assert.doesNotMatch(user, /<script>/)
  assert.match(user, /编辑并保存人物/)
  const task = renderToStaticMarkup(createElement(Proposal, {
    ...props, reply: { content: '待确认', draft: draft('android') },
  }))
  assert.match(task, /检查并编辑任务/)
  assert.doesNotMatch(task, /开始运行/)
})

test('配置页明确指定模型，运行证据独立展示价格差异', () => {
  const form = renderToStaticMarkup(createElement(Configure, {
    models, initial: { ...draft('web-demo'), actor: 'model', modelId: 'daily' },
    status: { modelReady: true, devices: [] }, async start() {}, close() {}, refresh() {}, busy: false, error: '',
  }))
  assert.match(form, /决策模型/)
  assert.match(form, /日常测试/)
  assert.match(form, /跟随探索决策路由/)
  const evidence = renderToStaticMarkup(createElement(Evidence, { result: {
    runId: 'local', mode: 'check', executionStatus: 'completed', assertionStatus: 'failed',
    artifactStatus: 'complete', goalStatus: 'achieved', steps: 4, durationMs: 100, modelCalls: 0, features: [],
    reason: '价格不一致', price: { verdict: 'failed', reason: '价格不一致', sku: 'T100-BLACK',
      expected: 29900, actual: 32900, evidenceIds: ['a','b'] },
  } }))
  assert.match(evidence, /299.00/)
  assert.match(evidence, /329.00/)
})
