import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { observationSchema } from '../../contracts/index.js'
import { capture } from './observe.js'
import { createDomSession } from './index.js'

async function open(t: TestContext, html: string) {
  const session = await createDomSession(html)
  t.after(() => session.close())
  return session
}

test('页面侧采集函数可以独立序列化运行，无 tsx 或 Node 闭包依赖', t => {
  const dom = new JSDOM('<h1>标题</h1><a href="/next?id=42">详情</a>', { url: 'https://example.test/' })
  t.after(() => dom.window.close())
  const state: ReturnType<typeof capture> = runInNewContext(
    `(${capture.toString()})('obs1')`, { document: dom.window.document, URL },
  )
  const observed = observationSchema.parse(state.observation)
  assert.equal(observed.elements[0].href, 'https://example.test/next')
  assert.equal(observed.signals[0].text, '标题')
  const action = { observationId: 'obs1', elementId: 'e1', kind: 'click' } as const
  const element = state.resolve(action)
  element.setAttribute('href', '/next?id=99')
  assert.throws(() => state.resolve(action), /STALE_ELEMENT/)
})

test('仅观察可见控件，操作前复核目标节点及相对位置', t => {
  const dom = new JSDOM(`<div hidden><button>隐藏</button></div><button>打开</button>
    <button>筛选</button><button style="display:none">不可见</button>`)
  t.after(() => dom.window.close())
  const snap = capture('obs1', dom.window.document)
  assert.deepEqual(snap.observation.elements.map(e => e.name), ['打开', '筛选'])
  const action = { observationId: 'obs1', elementId: 'e2', kind: 'click' } as const
  const target = snap.resolve(action)
  target.parentElement!.prepend(target)
  assert.throws(() => snap.resolve(action), /STALE_ELEMENT/)
  target.replaceWith(target.cloneNode(true))
  assert.throws(() => snap.resolve(action), /STALE_ELEMENT/)
})

test('复用同一列表节点时重新核实业务身份，隐藏信息不构成页面反馈', t => {
  const dom = new JSDOM(`<div role="region" data-sku="A">
    <span hidden>内部信息</span><button>查看</button><textarea>草稿</textarea>
    </div>`)
  t.after(() => dom.window.close())
  const snap = capture('obs1', dom.window.document)
  assert.deepEqual(snap.observation.signals, [{ role: 'region', text: '查看' }])
  dom.window.document.querySelector('div')!.dataset.sku = 'B'
  assert.throws(() => snap.resolve({ observationId: 'obs1', elementId: 'e1', kind: 'click' }), /STALE_ELEMENT/)
})

test('一次动作消耗一个快照，旧快照和重置前的映射不可复用', async t => {
  const session = await open(t, `<label>搜索<input type="search"></label><output role="status"></output>
    <script>document.querySelector('input').oninput = e => document.querySelector('output').value = e.target.value</script>`)
  const before = await session.observe()
  const action = { observationId: before.id, elementId: 'e1', kind: 'fill', value: 'T100' } as const
  await session.act(action)
  await assert.rejects(session.act(action), /STALE_ELEMENT/)
  const after = await session.observe()
  assert.equal(after.signals[0].text, 'T100')
  await assert.rejects(session.act(action), /STALE_ELEMENT/)
  await session.reset()
  await assert.rejects(session.act({ ...action, observationId: after.id }), /STALE_ELEMENT/)
  assert.deepEqual((await session.observe()).signals, [])
  await session.close()
  await assert.rejects(session.observe(), /SESSION_CLOSED/)
})

test('登录入口本身不阻塞，验证码表单不暴露控件、值或页面文字', async t => {
  const session = await open(t, `<button onclick="document.querySelector('section').hidden=false">登录</button>
    <input type="button" value="发送验证码">
    <section hidden><input autocomplete="one-time-code" value="654321"><h2>验证码 654321</h2></section>`)
  const entry = await session.observe()
  assert.equal(entry.authRequired, false)
  assert.equal(entry.elements[1].name, '发送验证码')
  await session.act({ kind: 'click', observationId: entry.id, elementId: 'e1' })
  const after = await session.observe()
  assert.equal(after.authRequired, true)
  assert.deepEqual(after.elements, [])
  assert.doesNotMatch(JSON.stringify(after), /654321/)
})

test('跨源、下载及新标签链接不会被执行，大页面返回截断标识', async t => {
  const session = await open(t, `<a href="//elsewhere.test/path">站外</a>
    <a download href="/file">下载</a><a target="_blank" href="/">另开</a>
    <input name="search" value="sensitive-value">
    ${'<button>加载</button>'.repeat(100)}`)
  const obs = await session.observe()
  for (const element of obs.elements.slice(0, 3)) {
    assert.ok(element.disabled)
    await assert.rejects(session.act({ observationId: obs.id, elementId: element.id, kind: 'click' }), /DISABLED_ELEMENT/)
  }
  assert.doesNotMatch(JSON.stringify(obs), /sensitive-value/)
  assert.equal(obs.truncated, true)
  assert.equal(obs.elements.length, 80)
})
