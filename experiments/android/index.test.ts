import assert from 'node:assert/strict'
import test from 'node:test'
import { taskSchema, type RunEvent } from '../../contracts/index.js'
import { execute } from '../../packages/runtime/index.js'
import { androidHints, createAndroidDemo } from './index.js'

test('Android 合成控件树经移动端驱动解析，筛选区内的开关由实际命中位置切换', async t => {
  const session = await createAndroidDemo(new AbortController().signal)
  t.after(() => session.close())
  const home = await session.observe()
  assert.equal(home.signals.find(s => s.role === 'heading')?.text, '野径 · 发现')
  assert.ok(!home.elements.some(e => e.name === '仅看短途'))
  const button = home.elements.find(e => e.name === '筛选路线')!
  assert.equal(button.pressed, false)
  await session.act({ observationId: home.id, elementId: button.id, kind: 'click' })

  const panel = await session.observe()
  const toggle = panel.elements.find(e => e.name === '仅看短途')!
  assert.equal(toggle.role, 'switch')
  assert.equal(toggle.checked, false)
  await session.act({ observationId: panel.id, elementId: toggle.id, kind: 'click' })
  const changed = await session.observe()
  assert.equal(changed.elements.find(e => e.name === '仅看短途')?.checked, true)
  const browse = changed.elements.find(e => e.name === '路线列表')!
  await session.act({ observationId: changed.id, elementId: browse.id, kind: 'click' })
  const list = await session.observe()
  assert.equal(list.signals.find(s => s.role === 'status')?.text, '仅看短途 · 5 公里以内')
  await session.reset()
  assert.deepEqual((await session.observe()).elements, home.elements)
})

test('Android 动态探索区分反馈、无关变化、登录和敏感入口，轨迹不包含原始控件树', async () => {
  const events: RunEvent[] = []
  const result = await execute(taskSchema.parse({ mode: 'explore', maxSteps: 32 }), {
    fixture: true, hints: androidHints, open: createAndroidDemo, onEvent: e => events.push(e),
  })
  assert.equal(result.executionStatus, 'completed', result.reason)
  assert.equal(result.goalStatus, 'partial')
  assert.equal(result.assertionStatus, 'not_applicable')
  const status = (name: string) => result.features.find(f => f.name === name)?.status
  for (const target of ['筛选路线', '仅看短途', '路线列表', '松林溪谷', '查看行程', '返回列表', '返回发现']) {
    assert.equal(status(target), 'observed', target)
  }
  assert.equal(status('刷新推荐'), 'no_feedback')
  assert.equal(status('收藏路线'), 'auth_required')
  assert.equal(status('删除足迹'), 'skipped')
  assert.ok(!events.some(e => e.type === 'action' && e.data.target === '删除足迹'))
  assert.ok(events.some(e => e.type === 'reset'))
  assert.ok(events.some(e => e.type === 'action' && e.data.replay))
  assert.ok(events.some(e => e.type === 'observation' && e.data.authRequired))
  const trace = JSON.stringify(events)
  assert.match(trace, /周末专栏 · 森林光影/)
  assert.doesNotMatch(trace, /短信验证码|<hierarchy|android\.widget|bounds=/)
})
