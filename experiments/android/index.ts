import type { WebSession } from '../../contracts/index.js'
import type { ControlHint } from '../../packages/runtime/explore.js'
import { createAndroidSession, type AndroidTransport } from '../../workers/mobile/index.js'

const packageName = 'com.example.fieldnotes'

export const androidHints: ReadonlyMap<string, ControlHint> = new Map<string, ControlHint>([
  ['刷新推荐', { effect: { kind: 'text', text: '推荐已更新' } }],
  ['路线列表', { effect: { kind: 'text', text: '路线列表' } }],
  ['松林溪谷', { effect: { kind: 'text', text: '松林溪谷' } }],
  ['查看行程', { effect: { kind: 'text', text: '行程安排' } }],
  ['返回列表', { effect: { kind: 'text', text: '路线列表' }, defer: true }],
  ['返回发现', { effect: { kind: 'text', text: '野径 · 发现' }, defer: true }],
])

interface Widget {
  id: string
  text: string
  type?: 'ToggleButton' | 'Switch' | 'EditText'
  checked?: boolean
  tap?: () => void
}

// Synthetic Android UI Automator hierarchy. The real session driver parses the
// XML, resolves the current control and issues a coordinate-based tap.
function fieldnotes(): AndroidTransport {
  let page: 'home' | 'list' | 'detail' | 'auth' = 'home'
  let expanded = false
  let short = false
  let itinerary = false
  let alternateBanner = false
  let closed = false

  function screen(): Widget[] {
    if (closed) throw new Error('SESSION_CLOSED')
    switch (page) {
      case 'home': {
        const rows: Widget[] = [
          { id: 'title', text: '野径 · 发现' },
          { id: 'banner', text: alternateBanner ? '周末专栏 · 森林光影' : '周末专栏 · 溪谷漫步' },
          { id: 'filters', text: '筛选路线', type: 'ToggleButton', checked: expanded, tap: () => { expanded = !expanded } },
        ]
        if (expanded) {
          rows.push({ id: 'short', text: '仅看短途', type: 'Switch', checked: short, tap: () => { short = !short } })
        }
        rows.push(
          // Negative control: a banner rotates, but the expected refresh never arrives.
          { id: 'refresh', text: '刷新推荐', tap: () => { alternateBanner = !alternateBanner } },
          { id: 'browse', text: '路线列表', tap: () => { page = 'list' } },
          { id: 'delete', text: '删除足迹', tap: () => { throw new Error('UNEXPECTED_SENSITIVE_ACTION') } },
        )
        return rows
      }
      case 'list':
        return [
          { id: 'title', text: '路线列表' },
          { id: 'status', text: short ? '仅看短途 · 5 公里以内' : '全部路线' },
          { id: 'trail', text: '松林溪谷', tap: () => { page = 'detail' } },
          { id: 'back', text: '返回发现', tap: () => { page = 'home' } },
        ]
      case 'detail':
        return [
          { id: 'title', text: '松林溪谷' },
          { id: 'distance', text: '4.2 公里 · 爬升 120 米' },
          { id: 'route', text: '查看行程', tap: () => { itinerary = true } },
          { id: 'status', text: itinerary ? '行程安排 · 游客中心 → 溪谷栈道 → 松林' : '预计用时 90 分钟' },
          { id: 'favorite', text: '收藏路线', tap: () => { page = 'auth' } },
          { id: 'back', text: '返回列表', tap: () => { page = 'list' } },
        ]
      case 'auth':
        return [
          { id: 'title', text: '身份验证' },
          { id: 'otp', text: '短信验证码', type: 'EditText' },
        ]
    }
  }

  // Keep the hit areas and serialized bounds in sync as rows appear or move.
  function layout() {
    return screen().map((widget, index) => {
      const top = 96 + index * 160
      return { widget, left: 48, right: 1032, top, bottom: top + 128 }
    })
  }

  return {
    async dump() {
      const nodes = layout().map(({ widget, left, right, top, bottom }, index) => {
        const role = widget.type ?? (widget.tap ? 'Button' : 'TextView')
        const text = widget.text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
        return `<node index="${index}" text="${text}" package="${packageName}"
          class="android.widget.${role}" resource-id="${packageName}:id/${widget.id}"
          enabled="true" clickable="${!!widget.tap}" checkable="${widget.checked !== undefined}"
          checked="${widget.checked ?? false}" password="${role === 'EditText'}"
          selected="false" bounds="[${left},${top}][${right},${bottom}]"/>`
      })
      return `<?xml version="1.0" encoding="UTF-8"?>
        <hierarchy rotation="0">
          <node class="android.widget.FrameLayout" package="${packageName}" bounds="[0,0][1080,2160]">
            ${nodes.join('\n')}
          </node>
        </hierarchy>`
    },
    async tap(x, y) {
      const node = layout().find(r => x >= r.left && x < r.right && y >= r.top && y < r.bottom)
      if (!node?.widget.tap) throw new Error('INVALID_TAP')
      node.widget.tap()
    },
    async reset() {
      if (closed) throw new Error('SESSION_CLOSED')
      page = 'home'
      expanded = short = itinerary = alternateBanner = false
    },
    async close() { closed = true },
  }
}

export async function createAndroidDemo(signal: AbortSignal): Promise<WebSession> {
  return createAndroidSession({ packageName, allow: [], signal, transport: fieldnotes() })
}
