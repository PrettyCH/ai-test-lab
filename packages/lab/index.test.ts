import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { RunEvent } from '../../contracts/index.js'
import { runSpecSchema } from '../../contracts/lab.js'
import { runExperiment } from './index.js'

function isolateModel(t: TestContext) {
  for (const key of ['AI_TEST_ENDPOINT', 'AI_TEST_MODEL', 'AI_TEST_API_KEY']) {
    const saved = process.env[key]
    delete process.env[key]
    t.after(() => {
      if (saved === undefined) delete process.env[key]
      else process.env[key] = saved
    })
  }
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('禁止外部请求') })
  t.after(() => assert.equal(fetch.mock.callCount(), 0))
}

test('无模型配置也能用规则运行两个内置样例，事件标识目标并保留各自的反馈预期', async t => {
  isolateModel(t)
  for (const [target, observed, auth] of [
    ['web-demo', '查看 T100 详情', '收藏'],
    ['android-demo', '查看行程', '收藏路线'],
  ]) {
    const spec = runSpecSchema.parse({ name: '探索', target })
    const events: RunEvent[] = []
    const runId = 'run-' + target
    const result = await runExperiment(spec, {
      runId, signal: new AbortController().signal, onEvent: event => events.push(event),
    })
    assert.equal(result.runId, runId)
    assert.equal(result.executionStatus, 'completed', result.reason)
    assert.equal(result.assertionStatus, 'not_applicable')
    assert.equal(result.modelCalls, 0)
    assert.equal(result.features.find(f => f.name === observed)?.status, 'observed')
    assert.equal(result.features.find(f => f.name === auth)?.status, 'auth_required')
    assert.equal(events[0].type, 'start')
    assert.equal(events[0].data.target, target)
    assert.equal(events[0].data.actor, 'rules')
    assert.equal(events[0].data.fixture, true)
    assert.ok(!('model' in events[0].data))
    assert.ok(events.every(e => e.runId === runId))
    assert.equal(events.at(-1)?.type, 'finish')
    assert.equal(events.at(-1)?.data.executionStatus, result.executionStatus)
  }
})

test('已配置模型时规则任务也不请求模型或在产物中写入模型配置', async t => {
  isolateModel(t)
  process.env.AI_TEST_ENDPOINT = 'https://example.invalid/fixture-endpoint'
  process.env.AI_TEST_MODEL = 'fixture-model'
  process.env.AI_TEST_API_KEY = 'fixture-secret'
  const events: RunEvent[] = []
  const spec = runSpecSchema.parse({ name: '规则', target: 'web-demo', maxSteps: 1 })
  const result = await runExperiment(spec, {
    runId: 'rules', signal: new AbortController().signal, onEvent: e => events.push(e),
  })
  assert.equal(result.steps, 1)
  assert.equal(result.executionStatus, 'limited')
  assert.equal(result.modelCalls, 0)
  assert.doesNotMatch(JSON.stringify({ result, events }), /fixture-(endpoint|model|secret)/)
})

test('工作台传递商店比价场景，执行结束时仍能保留价格断言失败', async () => {
  const spec = runSpecSchema.parse({ name: '价差', target: 'web-demo', mode: 'check', scenario: 'mismatch' })
  const events: RunEvent[] = []
  const result = await runExperiment(spec, {
    runId: 'price', signal: new AbortController().signal, onEvent: e => events.push(e),
  })
  assert.equal(result.executionStatus, 'completed')
  assert.equal(result.assertionStatus, 'failed')
  assert.equal(events.find(e => e.type === 'assertion')?.data.verdict, 'failed')
  assert.equal(result.price?.actual, 32900)
})

test('首次观察时取消任务，不派发点击，终止事件记录取消', async () => {
  const controller = new AbortController()
  const events: RunEvent[] = []
  const result = await runExperiment(runSpecSchema.parse({ name: '取消', target: 'web-demo' }), {
    runId: 'cancel', signal: controller.signal,
    onEvent(event) {
      events.push(event)
      if (event.type === 'observation') controller.abort()
    },
  })
  assert.equal(result.executionStatus, 'cancelled')
  assert.equal(result.steps, 0)
  assert.deepEqual(events.map(e => e.type), ['start', 'observation', 'finish'])
  assert.equal(events.at(-1)?.data.executionStatus, 'cancelled')
})

test('工作台不能使用 CLI 环境密钥或旧环境引用启动模型任务', async t => {
  isolateModel(t)
  process.env.AI_TEST_ENDPOINT = 'http://127.0.0.1:4277/v1/chat/completions'
  process.env.AI_TEST_MODEL = 'operator'
  process.env.AI_TEST_API_KEY = 'operator-key'
  const spec = runSpecSchema.parse({ name: '旧版配置', target: 'web-demo', actor: 'model' })
  const runtime = { runId: 'isolation', signal: new AbortController().signal, onEvent: () => assert.fail() }
  await assert.rejects(runExperiment(spec, runtime), /模型尚未配置/)
  await assert.rejects(runExperiment({ ...spec, modelId: 'env' }, {
    ...runtime, modelConfig: { endpoint: process.env.AI_TEST_ENDPOINT, model: 'other' },
  }), /模型尚未配置/)
})

test('明确请求模型时缺少配置应拒绝启动，不能静默降级为规则', async t => {
  isolateModel(t)
  const spec = runSpecSchema.parse({ name: '缺少配置', target: 'web-demo', actor: 'model' })
  const events: RunEvent[] = []
  await assert.rejects(runExperiment(spec, {
    runId: 'no-model', signal: new AbortController().signal, onEvent: e => events.push(e),
  }), /模型尚未配置/)
  assert.deepEqual(events, [])
})
