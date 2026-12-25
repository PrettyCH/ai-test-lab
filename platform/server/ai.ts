import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { maxImageBytes } from '../../contracts/chat.js'
import { completeJson, withImage } from '../../packages/models/completion.js'
import type { ModelRouter } from './routing.js'
import type { UsageStore } from './usage.js'
import type { ChatStore } from './chat.js'
import type { ModelStore } from './models.js'
import { body, json, RequestError } from './http.js'

// A synthetic 64 x 64 solid black PNG. Never use a captured page in a probe.
const sample = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAG0lEQVR4nO3BgQAAAADDoPlT3+AEVQEAAAB8AxBAAAFGOA0dAAAAAElFTkSuQmCC'
const routeInput = z.strictObject({ scene: z.string(), modelId: z.uuid().nullable() })

// Only invoked after the same-origin and session checks in app.ts.
export async function aiRequest(req: IncomingMessage, res: ServerResponse, path: string,
  { models, chat, router, usage }: { models: ModelStore, chat: ChatStore, router: ModelRouter, usage: UsageStore },
  shutdown: AbortSignal, requireLogin: () => void) {
  const disconnected = new AbortController()
  res.once('close', () => disconnected.abort())
  const signal = AbortSignal.any([shutdown, disconnected.signal])
  const read = async () => {
    const input = await body(req, path === '/api/chat' ? 4 * Math.ceil(maxImageBytes / 3) + 32 * 1024 : undefined)
    requireLogin()
    signal.throwIfAborted()
    return input
  }
  try {
    const method = req.method
    if (path === '/api/usage' && method === 'GET') return json(res, 200, usage.report())
    if (path === '/api/routes') {
      if (method === 'PUT') {
        const input = routeInput.safeParse(await read())
        if (!input.success) throw new RequestError(400, '请指定使用场景和模型')
        models.setRoute(input.data.scene, input.data.modelId)
      }
      if (method === 'GET' || method === 'PUT') return json(res, 200, models.routes())
    }
    if (path === '/api/providers') {
      if (method === 'GET') return json(res, 200, models.providers())
      if (method === 'POST') return json(res, 201, models.createProvider(await read()))
    }
    const provider = /^\/api\/providers\/([^/]+)$/.exec(path)
    if (provider) {
      if (method === 'PUT') return json(res, 200, models.updateProvider(provider[1], await read()))
      if (method === 'DELETE') {
        models.removeProvider(provider[1])
        return json(res, 200, { removed: true })
      }
    }
    if (path === '/api/models') {
      if (method === 'GET') return json(res, 200, models.list())
      if (method === 'POST') return json(res, 201, models.create(await read()))
    }
    const model = /^\/api\/models\/([^/]+)(?:\/(default|test))?$/.exec(path)
    if (model) {
      const [, id, action] = model
      if (method === 'PUT' && !action) return json(res, 200, models.update(id, await read()))
      if (method === 'DELETE' && !action) {
        models.remove(id)
        return json(res, 200, { removed: true })
      }
      if (method === 'POST' && action) {
        await read()
        if (action === 'default') {
          models.setDefault(id)
          return json(res, 200, { updated: true })
        }
        const { config, model: selected } = router.select('test', id)
        const started = performance.now()
        const probe = 'This is a connection test. Return exactly this JSON object: {"ok":true}'
        await completeJson({ ...config, timeoutMs: 20000 }, [
          selected.capabilities.includes('vision') ? withImage(probe, sample) : { role: 'user', content: probe },
        ], signal, content => {
          let ok = false
          try { ok = JSON.parse(content)?.ok === true } catch { /* Invalid JSON reply */ }
          if (!ok) throw new RequestError(502, '服务已响应，但未返回测试要求的 JSON，请核对模型能力')
        })
        return json(res, 200, { durationMs: Math.round(performance.now() - started) })
      }
    }
    if (path === '/api/personas') {
      if (method === 'GET') return json(res, 200, chat.personas())
      if (method === 'POST') return json(res, 201, chat.savePersona(await read()))
    }
    const persona = /^\/api\/personas\/([a-f0-9-]{36})$/.exec(path)
    if (persona && method === 'DELETE') {
      chat.removePersona(persona[1])
      return json(res, 200, { removed: true })
    }
    if (path === '/api/chat') {
      if (method === 'GET') return json(res, 200, chat.list())
      if (method === 'POST') {
        const thread = await chat.send(await read(), signal)
        requireLogin()
        return json(res, 200, thread)
      }
    }
    const thread = /^\/api\/chat\/([a-f0-9-]{36})$/.exec(path)
    if (thread) {
      if (method === 'GET') return json(res, 200, chat.thread(thread[1]))
      if (method === 'DELETE') {
        chat.remove(thread[1])
        return json(res, 200, { removed: true })
      }
    }
    throw new RequestError(404, '没有该接口')
  } catch (error) {
    if (error instanceof RequestError) throw error
    if (signal.aborted) throw new RequestError(503, '请求已取消')
    // Do not propagate provider response bodies, request headers, or stack traces.
    if (error instanceof Error && error.message.startsWith('模型')) throw new RequestError(502, error.message)
    throw error
  }
}
