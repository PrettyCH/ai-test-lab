import type { Observation, PriceResult } from '../../contracts/index.js'

export interface ShopDriver {
  readonly current: Observation
  click(name: string): Promise<Observation>
  fill(name: string, value: string): Promise<Observation>
}

function unknownPrice(reason: string, ...observations: Observation[]): PriceResult {
  return {
    verdict: 'inconclusive',
    reason: observations.some(o => o.authRequired) ? '需要人工完成登录验证' : reason,
    evidenceIds: [...new Set(observations.map(o => o.id))],
  }
}

function onPage(o: Observation, title: string) {
  return !o.authRequired && !o.truncated &&
    o.signals.some(s => s.role === 'heading' && s.text === title)
}

function control(o: Observation, name: string, role: 'button' | 'textbox' = 'button') {
  const matches = o.elements.filter(e => e.role === role && e.name === name)
  return matches.length === 1 && !matches[0].disabled ? matches[0] : undefined
}

// 合成商店只展示人民币普通售价。限定在同一商品区域内取值，避免拼接不同卡片的证据。
function blackPrice(o: Observation): number | undefined {
  const rows = o.signals.filter(s => s.role === 'region' && s.text.startsWith('SKU T100-BLACK '))
  if (rows.length !== 1) return
  const match = /^SKU T100-BLACK 规格 黑色 普通售价 ¥(0|[1-9]\d*)\.(\d{2})$/.exec(rows[0].text)
  if (!match) return
  const cents = Number(match[1] + match[2])
  return Number.isSafeInteger(cents) ? cents : undefined
}

export function verifyPrice(list: Observation, detail: Observation): PriceResult {
  const expected = blackPrice(list)
  const actual = blackPrice(detail)
  if (list.id === detail.id || !onPage(list, '搜索结果') || !onPage(detail, '商品详情') ||
      control(detail, '黑色')?.pressed !== true || expected === undefined || actual === undefined) {
    return unknownPrice('缺少可比较的 T100 黑色规格普通售价证据', list, detail)
  }
  const equal = expected === actual
  return {
    verdict: equal ? 'passed' : 'failed',
    reason: equal ? '列表与详情普通售价一致' : '列表与详情普通售价不一致',
    evidenceIds: [list.id, detail.id],
    sku: 'T100-BLACK', expected, actual,
  }
}

export async function checkPrice(driver: ShopDriver): Promise<PriceResult> {
  const home = driver.current
  if (!onPage(home, '选物商店') || !control(home, '搜索商品', 'textbox')) {
    return unknownPrice('无法确认首页搜索框', home)
  }
  const filled = await driver.fill('搜索商品', 'T100')
  if (!onPage(filled, '选物商店') || !control(filled, '搜索')) {
    return unknownPrice('无法确认搜索入口', filled)
  }
  const list = await driver.click('搜索')
  if (!onPage(list, '搜索结果') || !control(list, '查看 T100 详情') || blackPrice(list) === undefined) {
    return unknownPrice('搜索结果缺少目标商品或黑色规格普通售价', list)
  }
  const detail = await driver.click('查看 T100 详情')
  if (!onPage(detail, '商品详情') || !control(detail, '黑色')) {
    return unknownPrice('无法确认商品详情或黑色规格入口', list, detail)
  }
  const selected = await driver.click('黑色')
  return verifyPrice(list, selected)
}
