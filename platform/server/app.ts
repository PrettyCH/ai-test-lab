import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type LabStatus, runSpecSchema } from '../../contracts/lab.js'
import { supports } from '../../contracts/models.js'
import { Auth } from './auth.js'
import { aiRequest } from './ai.js'
import { ChatStore } from './chat.js'
import { body, json, localRequest, RequestError, staticFile } from './http.js'
import { ModelStore } from './models.js'
import { ModelRouter } from './routing.js'
import { UsageStore } from './usage.js'
import { RunStore } from './store.js'
import { TaskStore } from './tasks.js'

interface Options {
  outputDir?: string
  webDir?: string
  runExperiment: ConstructorParameters<typeof RunStore>[2]
  getStatus: () => Promise<Omit<LabStatus, 'modelReady'>>
}

function openWorkspace(options: Options) {
  const root = options.outputDir ?? resolve('output')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const file = join(root, 'lab.sqlite')
  closeSync(openSync(file, 'a', 0o600))
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')
    const auth = new Auth(db)
    const tasks = new TaskStore(db)
    const store = new RunStore(db, root, options.runExperiment)
    const models = new ModelStore(db, root)
    const usage = new UsageStore(db)
    const router = new ModelRouter(models, usage)
    const chat = new ChatStore(db, router, store)
    return { db, auth, tasks, store, models, chat, router, usage }
  } catch (error) {
    db.close()
    throw error
  }
}

export function createLabServer(options: Options) {
  const webDir = options.webDir ?? resolve('dist/client')
  let workspace: ReturnType<typeof openWorkspace>
  let closing = false
  const stop = new AbortController()

  async function dispatch(req: IncomingMessage, res: ServerResponse) {
    const { pathname, searchParams } = localRequest(req, res)
    if (closing) throw new RequestError(503, '工作台正在关闭')
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new RequestError(405, '仅支持 GET 或 HEAD')
      return staticFile(res, webDir, pathname, req.method === 'HEAD')
    }
    const { auth, tasks, store, models, router } = workspace
    if (pathname === '/api/auth/session' && req.method === 'GET') return json(res, 200, auth.session(req))
    if (req.method === 'POST') {
      if (pathname === '/api/auth/setup') return json(res, 201, await auth.setup(await body(req), res))
      if (pathname === '/api/auth/login') return json(res, 200, await auth.login(await body(req), res))
      if (pathname === '/api/auth/logout') {
        await body(req)
        return json(res, 200, auth.logout(req, res))
      }
    }
    function requireLogin() {
      if (!auth.session(req).username) throw new RequestError(401, '请登录工作台')
    }
    requireLogin()
    if (/^\/api\/(providers|models|routes|usage|chat|personas)(\/|$)/.test(pathname)) {
      return aiRequest(req, res, pathname, workspace, stop.signal, requireLogin)
    }
    if (pathname === '/api/tasks') {
      if (req.method === 'GET') {
        const platform = searchParams.get('platform')
        if (platform !== 'web' && platform !== 'android') throw new RequestError(400, '请选择 Web 或 Android')
        return json(res, 200, tasks.list(platform))
      }
      if (req.method === 'POST') return json(res, 201, tasks.create(await body(req)))
    }
    const taskId = /^\/api\/tasks\/([^/]+)$/.exec(pathname)?.[1]
    if (taskId && req.method === 'PUT') return json(res, 200, tasks.update(taskId, await body(req)))
    if (taskId && req.method === 'DELETE') {
      tasks.remove(taskId)
      return json(res, 200, { removed: true })
    }
    if (pathname === '/api/status' && req.method === 'GET') {
      return json(res, 200, { ...await options.getStatus(), modelReady: models.list().some(model => supports(model, 'actor')) })
    }
    if (pathname === '/api/runs') {
      if (req.method === 'GET') return json(res, 200, store.list())
      if (req.method === 'POST') {
        const spec = runSpecSchema.safeParse(await body(req))
        if (!spec.success) {
          const issue = spec.error.issues[0]
          const message = issue.code === 'custom' ? issue.message : '请检查任务参数 ' + issue.path.join('.')
          throw new RequestError(400, message.trim())
        }
        if (spec.data.target === 'android') {
          const status = await options.getStatus()
          if (!status.devices.some(d => d.id === spec.data.deviceId && d.state === 'device')) {
            throw new RequestError(409, '设备未连接或未授权，请刷新设备列表')
          }
        }
        if (closing) throw new RequestError(503, '工作台正在关闭')
        requireLogin()
        if (spec.data.actor === 'model') {
          const { model, config } = router.select('actor', spec.data.modelId)
          return json(res, 202, store.start({ ...spec.data, modelId: model.id }, config))
        }
        return json(res, 202, store.start(spec.data))
      }
    }
    const match = /^\/api\/runs\/([a-f0-9-]{36})(\/cancel|\/result)?$/.exec(pathname)
    if (match && match[2] === '/result' && req.method === 'GET') {
      return json(res, 200, store.result(match[1]))
    }
    if (match && req.method === 'GET' && !match[2]) {
      const cursor = searchParams.get('after') ?? '0'
      if (!/^\d{1,9}$/.test(cursor)) throw new RequestError(400, '事件序号无效')
      return json(res, 200, store.detail(match[1], Number(cursor)))
    }
    if (match && match[2] === '/cancel' && req.method === 'POST') {
      const data = await body(req)
      if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length) {
        throw new RequestError(400, '取消请求需要空对象')
      }
      return json(res, 202, store.cancel(match[1]))
    }
    throw new RequestError(404, '没有该接口')
  }

  const server = createServer((req, res) => {
    void dispatch(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return res.end()
      if (error instanceof RequestError) return json(res, error.status, { error: error.message })
      json(res, 500, { error: '本地工作台处理失败，请检查运行目录或服务配置' })
    })
  })

  // Recover interrupted runs only after acquiring the listening port.
  server.once('listening', () => { workspace = openWorkspace(options) })

  async function shutdown() {
    if (closing) return
    closing = true
    stop.abort()
    const stopped = new Promise<void>(done => server.close(() => done()))
    await workspace?.store.shutdown()
    await stopped
    workspace?.db.close()
  }
  return { server, shutdown }
}
