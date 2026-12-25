import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { type RunDetail, type RunSummary, runSpecSchema } from '../../contracts/lab.js'
import { runExperiment } from '../../packages/lab/index.js'
import { createLabServer } from './app.js'

type Runner = Parameters<typeof createLabServer>[0]['runExperiment']
const synthetic: Runner = (spec, options) => {
  assert.ok(spec.target.endsWith('-demo') && spec.actor === 'rules')
  return runExperiment(spec, options)
}

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'lab-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const webDir = join(root, 'web')
  const outputDir = join(root, 'output')
  mkdirSync(webDir)
  mkdirSync(outputDir)
  writeFileSync(join(webDir, 'index.html'), '<h1>测试工作台</h1>')
  return { webDir, outputDir }
}

async function serve(t: TestContext, dirs: ReturnType<typeof workspace>, runExperiment = synthetic) {
  const { server, shutdown } = createLabServer({
    ...dirs, runExperiment, getStatus: async () => ({ modelReady: false, devices: [] }),
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { if (server.listening) await shutdown() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port
  const runs = base + '/api/runs'
  const credentials = { username: '测试用户', password: 'temporary-pass-for-tests' }
  const auth = (action: string, data: unknown = credentials, cookie = '') => fetch(base + '/api/auth/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json', origin: base, cookie }, body: JSON.stringify(data),
  })
  const state = await (await fetch(base + '/api/auth/session')).json() as { initialized: boolean }
  const login = await auth(state.initialized ? 'login' : 'setup')
  assert.equal(login.status, state.initialized ? 200 : 201)
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const authorized = (path: string, method = 'GET', data?: unknown) => fetch(path, {
    method, headers: { cookie, origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  })
  const post = (data: unknown, path = '', origin = base) => fetch(runs + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', origin, cookie }, body: JSON.stringify(data),
  })
  const get = async (id: string, after = 0): Promise<RunDetail> => {
    const response = await authorized(runs + '/' + id + '?after=' + after)
    assert.equal(response.status, 200)
    return response.json() as Promise<RunDetail>
  }
  const finish = async (id: string) => {
    const deadline = Date.now() + 30_000
    let cursor = 0
    while (Date.now() < deadline) {
      const detail = await get(id, cursor)
      if (detail.run.status !== 'running') return cursor ? get(id) : detail
      cursor += detail.events.length
      await wait(50)
    }
    throw new Error('运行未及时结束')
  }
  return { base, runs, get, post, finish, shutdown, authorized, auth, cookie, credentials }
}

test('合成比价的失败断言独立于流程完成，重启后仅恢复工作台记录', async t => {
  const dirs = workspace(t)
  const lab = await serve(t, dirs)
  const response = await lab.post({ target: 'web-demo', name: '价格', mode: 'check', scenario: 'mismatch' })
  assert.equal(response.status, 202)
  const { id } = await response.json() as RunSummary
  const { run, events, result } = await lab.finish(id)
  assert.equal(run.status, 'completed')
  assert.equal(run.assertion, 'failed')
  assert.equal(run.steps, 4)
  assert.equal(result?.artifactStatus, 'complete')
  assert.equal(result?.price?.actual, 32900)
  assert.equal(events.at(-1)?.type, 'finish')
  assert.deepEqual((await lab.get(id, 2)).events, events.slice(2))
  assert.deepEqual((await lab.get(id, events.length)).events, [])
  await lab.shutdown()
  // A separate CLI output, invalid manifest and interrupted run must be independent.
  const cli = join(dirs.outputDir, randomUUID())
  mkdirSync(cli)
  writeFileSync(join(cli, 'result.json'), '{}')
  const damaged = join(dirs.outputDir, randomUUID())
  mkdirSync(damaged)
  writeFileSync(join(damaged, 'lab.json'), '{')
  const lost = randomUUID()
  mkdirSync(join(dirs.outputDir, lost))
  writeFileSync(join(dirs.outputDir, lost, 'lab.json'), JSON.stringify({
    id: lost, createdAt: '2020-01-01T00:00:00.000Z', spec: run.spec,
  }))
  const restored = await serve(t, dirs)
  assert.deepEqual((await restored.get(id)).result, result)
  assert.deepEqual((await restored.get(id)).events, events)
  const rows = await (await restored.authorized(restored.runs)).json() as RunSummary[]
  assert.deepEqual(rows.map(r => [r.id, r.status]), [[id, 'completed'], [lost, 'error']])
})

test('单运行槽在取消期间保持独占，收尾后可提交新任务', async t => {
  const dirs = workspace(t)
  const lab = await serve(t, dirs)
  const spec = { name: '等待', target: 'web-demo', settleMs: 3000 }
  const { id } = await (await lab.post(spec)).json() as RunSummary
  assert.equal((await lab.post(spec)).status, 409)
  const live = await lab.get(id)
  assert.equal(live.run.status, 'running')
  assert.equal(live.events[0]?.type, 'start')
  assert.equal((await lab.post({}, '/' + id + '/cancel')).status, 202)
  const { result, run } = await lab.finish(id)
  assert.equal(result?.executionStatus, 'cancelled')
  assert.equal(run.status, 'cancelled')
  assert.equal((await lab.post({}, '/' + id + '/cancel')).status, 409)
  const next = await lab.post({ ...spec, settleMs: 0 })
  assert.equal(next.status, 202)
  const detail = await lab.finish(((await next.json()) as RunSummary).id)
  assert.equal(detail.run.status, 'completed')
  assert.equal(detail.run.assertion, 'not_applicable')
  assert.ok(detail.run.observed > 0 && detail.run.observed < detail.run.discovered)
  await lab.shutdown()
  const restored = await serve(t, dirs)
  assert.equal((await restored.get(id)).run.status, 'cancelled')
})

test('无设备时可以从 API 探索 Android 样例，保留需要人工验证的结果', async t => {
  const lab = await serve(t, workspace(t))
  const res = await lab.post({ name: 'Android 探索', target: 'android-demo', maxSteps: 32 })
  assert.equal(res.status, 202)
  const { run, result, events } = await lab.finish(((await res.json()) as RunSummary).id)
  assert.equal(events[0]?.data.target, 'android-demo')
  assert.equal(run.status, 'completed')
  assert.equal(result?.artifactStatus, 'complete')
  assert.equal(result?.goalStatus, 'partial')
  assert.ok(result.features.some(f => f.status === 'auth_required'))
  assert.equal(run.discovered, result.features.length)
  assert.equal(run.observed, result.features.filter(f => f.status === 'observed').length)
})

test('安全关闭时取消正在等待的动作，执行器抛错不暴露原始错误', async t => {
  const dirs = workspace(t)
  const lab = await serve(t, dirs)
  const spec = { name: '重启', target: 'web-demo', settleMs: 3000 }
  const { id } = await (await lab.post(spec)).json() as RunSummary
  await lab.shutdown()
  const failed = await serve(t, dirs, async () => { throw new Error('secret') })
  assert.equal((await failed.get(id)).run.status, 'cancelled')
  const malformed = await (await failed.post(spec)).json() as RunSummary
  const detail = await failed.finish(malformed.id)
  assert.equal(detail.result?.executionStatus, 'error')
  assert.equal(detail.result?.artifactStatus, 'incomplete')
  assert.doesNotMatch(JSON.stringify(detail), /secret/)
  assert.ok(!existsSync(join(dirs.outputDir, malformed.id)))
})

test('来源检查、静态路径边界和请求契约拒绝非法输入', async t => {
  const dirs = workspace(t)
  const { post, runs, base, authorized, cookie } = await serve(t, dirs)
  assert.match(await (await fetch(base)).text(), /测试工作台/)
  assert.equal((await authorized(base + '/api/status')).status, 200)
  assert.equal((await authorized(base + '/api/runs/' + randomUUID())).status, 404)
  assert.equal((await authorized(base + '/api/runs/' + randomUUID() + '?after=-1')).status, 400)
  const privateFile = join(dirs.outputDir, 'secret.js')
  writeFileSync(privateFile, 'xxx')
  symlinkSync(privateFile, join(dirs.webDir, 'link.js'))
  assert.equal((await fetch(base + '/link.js')).status, 404)
  const badHost = await new Promise<number | undefined>((done, fail) => {
    request(runs, { headers: { host: 'foreign.test' } }, response => {
      response.resume()
      done(response.statusCode)
    }).on('error', fail).end()
  })
  assert.equal(badHost, 403)
  const spec = { name: '任务', target: 'web-demo' }
  assert.equal((await post(spec, '', 'https://foreign.example')).status, 403)
  assert.equal((await fetch(runs, { method: 'POST', headers: { cookie }, body: JSON.stringify(spec) })).status, 415)
  assert.equal((await post({ ...spec, name: 'x'.repeat(40000) })).status, 413)
  assert.equal((await post({ ...spec, apiKey: 'secret' })).status, 400)
  assert.equal((await post({ ...spec, actor: 'model' })).status, 409)
  assert.equal((await post({ ...spec, target: 'web' })).status, 400)
  assert.equal((await post({ ...spec, target: 'web', url: 'http://user:pass@test.invalid/' })).status, 400)
  assert.equal((await post({ ...spec, target: 'android' })).status, 400)
  const android = runSpecSchema.parse({
    name: 'Android', target: 'android', planner: 'local', packageName: 'com.example', deviceId: 'd1',
  })
  assert.equal((await post(android)).status, 409)
  assert.deepEqual(await (await authorized(runs)).json(), [])
})

test('匿名访问不能操作任务、设备或轨迹，退出后旧会话无效，二次初始化被拒绝', async t => {
  const lab = await serve(t, workspace(t))
  const { base, auth, credentials, cookie } = lab
  const root = base + '/api/'
  const anon = async (path: string, method = 'GET') => fetch(root + path, {
    method, headers: { origin: base, 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : '{}',
  })
  for (const path of ['status', 'runs', 'tasks?platform=web', 'runs/' + randomUUID()]) {
    assert.equal((await anon(path)).status, 401)
  }
  for (const path of ['tasks', 'runs', 'runs/' + randomUUID() + '/cancel']) {
    assert.equal((await anon(path, 'POST')).status, 401)
  }
  assert.equal((await anon('tasks/' + randomUUID(), 'PUT')).status, 401)
  assert.equal((await anon('tasks/' + randomUUID(), 'DELETE')).status, 401)
  assert.deepEqual(await (await anon('auth/session')).json(), { initialized: true })
  assert.equal((await auth('setup')).status, 409)
  assert.equal((await auth('logout', {}, cookie)).status, 200)
  assert.equal((await lab.authorized(lab.runs)).status, 401)
  assert.equal((await auth('login', { ...credentials, password: 'wrong-password' })).status, 401)
  const login = await auth('login')
  assert.equal(login.status, 200)
  assert.notEqual(login.headers.get('set-cookie')?.split(';')[0], cookie)
  assert.deepEqual(await login.json(), { initialized: true, username: credentials.username })
})

test('工作台重启后保留登录会话和独立的两端任务，修改或删除配置不改变历史运行', async t => {
  const dirs = workspace(t)
  const lab = await serve(t, dirs)
  const tasks = lab.base + '/api/tasks'
  const record = await lab.authorized(tasks, 'POST', { target: 'web-demo', name: '选物' })
  assert.equal(record.status, 201)
  const web = await record.json() as { id: string, spec: RunSummary['spec'] }
  const saved = await lab.authorized(tasks, 'POST', { target: 'android-demo', name: '野径' })
  assert.equal(saved.status, 201)
  const run = await (await lab.post(web.spec)).json() as RunSummary
  await lab.finish(run.id)
  assert.ok(existsSync(join(dirs.outputDir, 'lab.sqlite')))
  assert.ok(!existsSync(join(dirs.outputDir, run.id)))
  assert.equal((await lab.authorized(tasks + '/' + web.id, 'PUT', { ...web.spec, name: '选物 2' })).status, 200)
  await lab.shutdown()
  const restored = await serve(t, dirs)
  const path = restored.base + '/api/tasks'
  const webList = await fetch(path + '?platform=web', { headers: { cookie: lab.cookie } })
  assert.equal(webList.status, 200)
  const names = async (res: Response) => (await res.json() as RunSummary[]).map(r => r.spec.name)
  assert.deepEqual(await names(webList), ['选物 2'])
  assert.deepEqual(await names(await restored.authorized(path + '?platform=android')), ['野径'])
  assert.equal((await restored.authorized(path + '/' + web.id, 'DELETE')).status, 200)
  assert.deepEqual(await names(await restored.authorized(path + '?platform=web')), [])
  assert.equal((await restored.get(run.id)).run.spec.name, '选物')
})
