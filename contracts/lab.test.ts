import assert from 'node:assert/strict'
import test from 'node:test'
import { runSpecSchema } from './lab.js'

const shop = { name: '商店', target: 'web-demo' }
const trails = { name: '野径', target: 'android-demo' }
const web = { name: '站点', target: 'web', url: 'https://example.test/catalog' }
const phone = {
  name: '手机', target: 'android', deviceId: 'android-test', packageName: 'com.example.fieldnotes', planner: 'local',
}

function reject(spec: object) {
  assert.equal(runSpecSchema.safeParse(spec).success, false, JSON.stringify(spec))
}

test('四种任务沿用探索、规则和空白名单默认值，拒绝未声明的运行参数', () => {
  for (const input of [shop, trails, web, phone]) {
    const spec = runSpecSchema.parse(input)
    assert.equal(spec.target, input.target)
    assert.equal(spec.mode, 'explore')
    assert.equal(spec.actor, 'rules')
    assert.deepEqual(spec.allow, [])
    reject({ ...input, apiKey: 'fixture' })
    reject({ ...input, name: '  ' })
    reject({ ...input, maxSteps: 0 })
  }
  reject({ ...trails, target: 'ios' })
})

test('白名单只用于外部目标，场景和显式比价仅用于 Web 商店，模型不可替代比价工作流', () => {
  for (const input of [shop, trails]) {
    reject({ ...input, allow: ['筛选'] })
    assert.ok(runSpecSchema.safeParse({ ...input, actor: 'model' }).success)
  }
  for (const input of [web, phone]) {
    assert.deepEqual(runSpecSchema.parse({ ...input, allow: ['筛选'] }).allow, ['筛选'])
  }
  for (const input of [trails, web, phone]) {
    reject({ ...input, mode: 'check' })
    reject({ ...input, scenario: 'noisy' })
  }
  assert.ok(runSpecSchema.safeParse({ ...shop, mode: 'check', scenario: 'mismatch' }).success)
  reject({ ...shop, mode: 'check', actor: 'model' })
})

test('外部 Web 要求 HTTP(S) 地址，拒绝凭据、查询参数和片段，其他目标不接收地址', () => {
  for (const url of [undefined, 'bad url', 'file:///index.html', 'https://user:pass@example.test/',
    web.url + '?token=fixture', web.url + '#section']) {
    reject({ ...web, url })
  }
  for (const input of [shop, trails, phone]) reject({ ...input, url: web.url })
  for (const browser of ['chrome', 'chromium', 'firefox', 'webkit']) {
    assert.equal(runSpecSchema.parse({ ...web, url: 'http://localhost:8080/', browser }).browser, browser)
  }
})

test('Android 真机要求设备和包名，仅允许本地分支与规则执行', () => {
  for (const input of [shop, trails, web]) {
    reject({ ...input, deviceId: phone.deviceId })
    reject({ ...input, packageName: phone.packageName })
  }
  for (const deviceId of [undefined, '', 'abc/def']) reject({ ...phone, deviceId })
  for (const packageName of [undefined, 'com', 'com..app', 'example.app/Activity']) reject({ ...phone, packageName })
  reject({ ...phone, planner: 'dynamic' })
  reject({ ...phone, actor: 'model' })
})
