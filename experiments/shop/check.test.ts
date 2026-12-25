import assert from 'node:assert/strict'
import test from 'node:test'
import { priceSchema, type Observation } from '../../contracts/index.js'
import { checkPrice, verifyPrice } from './check.js'

const priceText = 'SKU T100-BLACK 规格 黑色 普通售价 ¥17.03'
const list: Observation = {
  id: 'list', url: 'https://fixture.test/', title: '选物商店',
  signals: [{ role: 'heading', text: '搜索结果' }, { role: 'region', text: priceText }],
  elements: [{ id: 'e1', role: 'button', name: '查看 T100 详情', disabled: false }],
  truncated: false, authRequired: false,
}
const detail: Observation = {
  ...list, id: 'detail',
  signals: [{ role: 'heading', text: '商品详情' }, { role: 'region', text: priceText }],
  elements: [{ id: 'e1', role: 'button', name: '黑色', disabled: false, pressed: true }],
}
const home: Observation = {
  ...list, id: 'home', signals: [{ role: 'heading', text: '选物商店' }],
  elements: [
    { id: 'e1', role: 'textbox', name: '搜索商品', disabled: false },
    { id: 'e2', role: 'button', name: '搜索', disabled: false },
  ],
}

function withQuote(text: string): Observation {
  return { ...detail, signals: [detail.signals[0], { role: 'region', text }] }
}

test('按同一 SKU 两份实际报价取整数分，相差一分即失败', () => {
  const result = priceSchema.parse(verifyPrice(list, withQuote(priceText.replace('17.03', '17.04'))))
  assert.equal(result.verdict, 'failed')
  assert.equal(result.expected, 1703)
  assert.equal(result.actual, 1704)
  assert.deepEqual(result.evidenceIds, ['list', 'detail'])
  assert.equal(verifyPrice(list, detail).verdict, 'passed')
})

test('拒绝不同 SKU、规格、口径、币种及不可靠数字', () => {
  for (const text of [
    priceText.replace('T100', 'T200'), priceText.replace('黑色', '白色'),
    priceText.replace('普通售价', '会员价格'), priceText.replace('¥', '$'),
    priceText + '5', priceText.replace('17', '9007199254740992'),
  ]) {
    assert.equal(verifyPrice(list, withQuote(text)).verdict, 'inconclusive', text)
  }
})

test('未确认规格、重复证据、多个候选价格或不完整的观察均无法判定', () => {
  for (const snapshot of [
    { ...detail, elements: [{ ...detail.elements[0], pressed: false }] },
    { ...detail, id: list.id },
    { ...detail, signals: [...detail.signals, detail.signals[1]] },
    { ...detail, truncated: true },
    { ...detail, authRequired: true },
  ]) assert.equal(verifyPrice(list, snapshot).verdict, 'inconclusive')
})

test('搜索结果不包含目标或触发认证时，禁止继续点击', async () => {
  for (const searchResult of [
    { ...list, authRequired: true },
    { ...list, signals: [list.signals[0]] },
  ]) {
    const actions: string[] = []
    const result = await checkPrice({
      current: home,
      async fill(name, value) { actions.push(name + value); return home },
      async click(name) { actions.push(name); return searchResult },
    })
    assert.deepEqual(actions, ['搜索商品T100', '搜索'])
    assert.equal(result.verdict, 'inconclusive')
  }
})

test('取消和预算等驱动异常由运行时处理', async () => {
  const stop = new Error('CANCELLED')
  await assert.rejects(checkPrice({
    current: home,
    async fill() { throw stop },
    async click() { assert.fail('异常后不应再点击') },
  }), error => error === stop)
})
