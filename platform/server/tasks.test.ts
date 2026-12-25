import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { RequestError } from './http.js'
import { TaskStore } from './tasks.js'

function database(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return db
}

const shop = { name: '商品', target: 'web-demo' }
const trails = { name: '野径', target: 'android-demo' }
const site = { name: '商品', target: 'web', url: 'https://example.test/', allow: ['详情'] }
const phone = {
  name: '野径', target: 'android', deviceId: 'android-test', packageName: 'com.example.test', planner: 'local',
}
const status = (code: number) => (err: unknown) => err instanceof RequestError && err.status === code

test('示例和外部目标按平台分开，重名任务独立保存，重新构造后仍可读取', t => {
  const db = database(t)
  const tasks = new TaskStore(db)
  const a = tasks.create(shop)
  const b = tasks.create(site)
  const c = tasks.create(trails)
  const d = tasks.create(phone)
  assert.notEqual(a.id, b.id)
  assert.equal(a.spec.mode, 'explore')
  assert.equal(d.spec.actor, 'rules')
  const again = new TaskStore(db)
  assert.deepEqual(again.list('web'), [b, a])
  assert.deepEqual(again.list('android'), [d, c])
})

test('同平台编辑保留标识和创建时间，拒绝跨平台更新和无效任务标识', t => {
  const tasks = new TaskStore(database(t))
  const original = tasks.create(shop)
  const changed = tasks.update(original.id, site)
  assert.equal(changed.id, original.id)
  assert.equal(changed.createdAt, original.createdAt)
  assert.equal(changed.spec.url, site.url)
  assert.throws(() => tasks.update(original.id, trails), status(400))
  assert.throws(() => tasks.update('bad', shop), status(400))
  assert.throws(() => tasks.remove('bad'), status(400))
  assert.deepEqual(tasks.list('web'), [changed])
  assert.deepEqual(tasks.list('android'), [])
  tasks.remove(original.id)
  assert.deepEqual(tasks.list('web'), [])
  assert.throws(() => tasks.remove(original.id), status(404))
  assert.throws(() => tasks.update(randomUUID(), shop), status(404))
})

test('创建和修改均校验任务约束，拒绝比价、额外凭据和不受支持的真机设置', t => {
  const tasks = new TaskStore(database(t))
  const original = tasks.create(shop)
  for (const spec of [
    { ...shop, mode: 'check' },
    { ...shop, apiKey: 'sample' },
    { ...site, url: 'https://someone:secret@example.test/' },
    { ...phone, planner: 'dynamic' },
    { ...phone, actor: 'model' },
    { ...shop, maxSteps: 0 },
  ]) {
    assert.throws(() => tasks.create(spec), status(400))
    assert.throws(() => tasks.update(original.id, spec), status(400))
  }
  assert.deepEqual(tasks.list('web'), [original])
  assert.deepEqual(tasks.list('android'), [])
})
