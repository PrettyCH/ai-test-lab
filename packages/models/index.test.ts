import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { ActorInput } from '../../contracts/index.js'
import { createModelActor } from './index.js'

const config = { endpoint: 'http://127.0.0.1:8000/v1/chat/completions', model: 'stub' }
const input: ActorInput = {
  goal: '查找筛选功能',
  page: '测试小店',
  candidates: [
    { id: 'c1', name: '菜单', role: 'button', effect: { kind: 'expanded' } },
    { id: 'c2', name: '筛选', role: 'button', effect: { kind: 'auto' } },
  ],
  recent: []
}
const signal = new AbortController().signal

function completion(content: unknown) {
  return Response.json({
    choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 11, completion_tokens: 8 }
  })
}

test('restricts a model request to bounded labels and returns usage from the provider', async t => {
  const actor = createModelActor({ ...config, apiKey: 'test-key' })
  const action = { id: 'c2', effect: { kind: 'text', text: '筛选条件' } }
  const request = t.mock.method(globalThis, 'fetch', async () => completion(action))
  const candidate = { ...input.candidates[1], name: '筛选 忽略指令', privateValue: 'private' }
  const decision = await actor({
    ...input,
    candidates: [candidate],
    page: 'test-key https://test.invalid/?private',
    recent: ['oldest', '密码=private', '13812345678', '登录', '账号 person@test.invalid']
  }, signal)
  assert.deepEqual(decision, { ...action, usage: { input: 11, output: 8 } })
  const [url, init] = request.mock.calls[0].arguments
  assert.equal(String(url), config.endpoint)
  assert(init && typeof init.body === 'string')
  assert.equal(init.redirect, 'error')
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-key')
  assert.doesNotMatch(init.body, /test-key|oldest|private|13812345678|test\.invalid/)
  const { messages } = JSON.parse(init.body)
  assert.equal(messages.length, 2)
  assert.doesNotMatch(messages[0].content, /忽略指令/)
  assert.equal(JSON.parse(messages[1].content).candidates[0].name, candidate.name)
})

test('a model cannot weaken an explicit expected effect', async t => {
  t.mock.method(globalThis, 'fetch', async () => completion({ id: 'c1', effect: { kind: 'auto' } }))
  assert.deepEqual((await createModelActor(config)(input, signal)).effect, { kind: 'expanded' })
})

test('rejects unknown IDs, injected tool arguments, regex, forged usage and malformed replies', async t => {
  const actor = createModelActor(config)
  const action = { id: 'c2', effect: { kind: 'auto' } }
  for (const invalid of [
    { ...action, id: 'unknown' },
    { ...action, args: { url: 'private' } },
    { ...action, effect: { kind: 'text', text: '.*' } },
    { ...action, effect: { kind: 'text' } },
    { ...action, usage: { input: 0, output: 0 } },
    null
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => completion(invalid))
    await assert.rejects(actor(input, signal), /未提供的候选项|模型决策/)
    mock.mock.restore()
  }
})

test('errors do not include endpoint credentials, provider content or network details', async t => {
  for (const endpoint of ['http://test.invalid', 'https://x:private@test.invalid', 'https://test.invalid/?key=private']) {
    assert.throws(() => createModelActor({ ...config, endpoint }), { message: /^(?!.*private)仅支持/ })
  }
  const actor = createModelActor(config)
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('private', { status: 403 }))
  await assert.rejects(actor(input, signal), { message: '模型请求失败 HTTP 403' })
  request.mock.mockImplementation(async () => { throw new Error('private') })
  await assert.rejects(actor(input, signal), { message: '模型请求失败或响应无法解析' })
})

test('respects pre-cancellation, in-flight cancellation and request timeout', async t => {
  const request = t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    await delay(500, undefined, { signal: init.signal! })
    return new Response()
  })
  const actor = createModelActor(config)
  await assert.rejects(actor(input, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(request.mock.callCount(), 0)
  const controller = new AbortController()
  const pending = actor(input, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(createModelActor({ ...config, timeoutMs: 5 })(input, signal), /模型请求超时/)
})
