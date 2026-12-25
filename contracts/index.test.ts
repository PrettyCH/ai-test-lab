import assert from 'node:assert/strict'
import test from 'node:test'
import { actionSchema, observationSchema, priceSchema, runSchema, taskSchema } from './index.js'

test('合成观察引用快照，拒绝同一快照重复 ID 及无关操作参数', () => {
  const frame = {
    id: 'obs_1', url: 'https://fixture.test/', title: '商店', signals: [],
    authRequired: false, truncated: false,
    elements: [{ id: 'e1', role: 'button', name: '筛选', disabled: false }],
  }
  assert.ok(observationSchema.safeParse(frame).success)
  assert.equal(observationSchema.safeParse({ ...frame, elements: [...frame.elements, ...frame.elements] }).success, false)
  const click = { observationId: 'obs_1', elementId: 'e1', kind: 'click' }
  assert.ok(actionSchema.safeParse(click).success)
  assert.equal(actionSchema.safeParse({ ...click, value: 'change' }).success, false)
  assert.equal(actionSchema.safeParse({ ...click, kind: 'fill' }).success, false)
  assert.equal(taskSchema.safeParse({ mode: 'explore', maxSteps: -1 }).success, false)
})

test('缺少独立证据不能通过，价差检查可以正常结束，探索不能报告断言通过', () => {
  const price = { expected: 29900, actual: 32900, sku: 'T100-BLACK',
    reason: '价格不同', evidenceIds: ['obs_1', 'obs_2'], verdict: 'failed' }
  assert.ok(priceSchema.safeParse(price).success)
  assert.equal(priceSchema.safeParse({ ...price, verdict: 'passed' }).success, false)
  assert.equal(priceSchema.safeParse({ ...price, evidenceIds: ['same', 'same'] }).success, false)
  const run = {
    runId: 'run-1', mode: 'check', executionStatus: 'completed', goalStatus: 'achieved',
    reason: '完成', assertionStatus: 'failed', artifactStatus: 'complete', steps: 4, durationMs: 20,
    modelCalls: 0, features: [], price,
  }
  assert.ok(runSchema.safeParse(run).success)
  assert.equal(runSchema.safeParse({ ...run, mode: 'explore', assertionStatus: 'passed', price: undefined }).success, false)
})
