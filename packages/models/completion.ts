import { z } from 'zod'
import type { ModelConfig, UsageStat } from '../../contracts/models.js'

const completion = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string().max(16384) }),
    finish_reason: z.literal('stop').optional()
  })).length(1),
})

export function endpointUrl(value: string) {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('模型端点必须是完整的 URL')
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))) {
    throw new Error('仅支持 HTTPS 或本机 HTTP 模型端点，禁止在地址中携带凭据或查询参数')
  }
  return url
}

const tokenCounts = z.object({
  prompt_tokens: z.int().nonnegative(),
  completion_tokens: z.int().nonnegative(),
})

export type Message = { role: 'system' | 'user' | 'assistant', content: string } | {
  role: 'user', content: [{ type: 'text', text: string }, { type: 'image_url', image_url: { url: string } }]
}

export function withImage(text: string, image: string): Message {
  return { role: 'user', content: [
    { type: 'text', text }, { type: 'image_url', image_url: { url: image } },
  ] }
}

// The CLI actor and the workbench share a single attempt, including error handling.
// Record provider usage even when a syntactically valid reply fails task validation.
export async function completeJson<T>(
  { endpoint, model, apiKey, timeoutMs = 60000, onUsage }: ModelConfig,
  messages: Message[],
  signal: AbortSignal,
  decode: (content: string, usage: z.infer<typeof tokenCounts> | undefined) => T,
): Promise<T> {
  signal.throwIfAborted()
  const url = endpointUrl(endpoint)
  const timeout = AbortSignal.timeout(timeoutMs)
  const started = performance.now()
  const stat: UsageStat = { durationMs: 0, success: false }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey
  try {
    let response: Response
    let data: unknown
    try {
      response = await fetch(url, {
        method: 'POST', headers, redirect: 'error',
        signal: AbortSignal.any([signal, timeout]),
        body: JSON.stringify({ model, messages, response_format: { type: 'json_object' } })
      })
      if (response.ok) data = await response.json()
      else await response.body?.cancel()
    } catch {
      signal.throwIfAborted()
      if (timeout.aborted) throw new Error('模型请求超时')
      throw new Error('模型请求失败或响应无法解析')
    }
    if (!response.ok) throw new Error(`模型请求失败 HTTP ${response.status}`)
    const usage = tokenCounts.safeParse((data as { usage?: unknown } | null)?.usage).data
    if (usage) {
      stat.inputTokens = usage.prompt_tokens
      stat.outputTokens = usage.completion_tokens
    }
    const result = completion.safeParse(data)
    if (!result.success) throw new Error('模型响应格式错误或未正常结束')
    const content = result.data.choices[0].message.content
    if (apiKey && content.includes(apiKey)) throw new Error('模型响应包含凭据信息，已阻止保存')
    const value = decode(content, usage)
    stat.success = true
    return value
  } finally {
    stat.durationMs = Math.round(performance.now() - started)
    onUsage?.(stat)
  }
}
