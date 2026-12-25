import assert from 'node:assert/strict'
import test from 'node:test'
import type { Feature } from '../../contracts/index.js'
import { runSpecSchema, type RunDetail } from '../../contracts/lab.js'
import { buildMessages, parseReply } from './index.js'

function record(): RunDetail {
  const spec = runSpecSchema.parse({ name: '分析测试', target: 'web', url: 'https://private.example/' })
  const base = { runId: 'test', atMs: 10 }
  const feature: Feature = {
    id: 'c1', page: '隐私页', name: '展开筛选', role: 'button',
    status: 'no_feedback', reason: '未观察到预期反馈', effect: { kind: 'expanded' },
    evidenceIds: ['snapshot-a', 'snapshot-b'],
  }
  return {
    run: { id: 'test', spec, createdAt: '2026-01-01T00:00:00Z', status: 'completed',
      steps: 1, durationMs: 10, observed: 0, discovered: 1 },
    events: [
      { ...base, seq: 1, type: 'observation', data: { id: 'snapshot-a', title: '隐私页', url: spec.url, raw: 'private-dom' } },
      { ...base, seq: 2, type: 'action', data: { step: 1, value: 'private-input' } },
      { ...base, seq: 3, type: 'observation', data: { id: 'snapshot-b' } },
    ],
    result: { runId: 'test', mode: 'explore', executionStatus: 'completed', goalStatus: 'partial', reason: '已处理入口',
      assertionStatus: 'not_applicable', artifactStatus: 'complete', modelCalls: 0, steps: 1, durationMs: 10, features: [feature] },
  }
}

test('任务模式允许先追问，草稿复用运行契约并移除模型给出的操作权限', () => {
  assert.deepEqual(parseReply('task', '{"content":"你想探索哪个站点？"}'), { content: '你想探索哪个站点？' })
  const proposal = { name: '地图', target: 'android', mode: 'check', actor: 'model', allow: ['支付'],
    deviceId: 'private-device', packageName: 'com.example.maps', planner: 'dynamic', modelId: 'm' }
  const draft = parseReply('task', JSON.stringify({ content: '草稿待确认', draft: proposal })).draft!
  assert.equal(draft.deviceId, undefined)
  assert.equal(draft.planner, 'local')
  assert.equal(draft.actor, 'rules')
  assert.equal(draft.mode, 'explore')
  assert.equal('modelId' in draft, false)
  assert.deepEqual(draft.allow, [])
  assert.equal(runSpecSchema.safeParse(draft).success, false)
  assert.equal(runSpecSchema.safeParse({ ...draft, deviceId: 'test-device' }).success, true)
  const web = parseReply('task', '{"content":"请补充地址","draft":{"target":"web","name":"搜索"}}').draft!
  assert.equal(web.url, undefined)
  assert.equal(runSpecSchema.safeParse({ ...web, url: 'https://test.example' }).success, true)
  const demo = parseReply('task', '{"content":"浏览商店","draft":{"target":"web-demo","name":"商店"}}').draft!
  assert.equal(runSpecSchema.safeParse(demo).success, true)
  assert.equal(demo.settleMs, 250)
})

test('人物画像可以使用 JSON 围栏，历史和人物按上下文预算传入，运行数据只用于分析', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const raw = '{"content":"可用于查询路线","persona":{"name":"小林","profile":"初次徒步，希望查看里程"}}'
  const reply = parseReply('persona', fence + 'json\n' + raw + '\n' + fence)
  assert.equal(reply.persona?.name, '小林')
  const messages = buildMessages({ mode: 'task', text: '创建 Web 任务', persona: reply.persona,
    history: Array.from({ length: 10 }, (_, index) => ({ role: 'user', content: index + '问'.repeat(2000) })),
    run: record(),
  })
  assert.equal(messages.length, 8)
  assert.equal(messages[1].content[0], '4')
  assert.equal(messages[1].content.length, 1600)
  const current = JSON.parse(messages.at(-1)!.content)
  assert.deepEqual(current.persona, reply.persona)
  assert.equal(current.evidence, undefined)
})

test('无效、越界或跨模式模型结果不返回草稿或暴露原始响应', () => {
  for (const value of [
    'private-secret', '{"content":"   "}', '{"content":"草稿","draft":{"target":"ios","name":"手机"}}',
    '{"content":"越界","draft":{"target":"web-demo","name":"商店","maxSteps":301}}',
    '{"content":"地址","draft":{"target":"web","name":"商店","url":"https://site.example/?token=private-secret"}}',
    JSON.stringify({ content: '字'.repeat(4001) }),
  ]) assert.throws(() => parseReply('task', value), { message: '模型回复格式错误，请重试' })
  assert.throws(() => parseReply('analysis', '{"content":"越界","draft":{}}'), /格式错误/)
  assert.throws(() => parseReply('persona', '{"content":"越界","persona":{"name":"A","profile":""}}'), /格式错误/)
})

test('分析仅引用本次运行，优先保留异常入口和证据步骤，统计含被截断的入口', () => {
  const run = record()
  assert.throws(() => buildMessages({ mode: 'analysis', text: '分析', history: [] }), /已结束/)
  const features = run.result!.features
  features[0].reason = '未观察到反馈 token=private-key'
  for (let i = 2; i <= 30; i++) features.unshift({ ...features.at(-1)!, id: 'c' + i, status: 'observed' })
  run.run.discovered = 30
  const messages = buildMessages({ mode: 'analysis', text: '分析 https://other.example/path',
    history: [{ role: 'user', content: 'user@example.test 13500001111' }], run })
  assert.doesNotMatch(JSON.stringify(messages), /snapshot-|private-|隐私页|example|13500001111/)
  const { evidence } = JSON.parse(messages.at(-1)!.content)
  assert.deepEqual(evidence.counts, { observed: 29, no_feedback: 1 })
  assert.equal(evidence.omitted, 6)
  assert.equal(evidence.features[0].name, '展开筛选')
  assert.deepEqual(evidence.features[0].evidenceSteps, [0, 1])
  const followup = buildMessages({ mode: 'analysis', text: '请分析 c2', history: [], run })
  assert.equal(JSON.parse(followup.at(-1)!.content).evidence.features[0].id, 'c2')
  run.run.status = 'running'
  assert.throws(() => buildMessages({ mode: 'analysis', text: '分析', history: [], run }), /已结束/)
})

test('主动提供的测试地址仅用于建任务，分析上下文隐藏完整路径与常见敏感信息', () => {
  const text = '查看 https://private.example/secret-path ，电话 135-1234-5678，验证码是8352，{"password":"secret-pass"}'
  const task = buildMessages({ mode: 'task', text, history: [] })
  assert.match(task.at(-1)!.content, /secret-path/)
  assert.doesNotMatch(task.at(-1)!.content, /135-|8352|secret-pass/)
  const analysis = buildMessages({ mode: 'analysis', text, run: record(), history: [] })
  assert.doesNotMatch(analysis.at(-1)!.content, /private\.example|secret-path|135-|8352|secret-pass/)
})

test('真机分析只使用入口编号、状态与汇总信息', () => {
  const run = record()
  run.run.spec = runSpecSchema.parse({ name: '我的手机', target: 'android', planner: 'local', deviceId: 'private-device',
    packageName: 'com.local.sample', goal: '处理私密信息', allow: ['展开筛选'] })
  const messages = buildMessages({ mode: 'analysis', text: '分析', run,
    history: [{ role: 'user', content: 'com.local.sample private-device' }] })
  assert.doesNotMatch(JSON.stringify(messages), /private-|com\.local|隐私页|展开筛选|已处理入口|处理私密信息|我的手机/)
  const { evidence } = JSON.parse(messages.at(-1)!.content)
  assert.deepEqual(evidence.features, [{ id: 'c1', status: 'no_feedback' }])
})

test('完成的流程不掩盖断言失败，保留真实报价整数分和证据步骤', () => {
  const run = record()
  run.run.spec = runSpecSchema.parse({ name: '价格', mode: 'check', target: 'web-demo', scenario: 'mismatch' })
  run.result!.mode = 'check'
  run.result!.features = []
  run.result!.assertionStatus = 'failed'
  run.result!.price = { verdict: 'failed', reason: '不一致', expected: 29900, actual: 32900,
    sku: 'T100-BLACK', evidenceIds: ['snapshot-a', 'snapshot-b'] }
  const messages = buildMessages({ mode: 'analysis', text: '价格', run, history: [] })
  const { evidence } = JSON.parse(messages.at(-1)!.content)
  assert.equal(evidence.executionStatus, 'completed')
  assert.equal(evidence.assertionStatus, 'failed')
  assert.equal(evidence.price.expected, 29900)
  assert.equal(evidence.price.actual, 32900)
  assert.deepEqual(evidence.price.evidenceSteps, [0, 1])
})
