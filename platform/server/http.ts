import { readFile, realpath } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, sep } from 'node:path'

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

export function localRequest(req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")

  const host = req.headers.host
  const port = req.socket.localPort
  const origin = req.headers.origin
  const site = req.headers['sec-fetch-site']
  const navigation = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && req.url === '/'
  if ((host !== '127.0.0.1:' + port && host !== 'localhost:' + port)
      || (origin !== undefined && origin !== 'http://' + host)
      || (!navigation && site && site !== 'same-origin' && site !== 'none')) {
    throw new RequestError(403, '仅允许从本机工作台访问')
  }
  const raw = req.url ?? ''
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    throw new RequestError(400, '请求路径无效')
  }
  return new URL(raw, 'http://' + host)
}

export async function body(req: IncomingMessage, maxBytes = 32 * 1024): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, '需要 JSON 请求')
  }
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > maxBytes) throw new RequestError(413, '参数过长')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError(400, 'JSON 格式错误')
  }
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

// Resolve only build products in the dedicated UI directory, never run output.
export async function staticFile(res: ServerResponse, root: string, path: string, head: boolean) {
  const file = path === '/' ? 'index.html' : path.slice(1)
  const mime = contentTypes[extname(file)]
  if (!mime || !/^[\w-][\w./-]*$/.test(file) || file.includes('..')) {
    throw new RequestError(404, '没有该资源')
  }
  try {
    const base = await realpath(root)
    const full = await realpath(join(base, file))
    if (!full.startsWith(base + sep)) throw new Error()
    const bytes = await readFile(full)
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes.length })
    res.end(head ? undefined : bytes)
  } catch {
    throw new RequestError(404, '无法读取资源，请先构建工作台')
  }
}
