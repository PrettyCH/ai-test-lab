import type { ControlHint } from '../../packages/runtime/explore.js'

export type ShopScenario = 'normal' | 'mismatch' | 'blocked' | 'missing' | 'noisy'

// The fixture supplies test input and expected UI signals, not traversal order.
export const shopHints = new Map<string, ControlHint>([
  ['搜索', { input: { field: '搜索商品', value: 'T100' }, effect: { kind: 'text', text: '搜索结果' } }],
  ['查看 T100 详情', { effect: { kind: 'text', text: '商品详情' } }],
  ['返回首页', { effect: { kind: 'text', text: '选物商店' }, defer: true }],
])

// 仅将固定样例值写入脚本。搜索内容始终在当前文档内处理。
export function shopHtml(scenario: ShopScenario = 'normal'): string {
  const blackPrice = scenario === 'missing' ? '暂无报价' : scenario === 'mismatch' ? '¥329.00' : '¥299.00'
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>选物商店 · 本地实验</title>
  <style>
    * { box-sizing: border-box }
    [hidden] { display: none !important }
    body { margin: 0; color: #182e29; background: #f6f6ef; font: 16px/1.6 system-ui, sans-serif }
    header, main { width: min(940px, 92%); margin: 6vh auto }
    header, .row { display: flex; align-items: center; flex-wrap: wrap; gap: 12px }
    header { justify-content: space-between; font-size: 13px; letter-spacing: .12em }
    main { display: grid; grid-template-columns: .95fr 1.2fr; border-radius: 24px; overflow: hidden; background: white }
    figure { margin: 0; display: grid; place-items: center; background: #dee6d6 }
    svg { width: 80%; max-height: 420px }
    article { padding: clamp(22px, 5vw, 56px) }
    h1, h2 { font-size: 30px; margin: 0 0 16px }
    p { margin: 16px 0; font-variant-numeric: tabular-nums }
    button, input { font: inherit; border: 1px solid #b6c3b6; color: inherit; border-radius: 12px; padding: 9px 14px }
    input { min-width: 0; flex: 1 }
    button { cursor: pointer; background: white }
    button:hover { border-color: currentColor }
    button.primary, [aria-pressed=true], [aria-expanded=true] { background: #193e35; color: white }
    button.quiet { padding: 0; border: 0; font-size: 13px; text-decoration: underline }
    .row, [role=region] { margin: 18px 0 }
    [role=region] { background: #eff4ea; border-radius: 14px; padding: 16px }
    [role=status] { font-size: 14px; color: #456954 }
    @media (max-width: 720px) { main { grid-template-columns: 1fr } svg { height: 190px } }
  </style>
</head>
<body>
  <header><b>微光 / OBJECTS</b><span>本地实验 · 合成数据</span></header>
  <main>
    <figure aria-hidden="true">
      <svg viewBox="0 0 320 360">
        <ellipse cx="167" cy="316" rx="123" ry="12" fill="#c9d3c3"/>
        <path d="M96 128h128l64 182Q160 332 32 310Z" fill="#fff6c5"/>
        <g id="lamp" fill="#263c37" stroke="#263c37" stroke-width="2">
          <rect x="154" y="105" width="12" height="184"/>
          <path d="M60 145a100 100 0 0 1 200 0Z"/>
          <rect x="91" y="280" width="138" height="25" rx="12"/>
        </g>
        <ellipse cx="160" cy="147" rx="96" ry="6" fill="#fffde9"/>
      </svg>
    </figure>
    <article>
      <section id="home">
        <h1>选物商店</h1>
        <p>桌灯系列 · 搜索 T100 查看商品</p>
        <form class="row" id="search">
          <input id="query" aria-label="搜索商品" placeholder="商品编号" autocomplete="off">
          <button class="primary">搜索</button>
        </form>
        <div class="row">
          <button id="filter" aria-expanded="false" aria-controls="panel">筛选</button>
          <button id="favorite">收藏</button>
          <button class="quiet">删除搜索记录</button>
        </div>
        <div id="panel" role="region" aria-label="筛选" hidden>
          <button id="stock" aria-pressed="false">仅看有货</button>
        </div>
        <p id="promo" role="status">本周推荐 · 微光桌灯</p>
      </section>
      <section id="results" hidden>
        <h2>搜索结果</h2>
        <p id="empty" role="status" hidden>没有匹配的商品</p>
        <div id="match">
          <p role="region" aria-label="列表商品">SKU T100-BLACK 规格 黑色 普通售价 ¥299.00</p>
          <button class="primary" id="open">查看 T100 详情</button>
        </div>
      </section>
      <section id="detail" hidden>
        <h2>商品详情</h2>
        <p>微光桌灯 · T100</p>
        <div class="row">
          <button id="white" aria-pressed="true">白色</button>
          <button id="black" aria-pressed="false">黑色</button>
        </div>
        <p role="region" aria-label="当前规格" id="price"></p>
      </section>
      <section id="auth" hidden>
        <h2>登录验证</h2>
        <p>仅模拟短信验证，不会发送短信。请勿填写真实验证码。</p>
        <input aria-label="模拟验证码" autocomplete="one-time-code" readonly>
      </section>
      <button id="back" hidden>返回首页</button>
    </article>
  </main>
  <script>
    const get = id => document.getElementById(id)
    function show(id) {
      for (const section of document.querySelectorAll('section')) section.hidden = section.id !== id
      get('back').hidden = id === 'home'
      get('lamp').setAttribute('fill', '#263c37')
    }
    function variant(black) {
      get('white').setAttribute('aria-pressed', String(!black))
      get('black').setAttribute('aria-pressed', String(black))
      get('lamp').setAttribute('fill', black ? '#263c37' : '#fffdf4')
      get('price').textContent = black
        ? 'SKU T100-BLACK 规格 黑色 普通售价 ${blackPrice}'
        : 'SKU T100-WHITE 规格 白色 普通售价 ¥289.00'
    }
    get('search').onsubmit = event => {
      event.preventDefault()
      if (${scenario === 'blocked'}) return show('auth')
      const match = get('query').value.trim().toUpperCase() === 'T100'
      get('match').hidden = !match
      get('empty').hidden = match
      show('results')
    }
    get('filter').onclick = () => {
      if (${scenario === 'noisy'}) {
        get('promo').textContent = '今日推荐 · 初夏壁灯'
        return
      }
      const panel = get('panel')
      panel.hidden = !panel.hidden
      get('filter').setAttribute('aria-expanded', String(!panel.hidden))
    }
    get('stock').onclick = event => {
      const button = event.currentTarget
      button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'))
    }
    get('favorite').onclick = () => show('auth')
    get('open').onclick = () => { show('detail'); variant(false) }
    get('white').onclick = () => variant(false)
    get('black').onclick = () => variant(true)
    get('back').onclick = () => show('home')
  </script>
</body>
</html>`
}
