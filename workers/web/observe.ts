import type { Action, Observation, Signal, UIElement } from '../../contracts/index.js'

// Also sent to Playwright via evaluateHandle. Keep this function self-contained;
// only the observation crosses the boundary. Nodes and raw hrefs stay in the page.
export function capture(id: string, doc: Document = document) {
  const win = doc.defaultView!
  const sourceUrl = doc.URL
  const nodes = new Map<string, () => HTMLElement>()
  const elements: UIElement[] = []
  const signals: Signal[] = []
  const control = 'button,a[href],input,textarea,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=textbox]'
  const signal = 'h1,h2,h3,dialog,[role=heading],[role=dialog],[role=status],[role=alert],[role=region]'
  let truncated = false

  const dom = {
    visible(node: HTMLElement) {
      if (node.closest('[hidden],[inert],[aria-hidden=true],dialog:not([open])')) return false
      for (let el: HTMLElement | null = node; el; el = el.parentElement) {
        const style = win.getComputedStyle(el)
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
      }
      return true
    },
    text(value?: string | null) {
      return (value ?? '').replace(/\s+/g, ' ').trim()
    },
    content(el: HTMLElement) {
      // jsdom has no innerText. Match the browser's visible-text behavior
      // without leaking hidden controls, form values or script contents.
      const walker = doc.createTreeWalker(el, win.NodeFilter.SHOW_TEXT)
      let text = ''
      while (walker.nextNode() && text.length <= 480) {
        const parent = walker.currentNode.parentElement
        if (!parent || parent.closest('script,style,textarea,[contenteditable=true],[role=textbox]')) continue
        if (parent === el || dom.visible(parent)) text += ' ' + walker.currentNode.textContent
      }
      return dom.text(text)
    },
    url(url: URL | Location) {
      return url.origin + url.pathname + (/[?&=]/.test(url.hash) ? '' : url.hash)
    },
    label(el: HTMLElement) {
      const aria = el.getAttribute('aria-labelledby')?.split(/\s+/).map(k => doc.getElementById(k)?.textContent).join(' ')
      const field = el instanceof win.HTMLInputElement || el instanceof win.HTMLTextAreaElement
      const label = field && el.labels?.[0]?.textContent
      const text = field ? (['submit', 'button'].includes(el.type) ? el.value : el.placeholder) : dom.content(el)
      return dom.text(aria || el.getAttribute('aria-label') || label || text || el.title)
    },
    secret(el: HTMLElement) {
      if (el.matches('input[type=button],input[type=submit],input[type=reset],input[type=hidden]')) return false
      const props = [el.id, el.getAttribute('name'), el.getAttribute('autocomplete'), dom.label(el)].join(' ')
      return el.matches('input[type=password]') || /password|one-time-code|验证码|密码|校验码|(?:^|\W|_)otp(?:$|\W|_)|(?:sms|verification).?code|captcha/i.test(props)
    },
    authRequired() {
      for (const field of doc.querySelectorAll<HTMLElement>('input:not([type=hidden]),textarea,[role=textbox]')) {
        if (dom.secret(field) && dom.visible(field)) return true
      }
      return false
    },
    row(el: HTMLElement) {
      const owner = el.closest<HTMLElement>('[data-sku],[data-id],[data-product-id],tr,li,[role=row],[role=listitem]')
      return owner && JSON.stringify([owner.id, owner.dataset.sku, owner.dataset.id, owner.dataset.productId, dom.content(owner)])
    },
    describe(el: HTMLElement, elementId: string): UIElement {
      const type = el.getAttribute('type')
      const role = el.getAttribute('role') ?? ''
      const name = dom.label(el)
      const item: UIElement = {
        id: elementId,
        role: /^(tab|link|checkbox|radio|switch|textbox|button)$/.test(role) ? role as UIElement['role']
          : el.matches('a[href]') ? 'link'
          : type === 'checkbox' || type === 'radio' ? type
          : el.matches('input:not([type=submit],[type=button]),textarea') ? 'textbox' : 'button',
        name: name.slice(0, 160),
        disabled: name.length > 160 || el.matches(':disabled,[readonly]') || !!el.closest('[aria-disabled=true]'),
      }
      for (const prop of ['expanded', 'pressed', 'selected', 'checked'] as const) {
        const value = el.getAttribute('aria-' + prop)
        if (value === 'false' || value === 'true') item[prop] = value === 'true'
      }
      if (el instanceof win.HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) item.checked = el.checked
      if (el.hasAttribute('aria-controls')) item.controls = el.getAttribute('aria-controls')!.slice(0, 160)
      if (el instanceof win.HTMLAnchorElement) {
        const url = URL.parse(el.href, doc.baseURI)
        if (!url || !/^https?:$/.test(url.protocol) || url.origin !== doc.location.origin ||
            url.username || url.password || el.hasAttribute('download') ||
            (el.target && el.target !== '_self')) item.disabled = true
        else item.href = dom.url(url)
      }
      return item
    },
  }

  // Detect login challenges independently of the public control limit. Nothing
  // in the challenge DOM goes into the trace or into a model request.
  if (dom.authRequired()) {
    const observation: Observation = {
      id, url: doc.location.origin, title: '身份验证', elements: [], signals: [],
      authRequired: true, truncated: false,
    }
    return { observation, resolve(_action: Action): HTMLElement { throw new Error('AUTH_REQUIRED') } }
  }

  for (const el of doc.querySelectorAll<HTMLElement>(control + ',' + signal)) {
    if (!(el instanceof win.HTMLElement) || el.matches('input[type=hidden],input[type=file],input[type=reset]')) continue
    if (el.matches(signal)) {
      if (signals.length >= 32) { truncated = true; continue }
      if (!dom.visible(el)) continue
      const role = el.getAttribute('role') || (el.tagName === 'DIALOG' ? 'dialog' : 'heading')
      if (!/^(dialog|heading|status|alert|region)$/.test(role)) continue
      const text = dom.content(el)
      if (!text) continue
      if (text.length > 480) truncated = true
      signals.push({ role: role as Signal['role'], text: text.slice(0, 480) })
      continue
    }
    if (elements.length >= 80) { truncated = true; continue }
    if (!dom.visible(el)) continue
    const item = dom.describe(el, 'e' + (elements.length + 1))
    const parent = el.parentElement
    const previous = el.previousElementSibling
    const href = el.getAttribute('href')
    const row = dom.row(el)
    const signature = JSON.stringify(item)
    nodes.set(item.id, () => {
      if (!el.isConnected || el.parentElement !== parent || el.previousElementSibling !== previous ||
          el.getAttribute('href') !== href || !dom.visible(el) || dom.authRequired() || row !== dom.row(el) ||
          JSON.stringify(dom.describe(el, item.id)) !== signature) throw new Error('STALE_ELEMENT')
      if (item.disabled) throw new Error('DISABLED_ELEMENT')
      return el
    })
    elements.push(item)
  }
  const observation: Observation = {
    id, url: dom.url(doc.location), title: dom.text(doc.title).slice(0, 160),
    elements, signals, authRequired: false, truncated,
  }
  return {
    observation,
    resolve(action: Action) {
      const lookup = nodes.get(action.elementId)
      if (!lookup || action.observationId !== id || doc.URL !== sourceUrl) throw new Error('STALE_ELEMENT')
      const el = lookup()
      if (action.kind === 'fill' && !el.matches('input:not([type]),input[type=text],input[type=search],textarea')) {
        throw new Error('UNSUPPORTED_INPUT')
      }
      return el
    },
  }
}
