import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Persona, Thread } from '../../contracts/chat.js'
import type { LabStatus, RunDetail, RunSummary } from '../../contracts/lab.js'
import type { ModelInfo, ModelRoutes, ProviderInfo, UsageReport } from '../../contracts/models.js'
import { runExperiment } from '../../packages/lab/index.js'
import type { Message } from '../../packages/models/completion.js'
import { createLabServer } from './app.js'

const secret = 'test-only-local-credential'
const persona = { name: '新访客', profile: '第一次购买耳机，关注价格和筛选' }
const goal = '观察筛选面板是否展开'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return 'http://127.0.0.1:' + address.port
}

type Call = {
  model: string
  messages: Message[]
  authorization?: string
}

// The two local servers use ephemeral ports. The fake provider makes decisions
// from the supplied candidate IDs and never receives a browser or device.
async function fixture(t: TestContext) {
  const calls: Call[] = []
  const provider = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const call = JSON.parse(Buffer.concat(chunks).toString()) as Call
    calls.push({ ...call, authorization: req.headers.authorization })
    const last = call.messages.at(-1)!.content
    const query = typeof last === 'string' ? last : last[0].text
    const context = call.messages.length > 1 ? JSON.parse(query) : {}
    if (context.request === '服务失败') {
      res.writeHead(500)
      return res.end('private-error ' + secret)
    }
    let answer: unknown = { ok: true }
    if (Array.isArray(last) && call.messages.length > 1) {
      answer = { content: '示例图片分析' }
    } else if (context.candidates) {
      const { id, effect } = context.candidates[0]
      answer = { id, effect }
    } else if (context.request === '创建人物') {
      answer = { content: '人物草稿', persona }
    } else if (context.request === '生成任务') {
      answer = { content: '任务草稿', draft: {
        name: '筛选入口', target: 'web-demo', goal, actor: 'model', allow: ['购买'], deviceId: 'not-authorized',
      } }
    } else if (context.evidence) {
      answer = { content: '列表与详情价差 30 元，断言失败。' }
    } else if (context.request === '回显密钥') {
      answer = { content: secret }
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    }))
  })
  const endpoint = await listen(provider) + '/v1/chat/completions'
  // Even when the process launching the lab has valid CLI credentials, a
  // workspace without its own provider must never issue a billable request.
  const original = process.env
  process.env = Object.assign(Object.create(original), {
    AI_TEST_ENDPOINT: endpoint, AI_TEST_MODEL: 'cli-only', AI_TEST_API_KEY: 'private-cli-key',
  })
  t.after(() => { process.env = original })
  const outputDir = mkdtempSync(join(tmpdir(), 'lab-ai-'))
  const lab = createLabServer({
    outputDir, webDir: outputDir,
    getStatus: async () => ({ devices: [], modelReady: false }),
    runExperiment(spec, options) {
      assert.equal(spec.target, 'web-demo')
      if (spec.actor === 'model') assert.equal(options.modelConfig?.endpoint, endpoint)
      return runExperiment(spec, options)
    },
  })
  t.after(async () => {
    await lab.shutdown()
    await new Promise<void>(done => provider.close(() => done()))
    rmSync(outputDir, { recursive: true, force: true })
  })
  const base = await listen(lab.server)
  let cookie = ''
  async function api<T>(path: string, body?: unknown, status = 200, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    const response = await fetch(base + '/api/' + path, {
      method,
      headers: { cookie, origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    assert.equal(text.includes(secret), false)
    assert.equal(text.includes('private-cli-key'), false)
    assert.equal(text.includes('private-error'), false)
    assert.equal(response.status, status, path + ' ' + text.slice(0, 240))
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie')!.split(';')[0]
    return JSON.parse(text)
  }
  async function login() {
    await api('auth/setup', { username: '临时账号', password: 'temporary-password' }, 201)
  }
  async function setup() {
    await login()
    return api<ModelInfo>('models', { name: '主模型', model: 'alpha', endpoint, apiKey: secret }, 201)
  }
  async function run(spec: unknown) {
    const started = await api<RunSummary>('runs', spec, 202)
    for (let i = 0; i < 300; i++) {
      const detail = await api<RunDetail>('runs/' + started.id)
      if (detail.run.status !== 'running') return detail
      await delay(50)
    }
    throw new Error('运行未及时结束')
  }
  return { api, login, setup, run, endpoint, calls }
}

test('登录后保存和测试模型，人物与任务由用户确认，探索按默认或指定模型执行', async t => {
  const { api, setup, run, endpoint, calls } = await fixture(t)
  for (const path of ['models', 'chat', 'personas', 'providers', 'routes', 'usage']) {
    await api(path, undefined, 401)
    await api(path, {}, 401)
  }
  const first = await setup()
  assert.equal(first.hasKey, true)
  assert.equal((await api<LabStatus>('status')).modelReady, true)
  const check = await api<{ durationMs: number }>('models/' + first.id + '/test', {})
  assert.ok(check.durationMs >= 0)
  assert.equal(calls[0].authorization, 'Bearer ' + secret)
  const second = await api<ModelInfo>('models', { name: '备用模型', model: 'beta', endpoint }, 201)
  await api('models/' + second.id + '/default', {})
  assert.equal((await api<ModelInfo[]>('models')).find(item => item.isDefault)?.id, second.id)

  const profile = await api<Thread>('chat', { modelId: first.id, mode: 'persona', text: '创建人物' })
  assert.deepEqual(profile.turns[0].reply.persona, persona)
  assert.deepEqual(await api('personas'), [])
  const saved = await api<Persona>('personas', profile.turns[0].reply.persona, 201)
  const request = { modelId: first.id, mode: 'task', text: '生成任务', personaId: saved.id }
  const task = await api<Thread>('chat', request)
  assert.deepEqual(JSON.parse(String(calls.at(-1)!.messages.at(-1)!.content)).persona, persona)
  const draft = task.turns[0].reply.draft!
  assert.equal(draft.goal, goal)
  assert.equal(draft.actor, 'rules')
  assert.deepEqual(draft.allow, [])
  assert.equal(draft.deviceId, undefined)
  const continued = await api<Thread>('chat', { ...request, threadId: task.id })
  assert.equal(continued.turns.length, 2)
  assert.equal(calls.at(-1)!.messages.some(m => m.role === 'assistant' && m.content.includes(goal)), true)
  assert.deepEqual(await api('chat/' + task.id), continued)
  assert.deepEqual(await api('tasks?platform=web'), [])
  assert.deepEqual(await api('runs'), [])

  const taskSpec = { ...draft, actor: 'model', settleMs: 0 }
  const result = await run(taskSpec)
  assert.equal(result.run.spec.modelId, second.id)
  assert.equal(result.events[0].data.model, 'beta')
  assert.equal(result.run.status, 'completed')
  assert.ok(result.result!.modelCalls > 0)
  assert.equal(calls.at(-1)!.model, 'beta')
  assert.equal(calls.at(-1)!.authorization, undefined)
  const selected = await run({ ...taskSpec, modelId: first.id })
  assert.equal(selected.events[0].data.model, 'alpha')
  assert.equal(selected.run.status, 'completed')
  assert.equal(calls.at(-1)!.authorization, 'Bearer ' + secret)
  assert.ok(calls.every(c => !JSON.stringify(c.messages).includes(secret)))
})

test('Chat 分析仅引用选择的真实合成比价证据，异常与凭据回显不进入对话', async t => {
  const { api, setup, run, calls } = await fixture(t)
  const { id: modelId } = await setup()
  const detail = await run({ target: 'web-demo', name: '仅本地可见', mode: 'check', scenario: 'mismatch' })
  assert.deepEqual(await api('runs/' + detail.run.id + '/result'), detail.result)
  assert.equal(detail.run.assertion, 'failed')
  assert.equal(calls.length, 0)
  const request = { mode: 'analysis', modelId, text: '分析这次比价' }
  await api('chat', request, 400)
  const analysis = await api<Thread>('chat', { ...request, runId: detail.run.id })
  assert.equal(analysis.runId, detail.run.id)
  assert.match(analysis.turns[0].reply.content, /价差 30 元/)
  const raw = String(calls[0].messages.at(-1)!.content)
  const { evidence } = JSON.parse(raw)
  assert.equal(evidence.assertionStatus, 'failed')
  assert.equal(evidence.price.expected, 29900)
  assert.equal(evidence.price.actual, 32900)
  assert.equal(raw.includes(detail.run.id), false)
  assert.doesNotMatch(raw, /仅本地可见|observationId|elementId|trace/)
  for (const text of ['服务失败', '回显密钥']) {
    await api('chat', { modelId, mode: 'task', text }, 502)
  }
  assert.equal((await api<Thread[]>('chat')).length, 1)
  assert.deepEqual(await api('runs/' + detail.run.id), detail)
})

test('空工作台即使有 CLI 凭据也不会调用模型，规则任务仍能运行', async t => {
  const { api, login, calls, run } = await fixture(t)
  await api('routes', { scene: 'actor', modelId: null }, 401, 'PUT')
  await login()
  assert.deepEqual(await api('providers'), [])
  assert.deepEqual(await api('models'), [])
  assert.equal((await api<LabStatus>('status')).modelReady, false)
  await api('chat', { mode: 'task', text: '生成任务' }, 409)
  const spec = { name: '无模型', target: 'web-demo', actor: 'model' }
  await api('runs', spec, 409)
  await api('runs', { ...spec, modelId: 'env' }, 409)
  await api('tasks', { ...spec, modelId: 'env' }, 400)
  assert.deepEqual(await api('runs'), [])
  const local = await run({ ...spec, actor: 'rules', maxSteps: 1 })
  assert.equal(local.result?.modelCalls, 0)
  assert.equal(local.run.steps, 1)
  assert.equal(calls.length, 0)
  assert.deepEqual(await api('usage'), { groups: [], recent: [] })
})

test('服务商只返回密钥状态，场景路由与手选模型独立，不匹配时不转到默认模型', async t => {
  const { api, login, calls, endpoint, run } = await fixture(t)
  await login()
  const provider = await api<ProviderInfo>('providers', {
    name: '测试服务', endpoint, protocol: 'openai', apiKey: secret,
  }, 201)
  assert.equal(provider.hasKey, true)
  assert.equal('apiKey' in provider, false)
  assert.deepEqual(await api('providers'), [provider])
  const info = { providerId: provider.id, currency: 'USD', inputPrice: 2, outputPrice: 5 }
  const text = await api<ModelInfo>('models', { ...info, name: '基础', model: 'base', capabilities: ['text'] }, 201)
  const reasoning = await api<ModelInfo>('models', { ...info, name: '推理', model: 'reason', capabilities: ['reasoning'] }, 201)
  const image = await api<ModelInfo>('models', { ...info, name: '看图', model: 'vision', capabilities: ['vision'] }, 201)
  assert.equal(text.isDefault, true)
  assert.equal(text.providerId, reasoning.providerId)
  for (const scene of ['task', 'actor'] as const) {
    const routes = await api<ModelRoutes>('routes', { scene, modelId: reasoning.id }, 200, 'PUT')
    assert.equal(routes[scene], reasoning.id)
  }
  await api('routes', { scene: 'task', modelId: image.id }, 400, 'PUT')
  await api('routes', { scene: 'vision', modelId: text.id }, 400, 'PUT')
  assert.equal((await api<ModelRoutes>('routes')).task, reasoning.id)
  const task = { mode: 'task', text: '生成任务' }
  const spec = { target: 'web-demo', name: '单步', actor: 'model', maxSteps: 1 }
  await api('chat', { ...task, modelId: image.id }, 409)
  await api('runs', { ...spec, modelId: image.id }, 409)
  assert.equal(calls.length, 0)
  const routed = await api<Thread>('chat', task)
  assert.equal(routed.turns[0].modelId, reasoning.id)
  const selected = await api<Thread>('chat', { ...task, modelId: text.id })
  assert.equal(selected.turns[0].modelId, text.id)
  assert.equal((await run(spec)).run.spec.modelId, reasoning.id)
  assert.equal((await run({ ...spec, modelId: text.id })).run.spec.modelId, text.id)
  assert.deepEqual(calls.map(c => c.model), ['reason', 'base', 'reason', 'base'])
  assert.ok(calls.every(c => c.authorization === 'Bearer ' + secret))
  assert.equal((await api<ModelRoutes>('routes')).actor, reasoning.id)
  await api('chat', { mode: 'task', text: '服务失败' }, 502)
  await api('chat', { mode: 'task', text: '回显密钥' }, 502)
  assert.equal(calls.length, 6)
  const usage = await api<UsageReport>('usage')
  assert.equal(usage.recent.length, 6)
  assert.doesNotMatch(JSON.stringify(usage), /生成任务|服务失败|回显密钥|chat\/completions/)
  const byRoute = usage.groups.find(g => g.scene === 'task' && g.modelId === reasoning.id)!
  assert.equal(byRoute.calls, 3)
  assert.equal(byRoute.successes, 1)
  assert.equal(byRoute.inputTokens, 200)
  assert.equal(byRoute.outputTokens, 20)
  assert.equal(byRoute.unknownTokens, 1)
  assert.equal(byRoute.unknownCost, 1)
  assert.deepEqual(byRoute.costs, { USD: 0.0005 })
  assert.deepEqual(usage.recent.slice(0, 2).map(r => [r.success, r.cost]), [[false, 0.00025], [false, null]])
  assert.equal(usage.recent.filter(r => r.scene === 'actor').length, 2)
})

test('图片分析仅向兼容模型发送本次内嵌图片，拒绝远程图片、伪格式、超限数据和跨场景上传', async t => {
  const { api, login, endpoint, calls } = await fixture(t)
  await login()
  const provider = await api<ProviderInfo>('providers', { name: '图像服务', protocol: 'openai', endpoint }, 201)
  const input = { providerId: provider.id, currency: 'CNY' }
  const text = await api<ModelInfo>('models', { ...input, name: '文字', model: 'base', capabilities: ['text'] }, 201)
  const model = await api<ModelInfo>('models', { ...input, name: '读图', model: 'vlm', capabilities: ['text', 'vision'] }, 201)
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8Af//Z'
  const request = { mode: 'vision', text: '分析图片' }
  await api('chat', { ...request, image: png }, 409)
  await api('routes', { scene: 'vision', modelId: model.id }, 200, 'PUT')
  await api('chat', { ...request, image: png, modelId: text.id }, 409)
  await api('chat', { ...request, image: png, mode: 'task' }, 400)
  const huge = Buffer.alloc(3 * 1024 * 1024 + 1)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(huge)
  for (const image of [undefined, 'https://example.invalid/a.png', png.replace('png', 'jpeg'),
    'data:image/png;base64,' + huge.toString('base64')]) {
    await api('chat', { ...request, image }, 400)
  }
  assert.equal(calls.length, 0)
  const thread = await api<Thread>('chat', { ...request, image: png })
  assert.equal(thread.turns[0].reply.content, '示例图片分析')
  await api('chat', { ...request, threadId: thread.id, image: jpeg })
  for (const [i, url] of [png, jpeg].entries()) {
    const call = calls[i]
    assert.equal(call.model, 'vlm')
    const parts = call.messages.at(-1)!.content
    assert.ok(Array.isArray(parts))
    assert.equal(JSON.parse(parts[0].text).request, request.text)
    assert.deepEqual(parts[1], { type: 'image_url', image_url: { url } })
  }
  assert.ok(!JSON.stringify(calls[1]).includes(png))
  const history = await api<Thread>('chat/' + thread.id)
  assert.equal(history.turns.length, 2)
  assert.doesNotMatch(JSON.stringify(history), /image_url|base64|iVBORw0KGgo|\/9j\/4AAQ/)
  const usage = await api<UsageReport>('usage')
  assert.equal(usage.groups[0].scene, 'vision')
  assert.equal(usage.groups[0].calls, 2)
  assert.equal(usage.groups[0].unknownCost, 2)
  assert.doesNotMatch(JSON.stringify(usage), /image_url|base64|iVBORw0KGgo/)
})
