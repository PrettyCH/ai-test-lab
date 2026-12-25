import assert from 'node:assert/strict'
import test from 'node:test'
import { taskSchema, type RunEvent, type Task } from '../../contracts/index.js'
import { createDomSession } from '../../workers/web/index.js'
import { shopHtml, shopHints } from '../../experiments/shop/index.js'
import { checkPrice } from '../../experiments/shop/check.js'
import { execute, type Experiment } from './index.js'

async function run(opts: Partial<Task> = {}, extra: Partial<Experiment> = {}) {
  const task = taskSchema.parse({ mode: 'explore', ...opts })
  const events: RunEvent[] = []
  const result = await execute(task, {
    fixture: true, open: () => createDomSession(shopHtml(task.scenario)), check: checkPrice, hints: shopHints,
    onEvent: event => events.push(event), ...extra,
  })
  const feature = (name: string) => result.features.find(f => f.name === name)
  return { result, events, feature }
}

test('动态探索同页新入口，遇到短信停下，敏感入口仅记录，不把 L2 当成通过', async () => {
  const { result, events, feature } = await run()
  assert.equal(result.assertionStatus, 'not_applicable')
  assert.equal(result.executionStatus, 'completed')
  assert.equal(result.goalStatus, 'partial')
  assert.equal(feature('筛选')?.status, 'observed')
  assert.equal(feature('仅看有货')?.status, 'observed')
  assert.equal(feature('收藏')?.status, 'auth_required')
  assert.equal(feature('删除搜索记录')?.status, 'skipped')
  assert.equal(feature('黑色')?.status, 'observed')
  assert.equal(result.features.filter(f => f.name === '筛选').length, 1)
  const observations = new Set(events.filter(e => e.type === 'observation').map(e => e.data.id))
  assert.ok(result.features.every(f => f.evidenceIds.every(id => observations.has(id))))
  assert.equal(events.some(e => e.type === 'action' && e.data.target === '删除搜索记录'), false)
  assert.equal(events.some(e => e.type === 'reset'), true)
  assert.deepEqual(events.map(e => e.seq), events.map((_, i) => i + 1))
  assert.equal(events.filter(e => e.type === 'action' || e.type === 'reset').length, result.steps)
})

test('广告轮播变化不算筛选反馈，不把失败动作带入回访路径', async () => {
  const { result, feature, events } = await run({ scenario: 'noisy' })
  assert.equal(result.executionStatus, 'completed')
  assert.equal(feature('筛选')?.status, 'no_feedback')
  assert.equal(feature('仅看有货'), undefined)
  assert.equal(events.filter(e => e.type === 'action' && e.data.target === '筛选').length, 1)
})

test('local 保留待探索入口，动态规划越过同一预算也必须停止', async () => {
  const { result, events } = await run({ planner: 'local' })
  assert.equal(result.executionStatus, 'limited')
  assert.ok(result.features.some(f => f.status === 'pending'))
  assert.equal(events.some(e => e.type === 'reset'), false)
  const limited = await run({ maxSteps: 3 })
  assert.equal(limited.result.steps, 3)
  assert.equal(limited.result.executionStatus, 'limited')
  assert.equal(limited.events.filter(e => e.type === 'action').length, 3)
})

test('独立比价工作流区分正常、价差、证据缺失与人工验证阻塞', async () => {
  for (const [scenario, execution, assertion] of [
    ['normal', 'completed', 'passed'], ['mismatch', 'completed', 'failed'],
    ['blocked', 'blocked', 'inconclusive'], ['missing', 'blocked', 'inconclusive'],
  ] as const) {
    const { result, events } = await run({ scenario, mode: 'check' })
    assert.equal(result.executionStatus, execution)
    assert.equal(result.assertionStatus, assertion)
    assert.equal(result.goalStatus, execution === 'completed' ? 'achieved' : 'unmet')
    assert.equal(result.steps, scenario === 'blocked' ? 2 : 4)
    if (scenario === 'mismatch') assert.equal(result.price?.actual, 32900)
    assert.deepEqual(events.filter(e => e.type === 'action').map(e => e.data.target),
      ['搜索商品', '搜索', '查看 T100 详情', '黑色'].slice(0, result.steps))
  }
})

test('外部测试目标缺省只读，精确白名单也不能放开敏感动作', async () => {
  const readonly = await run({}, { fixture: false })
  assert.equal(readonly.result.steps, 0)
  assert.equal(readonly.result.goalStatus, 'unmet')
  const allowed = await run({ allow: ['筛选', '删除搜索记录'] }, { fixture: false })
  assert.equal(allowed.result.steps, 1)
  assert.equal(allowed.feature('筛选')?.status, 'observed')
  assert.equal(allowed.feature('删除搜索记录')?.status, 'skipped')
})

test('不信任模型给出的候选 ID 和降低要求的反馈', async () => {
  const invalid = await run({}, { actor: async () => ({ id: 'arbitrary', effect: { kind: 'auto' } }) })
  assert.equal(invalid.result.executionStatus, 'error')
  assert.equal(invalid.result.steps, 0)
  const { result, feature } = await run({ maxSteps: 1, scenario: 'noisy' }, {
    actor: async ({ candidates }) => ({
      id: candidates.find(c => c.name === '筛选')!.id,
      effect: { kind: 'text', text: '今日推荐' },
    }),
  })
  assert.equal(result.modelCalls, 1)
  assert.equal(feature('筛选')?.effect.kind, 'expanded')
  assert.equal(feature('筛选')?.status, 'no_feedback')
})

test('取消或超时不派发新动作，并释放资源', async () => {
  const cancelled = new AbortController()
  let closed = false
  const { result } = await run({}, {
    signal: cancelled.signal,
    open: async () => {
      const session = await createDomSession(shopHtml())
      return { ...session, async close() { closed = true; await session.close() } }
    },
    actor: async ({ candidates }) => {
      cancelled.abort()
      return candidates[0]
    },
  })
  assert.equal(result.executionStatus, 'cancelled')
  assert.equal(result.steps, 0)
  assert.ok(closed)
  const timeout = await run({ timeoutMs: 20, settleMs: 50 })
  assert.equal(timeout.result.executionStatus, 'limited')
  assert.ok(timeout.result.steps <= 1)
})

test('模型声称是导航时，同页广告 hash 变化也不能构成预期反馈', async () => {
  const output = await run({ maxSteps: 1 }, {
    open: () => createDomSession('<h1>首页</h1><button onclick="location.hash=123">查看条款</button>'),
    actor: async ({ candidates }) => ({ id: candidates[0].id, effect: { kind: 'navigation' } }),
  })
  assert.equal(output.feature('查看条款')?.status, 'no_feedback')
})

test('同页控件由禁用变为可用时重新入队，保持入口唯一', async () => {
  const { feature, result } = await run({}, {
    open: () => createDomSession(`<h1>首页</h1>
      <button disabled id="filter" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true')">筛选</button>
      <button aria-pressed="false" onclick="document.getElementById('filter').disabled=false; this.setAttribute('aria-pressed','true')">选择类型</button>`),
  })
  assert.equal(feature('筛选')?.status, 'observed')
  assert.equal(result.features.length, 2)
  assert.equal(result.steps, 2)
})

test('同步初始化也计入总时限，未能及时调度计时器时不得继续派发动作', async () => {
  const { result } = await run({ timeoutMs: 2 }, {
    open: async () => {
      const deadline = performance.now() + 5
      while (performance.now() < deadline) { /* simulate synchronous work */ }
      return createDomSession('<button>可用控件</button>')
    },
  })
  assert.equal(result.executionStatus, 'limited')
  assert.equal(result.steps, 0)
})

test('填入测试参数后突然出现认证界面，中断动作序列', async () => {
  const { events, result } = await run({}, {
    open: () => createDomSession(`<h1>搜索</h1>
      <input aria-label="搜索商品" oninput="this.type='password'"><button>搜索</button>`),
  })
  assert.equal(result.executionStatus, 'blocked')
  assert.deepEqual(events.filter(e => e.type === 'action').map(e => e.data.kind), ['fill'])
})
