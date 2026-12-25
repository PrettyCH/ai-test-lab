import { randomUUID } from 'node:crypto'
import type { BrowserContext, JSHandle, Page } from 'playwright'
import { actionSchema, observationSchema, type WebSession } from '../../contracts/index.js'
import { capture } from './observe.js'

const fixtureUrl = 'https://fixture.test/'

// Only for the project's trusted synthetic HTML. Never load remote content here.
export async function createDomSession(html: string): Promise<WebSession> {
  const { JSDOM, VirtualConsole } = await import('jsdom')
  const start = () => new JSDOM(html, {
    url: fixtureUrl,
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
  })
  let dom = start()
  let snapshot: ReturnType<typeof capture> | undefined
  let closed = false
  return {
    async observe() {
      if (closed) throw new Error('SESSION_CLOSED')
      snapshot = capture(randomUUID(), dom.window.document)
      return observationSchema.parse(snapshot.observation)
    },
    async act(input) {
      const action = actionSchema.parse(input)
      if (closed) throw new Error('SESSION_CLOSED')
      if (!snapshot) throw new Error('STALE_ELEMENT')
      const element = snapshot.resolve(action)
      snapshot = undefined
      if (action.kind === 'click') element.click()
      else {
        const field = element as HTMLInputElement | HTMLTextAreaElement
        field.value = action.value!
        field.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        field.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      }
    },
    async reset() {
      if (closed) throw new Error('SESSION_CLOSED')
      snapshot = undefined
      dom.window.close()
      dom = start()
    },
    async close() {
      if (closed) return
      closed = true
      snapshot = undefined
      dom.window.close()
    },
  }
}

interface PlaywrightOptions {
  html?: string
  url?: string
  browser: 'chromium' | 'chrome' | 'firefox' | 'webkit'
  headless: boolean
  signal?: AbortSignal
}

// Route synthetic documents entirely in memory. Live targets allow same-origin
// GET only. Inspect redirects before following them, including for subresources.
async function restrictRequests(context: BrowserContext, entry: URL, html?: string) {
  await context.routeWebSocket('**/*', socket => socket.close())
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() !== 'GET' || url.origin !== entry.origin || url.username || url.password) {
      return route.abort('blockedbyclient')
    }
    if (html !== undefined) {
      return request.isNavigationRequest() && url.href === fixtureUrl
        ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
        : route.abort('blockedbyclient')
    }
    try {
      const response = await route.fetch({ maxRedirects: 0 })
      try {
        const location = response.headers().location
        if (location && new URL(location, url).origin !== entry.origin) {
          await route.abort('blockedbyclient')
        } else {
          await route.fulfill({ response })
        }
      } finally {
        await response.dispose()
      }
    } catch {
      await route.abort().catch(() => {})
    }
  })
}

export async function createPlaywrightSession(options: PlaywrightOptions): Promise<WebSession> {
  const { url, html, signal } = options
  if ((url === undefined) === (html === undefined)) throw new Error('EXPECTED_ONE_TARGET')
  const entry = new URL(url ?? fixtureUrl)
  if (!/^https?:$/.test(entry.protocol) || entry.username || entry.password) throw new Error('INVALID_TARGET')
  signal?.throwIfAborted()
  const engines = await import('playwright')
  const engine = options.browser === 'chrome' ? engines.chromium : engines[options.browser]
  const browser = await engine.launch({
    channel: options.browser === 'chrome' ? 'chrome' : undefined,
    headless: options.headless,
  })
  let page: Page
  let context: BrowserContext | undefined
  let snapshot: JSHandle<ReturnType<typeof capture>> | undefined
  let closing: Promise<void> | undefined
  const close = () => {
    signal?.removeEventListener('abort', abort)
    return closing ??= browser.close()
  }
  const abort = () => { void close().catch(() => {}) }
  signal?.addEventListener('abort', abort, { once: true })

  async function reset() {
    signal?.throwIfAborted()
    snapshot = undefined
    await context?.close()
    context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' })
    await restrictRequests(context, entry, html)
    page = await context.newPage()
    page.setDefaultTimeout(5_000)
    context.on('page', popup => { void popup.close().catch(() => {}) })
    await page.goto(entry.href, { waitUntil: 'domcontentloaded', timeout: 15_000 })
  }

  try {
    await reset()
  } catch (error) {
    await close()
    throw error
  }
  return {
    async observe() {
      signal?.throwIfAborted()
      if (new URL(page.url()).origin !== entry.origin) throw new Error('OUT_OF_SCOPE')
      await snapshot?.dispose()
      snapshot = await page.evaluateHandle(capture, randomUUID())
      return observationSchema.parse(await snapshot.evaluate(state => state.observation))
    },
    async act(input) {
      signal?.throwIfAborted()
      const action = actionSchema.parse(input)
      const current = snapshot
      if (!current) throw new Error('STALE_ELEMENT')
      snapshot = undefined
      try {
        const target = await current.evaluateHandle((state, command) => state.resolve(command), action)
        try {
          if (action.kind === 'click') await target.click()
          else await target.fill(action.value!)
        } finally {
          await target.dispose()
        }
      } catch (error) {
        if (error instanceof Error && /STALE_ELEMENT|not attached|Execution context was destroyed/.test(error.message)) {
          throw new Error('STALE_ELEMENT')
        }
        throw error
      } finally {
        await current.dispose()
      }
    },
    reset,
    close,
  }
}
