import assert from 'node:assert/strict'
import test from 'node:test'
import type { Observation } from '../../contracts/index.js'
import { connectAdb } from './adb.js'
import { androidErrorMessage, createAndroidSession, listAndroidDevices, type AndroidTransport } from './index.js'

const packageName = 'com.example.notes'
const opts = () => ({ packageName, signal: new AbortController().signal, allow: ['查看'] })
const catalog = 'List of devices attached\nsample-serial device product:foo model:My_Phone transport_id:4\nsecret unauthorized\nthird offline\n'
const focus = 'mCurrentFocus=Window{abcd u0 com.example.notes/.MainActivity}'
const heading = '<node package="com.example.notes" resource-id="com.example.notes:id/title" text="主页"/>'
const button = '<node package="com.example.notes" text="查看" class="android.widget.Button" enabled="true" clickable="true" bounds="[10,20][100,200]"/>'
const xml = (content = heading + button) => '<hierarchy>' + content + '</hierarchy>'
const click = (o: Observation) => ({ kind: 'click' as const, observationId: o.id, elementId: o.elements[0].id })

function fixture() {
  const taps: number[][] = []
  const transport: AndroidTransport & { page: string } = {
    page: xml(),
    async dump() { return this.page },
    async tap(x, y) { taps.push([x, y]) },
    async reset() { this.page = xml() },
    async close() {},
  }
  return { taps, transport }
}

test('只返回匿名设备标识，连接状态、同设备租约和前台应用在执行前复核', async () => {
  const commands: string[][] = []
  let active = focus
  const run = async (args: string[]) => {
    if (args[0] === 'devices') return catalog
    assert.deepEqual(args.slice(0, 2), ['-s', 'sample-serial'])
    commands.push(args.slice(2))
    if (args[3] === 'dumpsys') return active
    if (args[3] === 'uiautomator') return xml() + 'UI hierarchy dumped to: /dev/tty'
    return ''
  }
  const devices = await listAndroidDevices(run)
  assert.deepEqual(devices.map(d => d.state), ['device', 'unauthorized', 'offline'])
  assert.equal(devices[0].name, 'My Phone')
  assert.doesNotMatch(JSON.stringify(devices), /sample-serial|secret|third/)
  const open = (id: string) => connectAdb(id, packageName, opts().signal, run)
  for (const id of ['', 'sample-serial', devices[1].id, devices[2].id]) {
    await assert.rejects(open(id), /ANDROID_DEVICE_UNAVAILABLE/)
  }
  const deviceId = devices[0].id
  const session = await createAndroidSession({ ...opts(), deviceId }, id => open(id))
  await assert.rejects(open(deviceId), /ANDROID_DEVICE_BUSY/)
  const before = await session.observe()
  assert.equal(before.title, '主页')
  assert.doesNotMatch(JSON.stringify(before), /sample-serial|bounds|fingerprint|"x"|"y"|\.widget/)
  await session.act(click(before))
  assert.deepEqual(commands.at(-1), ['shell', 'input', 'tap', '55', '110'])
  await assert.rejects(session.reset(), /ANDROID_ACTION_DENIED/)
  await session.close()
  await session.close()
  const next = await open(deviceId)
  active = focus.replace(packageName, 'com.example.other')
  await assert.rejects(next.dump(), /ANDROID_WRONG_APP/)
  active = focus + '\n' + active
  await assert.rejects(next.tap(55, 110), /ANDROID_WRONG_APP/)
  assert.equal(commands.filter(args => args[1] === 'input').length, 1)
  await next.close()
})

test('真机只执行明确允许的普通点击，拒绝自动输入、重复名、重叠点击区域与无效范围', async () => {
  const { transport, taps } = fixture()
  const session = await createAndroidSession({ ...opts(), deviceId: 'fake', allow: ['删除', '查看'] }, async () => transport)
  for (const controls of [
    button.replace('查看', '更多'), button.replace('查看', '删除'), button + button,
    button.replace('text="查看"', 'text="查看" resource-id="com.example.notes:id/delete_btn"'),
    button + button.replace('查看', '更多'), button.replace('enabled="true"', 'enabled="false"'),
    button.replace('[10,20]', '[-20,50]'), button.replace('[100,200]', '[10,20]'),
  ]) {
    transport.page = xml(controls)
    const o = await session.observe()
    o.elements[0].name = '查看'
    o.elements[0].disabled = false
    await assert.rejects(session.act(click(o)), /ANDROID_ACTION_DENIED/)
  }
  transport.page = xml()
  const o = await session.observe()
  await assert.rejects(session.act({ ...click(o), kind: 'fill', value: 'x' }), /ANDROID_ACTION_DENIED/)
  assert.deepEqual(taps, [])
  await session.close()
})

test('风险提示与确认按钮分离时即使按钮在白名单内也禁止点击，复核时同样拦截', async () => {
  const { transport, taps } = fixture()
  const allow = ['确定', '继续', 'OK']
  const session = await createAndroidSession({ ...opts(), deviceId: 'fake', allow }, async () => transport)
  const dialog = (prompt: string, label: string) => xml(
    '<node package="com.example.notes" text="' + prompt + '"/>' +
    '<node package="com.example.notes">' + button.replace('查看', label) + '</node>',
  )
  for (const label of allow) {
    transport.page = dialog('删除记录？', label)
    const o = await session.observe()
    assert.equal(o.elements[0].disabled, true)
    await assert.rejects(session.act(click(o)), /ANDROID_ACTION_DENIED/)
  }
  transport.page = dialog('展开详情？', '确定')
  const original = await session.observe()
  assert.equal(original.elements[0].disabled, false)
  transport.page = dialog('确认支付？', '确定')
  await assert.rejects(session.act(click(original)), /ANDROID_ACTION_DENIED|STALE_ELEMENT/)
  assert.deepEqual(taps, [])
  await session.close()
})

test('首页搜索与登录入口共存时可观察并操作普通按钮，明确的账号登录表单仍阻断', async () => {
  const { transport, taps } = fixture()
  const session = await createAndroidSession({ ...opts(), transport })
  const field = '<node package="com.example.notes" class="android.widget.EditText" hint="搜索手机号" text="private"/>'
  const login = button.replace('查看', '登录').replace('[10,20][100,200]', '[10,300][100,400]')
  transport.page = xml(heading + field + button + login)
  const home = await session.observe()
  assert.equal(home.authRequired, false)
  assert.doesNotMatch(JSON.stringify(home), /private/)
  assert.equal(home.elements.find(el => el.name === '登录')?.disabled, true)
  await session.act(click(home))
  assert.deepEqual(taps, [[55, 110]])

  transport.page = xml(field.replace('搜索手机号', '请输入手机号') + login)
  const challenge = await session.observe()
  assert.equal(challenge.authRequired, true)
  assert.deepEqual(challenge.elements, [])
  assert.deepEqual(challenge.signals, [])
  await session.close()
})

test('列表条目变化时，标题、按钮及坐标完全相同也须重新观察', async () => {
  const { transport, taps } = fixture()
  const session = await createAndroidSession({ ...opts(), transport })
  transport.page = xml(heading + '<node package="com.example.notes"><node package="com.example.notes" text="条目 A"/>' + button + '</node>')
  const original = await session.observe()
  transport.page = transport.page.replace('条目 A', '条目 B')
  await assert.rejects(session.act(click(original)), /STALE_ELEMENT/)
  assert.deepEqual(taps, [])
  const latest = await session.observe()
  assert.deepEqual(latest.elements, original.elements)
  assert.equal(latest.title, original.title)
  await session.act(click(latest))
  assert.deepEqual(taps, [[55, 110]])
  await session.close()
})

test('观察仅用一次，重排、移动、标题变化、跨包或取消均不会落点', async () => {
  const { transport, taps } = fixture()
  const controller = new AbortController()
  const session = await createAndroidSession({ ...opts(), transport, signal: controller.signal })
  for (const changed of [xml(button + heading), xml().replace('10,20', '20,20'), xml().replace('主页', '详情')]) {
    transport.page = xml()
    const o = await session.observe()
    transport.page = changed
    await assert.rejects(session.act(click(o)), /STALE_ELEMENT/)
    await assert.rejects(session.act(click(o)), /STALE_ELEMENT/)
  }
  await session.reset()
  const o = await session.observe()
  transport.page = xml().replace(packageName, 'com.example.other')
  await assert.rejects(session.act(click(o)), /ANDROID_WRONG_APP/)
  await session.reset()
  const current = await session.observe()
  controller.abort()
  await assert.rejects(session.act(click(current)), /AbortError/)
  assert.deepEqual(taps, [])
  await session.close()
})

test('认证页不输出任何内容，普通输入值、电话、邮箱和服务凭据均隐藏', async () => {
  const { transport } = fixture()
  const session = await createAndroidSession({ ...opts(), transport })
  const field = '<node package="com.example.notes" class="android.widget.EditText" text="private" />'
  for (const content of [
    field.replace('/>', 'password="true"/>'), field.replace('private', '短信验证码'),
    field + heading.replace('主页', '登录'), field.replace('private', 'OTP'),
  ]) {
    transport.page = xml(heading + button + content)
    const o = await session.observe()
    assert.equal(o.authRequired, true)
    assert.deepEqual(o.signals, [])
    assert.deepEqual(o.elements, [])
    assert.doesNotMatch(JSON.stringify(o), /验证码|登录|OTP|private|主页|查看/)
  }
  // Use a marker that cannot occur in a randomly generated snapshot UUID.
  transport.page = xml(field + heading.replace('主页', '13800000000 sample@foo.bar token=xyz'))
  const o = await session.observe()
  assert.doesNotMatch(JSON.stringify(o), /13800000000|sample|xyz|private/)
  assert.match(o.title, /隐藏/)
  await session.close()
})

test('设备不支持串流时临时文件使用独立路径，取消后仍移除', async () => {
  const controller = new AbortController()
  const device = (await listAndroidDevices(async () => catalog))[0]
  let temp = ''
  let removed = false
  const driver = await connectAdb(device.id, packageName, controller.signal, async (args, signal) => {
    if (args[0] === 'devices') return catalog
    if (args[3] === 'dumpsys') return focus
    if (args[3] === 'uiautomator') throw new Error('ANDROID_ADB_FAILED')
    if (args[3].startsWith('umask')) {
      temp = args[3].split(' ').at(-1)!
      assert.match(temp, /^\/data\/local\/tmp\/ai-test-[\da-f-]+\.xml$/)
    } else if (args[3] === 'cat') {
      controller.abort()
      signal?.throwIfAborted()
    } else if (args[3] === 'rm') {
      assert.deepEqual(args.slice(3), ['rm', '-f', temp])
      assert.equal(signal?.aborted, false)
      removed = true
    }
    return ''
  })
  await assert.rejects(driver.dump(), /AbortError/)
  assert.equal(removed, true)
  await driver.close()
})

test('拒绝危险 XML 与非法包名，仅展示已知错误码', async () => {
  const { transport } = fixture()
  await assert.rejects(createAndroidSession({ ...opts(), packageName: 'x; rm', transport }), /ANDROID_INVALID_PACKAGE/)
  const session = await createAndroidSession({ ...opts(), transport })
  for (const bad of ['<hierarchy>', '<!DOCTYPE hierarchy>' + xml(), '<hierarchy/>']) {
    transport.page = bad
    await assert.rejects(session.observe(), /ANDROID_DUMP_FAILED/)
  }
  assert.ok(androidErrorMessage(new Error('ANDROID_ADB_FAILED')))
  assert.equal(androidErrorMessage(new Error('my-serial')), undefined)
  await session.close()
})
