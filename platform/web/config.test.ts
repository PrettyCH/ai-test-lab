import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { runSpecSchema, type RunSpec } from '../../contracts/lab.js'
import { Configure } from './config.js'
import { draft } from './shared.js'

async function editor(t: TestContext, initial: RunSpec) {
  const { window } = new JSDOM('<div id="root"></div>')
  const { document, HTMLElement, HTMLDialogElement } = window
  const globals = { window, document, HTMLElement, IS_REACT_ACT_ENVIRONMENT: true }
  Object.assign(globalThis, globals)
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  HTMLElement.prototype.scrollIntoView = () => {}
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.getElementById('root')!)
  t.after(() => {
    act(() => root.unmount())
    window.close()
    for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name)
  })
  const saved: RunSpec[] = []
  const started: RunSpec[] = []
  const payload = (value: RunSpec) => runSpecSchema.parse(JSON.parse(JSON.stringify(value)))
  act(() => root.render(createElement(Configure, {
    initial, choices: ['查看路线'], error: '', busy: false, close() {}, refresh() {},
    status: { modelReady: false, devices: [{ state: 'device', id: 'phone', name: '测试机' }] },
    async save(value) { saved.push(payload(value)) },
    async start(value) { started.push(payload(value)) },
  })))
  const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!
  const enter = (name: string, value: string) => act(() => {
    const input = field(name)
    // Mimic a user edit without setting React's value tracker.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const click = (label: string) => act(() => {
    const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent === label)
    assert.ok(button, label)
    button.click()
  })
  return { document, field, enter, click, saved, started }
}

test('保存或运行校验失败时在操作区提示、定位出错字段并展开受影响的运行限制', async t => {
  const { document, field, enter, click, saved, started } = await editor(t, draft('web'))
  enter('url', 'https://example.test/?q=private')
  click('保存任务')
  const message = () => document.querySelector('.form-footer [role=alert]')?.textContent ?? ''
  assert.match(message(), /查询参数/)
  assert.doesNotMatch(message(), /private/)
  assert.equal(document.activeElement, field('url'))
  assert.equal(field('url').getAttribute('aria-invalid'), 'true')
  enter('url', 'https://example.test/')
  assert.equal(message(), '')
  enter('maxSteps', '0')
  click('仅观察')
  assert.match(message(), /动作上限/)
  assert.ok(document.querySelector('details')?.open)
  assert.equal(document.activeElement, field('maxSteps'))
  assert.equal(saved.length + started.length, 0)
  enter('maxSteps', '16')
  click('仅观察')
  assert.equal(started[0].maxSteps, 16)
})

test('真实站点与示例分别保留未保存内容，换地址清空允许点击的控件', async t => {
  const { field, enter, click, saved, started } = await editor(t, draft('web'))
  enter('url', 'https://example.test/')
  enter('allow', '搜索\n详情')
  enter('timeout', '12.345')
  click('Web 示例')
  enter('name', '临时测试')
  click('开始运行')
  assert.deepEqual(started[0], draft('web-demo', '临时测试'))
  click('Web 站点')
  click('保存任务')
  assert.deepEqual(saved[0], {
    ...draft('web'), url: 'https://example.test/', timeoutMs: 12345, allow: ['搜索', '详情'],
  })
  enter('url', 'https://example.test/other')
  assert.equal(field('allow').value, '')
  click('Web 示例')
  assert.equal(field('name').value, '临时测试')
  click('Web 站点')
  assert.equal(field('allow').value, '')
})

test('Android 仅为原设备和应用展示观察结果，切换目标不会放大操作范围', async t => {
  const initial = { ...draft('android'), packageName: 'com.example.app', deviceId: 'phone', allow: ['查看路线'] }
  const { document, enter, click, started } = await editor(t, initial)
  click('Android 示例')
  assert.equal(document.querySelector('.choices'), null)
  click('Android 设备')
  assert.equal(document.querySelector<HTMLInputElement>('.choices input')?.checked, true)
  enter('packageName', 'invalid')
  click('仅观察')
  assert.match(document.querySelector('[role=alert]')!.textContent!, /包名/)
  assert.equal(document.querySelector('.choices'), null)
  enter('packageName', 'com.example.other')
  click('仅观察')
  assert.deepEqual(started, [{ ...initial, packageName: 'com.example.other', allow: [] }])
})
