import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { RunEvent } from '../../contracts/index.js'
import { runSpecSchema } from '../../contracts/lab.js'
import { runExperiment } from '../../packages/lab/index.js'
import { evidenceIndex, frames, priceEvidence } from './replay.js'
import { draft } from './shared.js'
import { Configure } from './config.js'

function event(type: RunEvent['type'], data: RunEvent['data']): RunEvent {
  return { seq: 1, atMs: 0, runId: 'test', type, data }
}

test('回放按步骤保留初始观察、操作前后证据、重置、重放和未结束动作', () => {
  const observation = (id: string) => event('observation', { id, title: id, elements: [], signals: [] })
  const steps = frames([
    observation('one'),
    event('decision', { target: '详情' }),
    event('action', { step: 1, target: '详情', elementId: 'a' }),
    observation('two'),
    event('feedback', { before: 'one', after: 'two', status: 'observed', reason: '进入详情' }),
    event('reset', { step: 2 }),
    observation('three'),
    event('action', { step: 3, target: '搜索', replay: true, kind: 'fill' }),
    observation('four'),
    event('action', { step: 4, target: '提交' }),
    event('finish', { executionStatus: 'cancelled' }),
  ])
  assert.deepEqual(steps.map(s => [s.before?.id, s.after?.id]), [
    [undefined,'one'], ['one','two'], ['two','three'], ['three','four'], ['four',undefined],
  ])
  assert.equal(steps[1].status, 'observed')
  assert.equal(steps[1].target, 'a')
  assert.equal(steps[2].reason, undefined)
  assert.equal(steps[3].replay, true)
  assert.equal(steps[4].status, undefined)
  assert.equal(evidenceIndex(steps, 'one'), 0)
  assert.equal(evidenceIndex(steps, 'two'), 1)
  assert.equal(evidenceIndex(steps, undefined), -1)
  assert.equal(evidenceIndex(steps, 'missing'), -1)
})

test('T100 价格定位到搜索和选中黑色后的两份观察，缺失轨迹不替换证据', async () => {
  const events: RunEvent[] = []
  const { price } = await runExperiment({ ...draft('web-demo'), mode: 'check', scenario: 'mismatch', settleMs: 0 }, {
    runId: 'mismatch', onEvent: e => events.push(e), signal: new AbortController().signal,
  })
  assert.ok(price)
  const steps = frames(events)
  const quotes = priceEvidence(steps, price)
  assert.deepEqual(quotes.map(q => [q.label, q.cents, steps[q.index].title]), [
    ['列表价', 29900, '点击 搜索'], ['详情价', 32900, '点击 黑色'],
  ])
  assert.deepEqual(quotes.map(q => steps[q.index].after?.id), price.evidenceIds)
  assert.equal(priceEvidence(steps.slice(0, -1), price)[1].index, -1)
})

test('身份验证和缺少报价时仍可定位相关观察，不能标成可比报价', async () => {
  for (const scenario of ['blocked', 'missing'] as const) {
    const events: RunEvent[] = []
    const { price } = await runExperiment({ ...draft('web-demo'), mode: 'check', scenario, settleMs: 0 }, {
      runId: scenario, onEvent: e => events.push(e), signal: new AbortController().signal,
    })
    assert.equal(price?.verdict, 'inconclusive')
    const steps = frames(events)
    const refs = priceEvidence(steps, price)
    assert.deepEqual(refs.map(ref => steps[ref.index].step), scenario === 'blocked' ? [2] : [2, 4])
    assert.ok(refs.every(ref => ref.cents === undefined && ref.label === '相关观察'))
  }
})

test('目标编辑器能呈现四种默认配置，真实目标默认只观察，真机不允许远端模型', () => {
  for (const type of ['web-demo', 'android-demo', 'android', 'web'] as const) {
    const initial = draft(type)
    if (type === 'android') Object.assign(initial, { deviceId: 'android-sample', packageName: 'com.example.notes' })
    if (type === 'web') initial.url = 'https://example.test/'
    runSpecSchema.parse(initial)
    const html = renderToStaticMarkup(createElement(Configure, {
      initial, status: { modelReady: true, devices: [{ name: '测试机', id: 'android-sample', state: 'device' }] },
      close() {}, refresh() {}, async start() {}, busy: false, error: '',
    }))
    assert.match(html, type.endsWith('demo') ? /开始运行/ : /仅观察/)
    if (type === 'android') {
      assert.match(html, /真机仅限规则/)
      assert.match(html, /测试机/)
      assert.doesNotMatch(html, /模型决策/)
    }
  }
})
