import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Login } from './account.js'
import { Configure } from './config.js'
import { Dashboard, Explore } from './explore.js'
import { defaultFilters, History } from './overview.js'
import { draft } from './shared.js'

const status = { modelReady: false, devices: [] }
const runs = (['web-demo', 'android-demo'] as const).map(target => ({
  id: target, spec: draft(target), createdAt: '2026-12-14T08:00:00.000Z',
  status: 'completed' as const, steps: 2, durationMs: 105, observed: 1, discovered: 2,
}))

test('没有运行记录时可直接进入两个探索页和比价模板，不展示全零汇总或启动任务', () => {
  const home = renderToStaticMarkup(createElement(Dashboard, { runs: [], status }))
  for (const href of ['#web', '#android', '#web/templates']) assert.ok(home.includes('href="' + href + '"'))
  assert.match(home, /无需配置模型/)
  assert.doesNotMatch(home, /累计运行|运行示例|新建任务|再次运行/)
})

test('运行列表按平台、关键字、执行状态或断言筛选，保留流程和断言各自的结论', () => {
  const sample = { ...runs[0], spec: { ...draft('web-demo', 'T100 比价'), mode: 'check' as const } }
  const rows = [...runs, { ...sample, id: 'difference', assertion: 'failed' as const },
    { ...sample, id: 'no-price', assertion: 'inconclusive' as const, status: 'blocked' as const }]
  const render = (filter: string, platform = 'web') => renderToStaticMarkup(createElement(History, {
    runs: rows, all: true, controls: { value: { ...defaultFilters, query: ' t100 ', filter, platform }, change() {} },
  }))
  const failed = render('completed')
  assert.match(failed, /href="#run\/difference"/)
  assert.match(failed, /断言失败<\/span><small>流程完成/)
  assert.doesNotMatch(failed, /#run\/no-price|选物商店|野径/)
  const blocked = render('inconclusive')
  assert.match(blocked, /未判定<\/span><small>已阻塞/)
  assert.match(blocked, /匹配 1 条记录/)
  assert.doesNotMatch(blocked, /#run\/difference/)
  assert.match(render('failed', 'android'), /没有匹配的运行/)
  assert.match(render('passed'), /清空筛选/)
})

test('工作台只汇总和查看记录，两个探索页各自限定目标、模板和历史', () => {
  const home = renderToStaticMarkup(createElement(Dashboard, { runs, status }))
  assert.match(home, /Web 运行概况/)
  assert.match(home, /Android 运行概况/)
  assert.doesNotMatch(home, /运行示例|新建任务|再次运行/)
  for (const platform of ['web', 'android'] as const) {
    const mobile = platform === 'android'
    const own = mobile ? /野径/ : /选物商店/
    const other = mobile ? /选物商店|T100|Web 站点/ : /野径|Android 设备/
    for (const page of ['tasks', 'runs', 'templates']) {
      const html = renderToStaticMarkup(createElement(Explore, {
        platform, page, runs, revision: 1, configure() {}, async launch() {}, busy: false,
      }))
      assert.match(html, own)
      assert.doesNotMatch(html, other)
    }
    const form = renderToStaticMarkup(createElement(Configure, {
      initial: draft(platform), status, async start() {}, async save() {}, close() {}, refresh() {}, busy: false, error: '',
    }))
    assert.match(form, /保存任务/)
    assert.match(form, mobile ? /Android 设备/ : /Web 站点/)
    assert.doesNotMatch(form, mobile ? /Web 站点|Web 示例/ : /Android 设备|Android 示例/)
  }
})

test('首次设置使用两次密码输入，已有账号只提供登录', () => {
  const page = (setup: boolean) => renderToStaticMarkup(createElement(Login, { setup, complete() {} }))
  const setup = page(true)
  assert.match(setup, /创建本机账号/)
  assert.match(setup, /name="confirm"/)
  assert.doesNotMatch(setup, /current-password/)
  const login = page(false)
  assert.match(login, /current-password/)
  assert.doesNotMatch(login, /name="confirm"|创建并进入/)
})
