import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { RequestError } from './http.js'

const credentials = z.strictObject({
  username: z.string().trim().min(2).max(40).regex(/^[^\p{Cc}\p{Cs}]+$/u),
  password: z.string().min(8).max(128).regex(/\S/).regex(/^[^\p{Cs}]+$/u),
})
const cookieName = 'ai_test_session'
const lifetime = 7 * 24 * 60 * 60
const attempts = 5
const cooldown = 60_000

type Session = { initialized: boolean, username?: string }

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (err, key) => err ? reject(err) : resolve(key))
  })
}

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function sessionId(req: IncomingMessage) {
  const cookies = req.headers.cookie?.split(';').map(c => c.trim()).filter(c => c.startsWith(cookieName + '='))
  if (cookies?.length !== 1) return
  const token = cookies[0].slice(cookieName.length + 1)
  if (/^[a-zA-Z0-9_-]{43}$/.test(token)) return digest(token)
}

function cookie(res: ServerResponse, token: string) {
  res.setHeader('Set-Cookie', cookieName + '=' + token +
    '; Path=/api/; HttpOnly; SameSite=Strict; Max-Age=' + (token ? lifetime : 0))
}

export class Auth {
  private busy = false

  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS auth_account (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        username TEXT NOT NULL,
        salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        failures INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY NOT NULL,
        account_id INTEGER NOT NULL REFERENCES auth_account(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
    `)
    this.removeExpired()
  }

  private initialized() {
    return Boolean(this.db.prepare('SELECT 1 FROM auth_account WHERE id = 1').get())
  }

  private removeExpired() {
    this.db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(Date.now())
  }

  private issue(username: string, res: ServerResponse): Session {
    this.removeExpired()
    const token = randomBytes(32).toString('base64url')
    this.db.prepare('INSERT INTO auth_sessions(token_hash, account_id, expires_at) VALUES (?, 1, ?)')
      .run(digest(token), Date.now() + lifetime * 1000)
    cookie(res, token)
    return { initialized: true, username }
  }

  session(req: IncomingMessage): Session {
    const id = sessionId(req)
    if (id) {
      const row = this.db.prepare(`
        SELECT username FROM auth_account JOIN auth_sessions ON auth_account.id = auth_sessions.account_id
        WHERE token_hash = ? AND expires_at > ?
      `).get(id, Date.now())
      if (row) return { initialized: true, username: String(row.username) }
    }
    return { initialized: this.initialized() }
  }

  async setup(input: unknown, res: ServerResponse): Promise<Session> {
    if (this.initialized()) throw new RequestError(409, '本机账号已创建，请直接登录')
    if (this.busy) throw new RequestError(409, '正在创建本机账号，请稍后再试')
    const parsed = credentials.safeParse(input)
    if (!parsed.success) throw new RequestError(400, '用户名需为 2 至 40 个字符，密码需为 8 至 128 个字符且不能全为空格')
    this.busy = true
    try {
      const { username, password } = parsed.data
      const salt = randomBytes(16).toString('base64url')
      const hash = await derive(password, salt)
      // A second SQLite connection can also finish setup during scrypt.
      const result = this.db.prepare(`
        INSERT INTO auth_account(id, username, salt, password_hash) VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
      `).run(username, salt, hash.toString('hex'))
      if (!result.changes) throw new RequestError(409, '本机账号已创建，请直接登录')
      return this.issue(username, res)
    } finally {
      this.busy = false
    }
  }

  async login(input: unknown, res: ServerResponse): Promise<Session> {
    const row = this.db.prepare('SELECT * FROM auth_account WHERE id = 1').get()
    if (!row) throw new RequestError(409, '请先创建本机账号')
    if (this.busy) throw new RequestError(429, '正在验证，请稍后再试')
    if (Number(row.retry_at) > Date.now()) throw new RequestError(429, '登录失败次数过多，请稍后再试')
    const parsed = credentials.safeParse(input)
    if (!parsed.success) throw new RequestError(400, '请检查用户名和密码格式')
    this.busy = true
    try {
      const { username, password } = parsed.data
      const hash = await derive(password, String(row.salt))
      const expected = Buffer.from(String(row.password_hash), 'hex')
      if (expected.length !== hash.length || !timingSafeEqual(hash, expected) || row.username !== username) {
        const count = Number(row.failures) + 1
        const locked = count >= attempts
        this.db.prepare('UPDATE auth_account SET failures = ?, retry_at = ? WHERE id = 1')
          .run(locked ? 0 : count, locked ? Date.now() + cooldown : 0)
        if (locked) throw new RequestError(429, '登录失败次数过多，请 1 分钟后再试')
        throw new RequestError(401, '用户名或密码不正确')
      }
      this.db.prepare('UPDATE auth_account SET failures = 0, retry_at = 0 WHERE id = 1').run()
      return this.issue(username, res)
    } finally {
      this.busy = false
    }
  }

  logout(req: IncomingMessage, res: ServerResponse): Session {
    const id = sessionId(req)
    if (id) this.db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(id)
    cookie(res, '')
    return { initialized: this.initialized() }
  }
}
