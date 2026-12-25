import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { JSDOM } from 'jsdom'
import { shopHtml, type ShopScenario } from './index.js'

function shop(t: TestContext, scenario: ShopScenario) {
  const dom = new JSDOM(shopHtml(scenario), { runScripts: 'dangerously' })
  t.after(() => dom.window.close())
  const document = dom.window.document
  function visible<T extends HTMLElement = HTMLElement>(selector: string) {
    const element = document.querySelector<T>(selector)
    assert.ok(element && !element.closest('[hidden]'), `未显示 ${selector}`)
    return element
  }
  function search(term: string) {
    visible<HTMLInputElement>('[aria-label="搜索商品"]').value = term
    visible('#search button').click()
  }
  return { visible, search }
}

test('同页展开筛选后发现新入口，收起时保留已切换的选项', t => {
  const { visible } = shop(t, 'normal')
  const filter = visible('#filter')
  assert.equal(filter.getAttribute('aria-expanded'), 'false')
  filter.click()
  assert.equal(filter.getAttribute('aria-expanded'), 'true')
  visible('#stock').click()
  filter.click()
  assert.equal(filter.getAttribute('aria-expanded'), 'false')
  filter.click()
  assert.equal(visible('#stock').getAttribute('aria-pressed'), 'true')
})

test('干扰场景仅广告内容变化，筛选仍保持关闭', t => {
  const { visible } = shop(t, 'noisy')
  const promo = visible('#promo')
  const before = promo.textContent
  visible('#filter').click()
  assert.notEqual(promo.textContent, before)
  assert.equal(visible('#filter').getAttribute('aria-expanded'), 'false')
})

test('收藏和受限搜索仅展示模拟登录前置条件', t => {
  const home = shop(t, 'normal')
  home.visible('#favorite').click()
  assert.ok(home.visible<HTMLInputElement>('input[autocomplete=one-time-code]').readOnly)
  home.visible('#back').click()
  assert.ok(home.visible('#home'))
  const blocked = shop(t, 'blocked')
  blocked.search('T100')
  assert.ok(blocked.visible('#auth'))
})

for (const [scenario, expected] of [
  ['normal', '¥299.00'],
  ['mismatch', '¥329.00'],
  ['missing', '暂无报价'],
] as const) {
  test(`搜索后核对同一规格的列表与详情报价 · ${scenario}`, t => {
    const { search, visible } = shop(t, scenario)
    search('T200')
    assert.ok(visible('#empty'))
    visible('#back').click()
    search('T100')
    assert.equal(visible('#match [role=region]').textContent, 'SKU T100-BLACK 规格 黑色 普通售价 ¥299.00')
    visible('#open').click()
    assert.equal(visible('#price').textContent, 'SKU T100-WHITE 规格 白色 普通售价 ¥289.00')
    visible('#black').click()
    assert.equal(visible('#price').textContent, `SKU T100-BLACK 规格 黑色 普通售价 ${expected}`)
    assert.equal(visible('#black').getAttribute('aria-pressed'), 'true')
    assert.equal(visible('#white').getAttribute('aria-pressed'), 'false')
  })
}
