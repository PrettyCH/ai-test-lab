import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { Auth } from './auth.js'
import { RequestError } from './http.js'

const sample = { username: '本地测试', password: 'fixture-only-123' }
const signedIn = { initialized: true, username: sample.username }

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, auth: new Auth(db) }
}

function request(cookie = '') {
  return { headers: { cookie } } as IncomingMessage
}

function response() {
  let header = ''
  const res = { setHeader(name: string, value: string) {
    assert.equal(name.toLowerCase(), 'set-cookie')
    header = value
  } } as unknown as ServerResponse
  return { res, header: () => header, cookie: () => header.split(';')[0] }
}

function status(code: number) {
  return (err: unknown) => err instanceof RequestError && err.status === code
}

test('首次创建后直接登录，拒绝重复初始化，数据库不存原始密码和会话令牌', async t => {
  const { auth, db } = fixture(t)
  const out = response()
  assert.deepEqual(auth.session(request()), { initialized: false })
  await assert.rejects(auth.login(sample, out.res), status(409))
  for (const invalid of [
    { ...sample, username: '  a  ' }, { ...sample, username: 'x'.repeat(41) },
    { ...sample, password: 'short' }, { ...sample, password: 'x'.repeat(129) },
    { ...sample, password: ' '.repeat(10) }, { ...sample, isAdmin: true },
  ]) await assert.rejects(auth.setup(invalid, out.res), status(400))
  assert.equal(out.header(), '')
  assert.deepEqual(await auth.setup(sample, out.res), signedIn)
  await assert.rejects(auth.setup({ ...sample, username: '另一个名字' }, out.res), status(409))
  const header = out.header()
  assert.match(header, /HttpOnly/)
  assert.match(header, /SameSite=Strict/)
  assert.match(header, /Max-Age=604800/)
  const token = out.cookie().split('=')[1]
  assert.ok(token.length >= 40)
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM auth_account').get()).includes(sample.password))
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM auth_sessions').get()).includes(token))
  const restarted = new Auth(db)
  assert.deepEqual(restarted.session(request()), { initialized: true })
  assert.deepEqual(restarted.session(request('other=1; ' + out.cookie() + '; test=2')), signedIn)
  assert.deepEqual(restarted.session(request(out.cookie() + '; ' + out.cookie())), { initialized: true })
  assert.deepEqual(restarted.session(request(out.cookie() + 'x')), { initialized: true })
})

test('并发初始化只产生一个账号和一个会话', async t => {
  const { auth, db } = fixture(t)
  const results = await Promise.allSettled([
    auth.setup(sample, response().res),
    auth.setup(sample, response().res),
    new Auth(db).setup({ ...sample, username: '第二个名字' }, response().res),
  ])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  for (const result of results) if (result.status === 'rejected') assert.ok(status(409)(result.reason))
  assert.equal(db.prepare('SELECT count(*) AS n FROM auth_account').get()?.n, 1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM auth_sessions').get()?.n, 1)
})

test('登出使当前令牌失效，另一个会话独立生效至 7 天过期', async t => {
  const { auth } = fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const first = response()
  const second = response()
  await auth.setup(sample, first.res)
  assert.deepEqual(await auth.login(sample, second.res), signedIn)
  assert.notEqual(first.cookie(), second.cookie())
  const logout = response()
  assert.deepEqual(auth.logout(request(first.cookie()), logout.res), { initialized: true })
  assert.match(logout.header(), /Max-Age=0/)
  assert.deepEqual(auth.session(request(first.cookie())), { initialized: true })
  now += 604800_000 - 1
  assert.deepEqual(auth.session(request(second.cookie())), signedIn)
  now++
  assert.deepEqual(auth.session(request(second.cookie())), { initialized: true })
})

test('连续失败限制跨初始化保留，冷却后可重新登录', async t => {
  const { db, auth } = fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  await auth.setup(sample, response().res)
  const out = response()
  const wrong = { ...sample, password: 'another-fixture' }
  await assert.rejects(auth.login({ ...sample, username: '其他账号' }, out.res), status(401))
  for (let i = 0; i < 3; i++) await assert.rejects(auth.login(wrong, out.res), status(401))
  await assert.rejects(auth.login(wrong, out.res), status(429))
  const restarted = new Auth(db)
  await assert.rejects(restarted.login(sample, out.res), status(429))
  assert.equal(out.header(), '')
  now += 60_000
  assert.deepEqual(await restarted.login(sample, out.res), signedIn)
})
