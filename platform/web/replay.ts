import type { Effect, Feature, Observation, PriceResult, RunEvent } from '../../contracts/index.js'

export type Frame = {
  step: number
  at: number
  title: string
  target?: string
  replay?: boolean
  before?: Observation
  after?: Observation
  decision?: { effect: Effect, candidates: { id: string, name: string }[], choice: string, target: string }
  status?: Feature['status']
  reason?: string
}

// An observation belongs to the step that produced it, not the next step
// which may reuse it as its "before" snapshot. Step 0 is a valid source.
export function evidenceIndex(steps: Frame[], id?: string) {
  return id ? steps.findIndex(step => step.after?.id === id) : -1
}

export function priceEvidence(steps: Frame[], price: PriceResult) {
  // Only verifyPrice's two comparable quotes have a defined list/detail order.
  // A blocked workflow can also contain two observations, e.g. a sign-in prompt.
  if (price.verdict === 'inconclusive') {
    return price.evidenceIds.map(id => ({ label: '相关观察', cents: undefined, index: evidenceIndex(steps, id) }))
  }
  return [
    { label: '列表价', cents: price.expected, index: evidenceIndex(steps, price.evidenceIds[0]) },
    { label: '详情价', cents: price.actual, index: evidenceIndex(steps, price.evidenceIds[1]) },
  ]
}

// A reset or a workflow input consumes one step, even though it has no L2 verdict.
// An interrupted action must not inherit the previous action's observation.
export function frames(events: RunEvent[]) {
  const result: Frame[] = []
  let last: Observation | undefined
  let decision: Frame['decision']
  for (const { type, data, atMs } of events) {
    const frame = result.at(-1)
    if (type === 'observation') {
      last = data as Observation
      if (frame && !frame.after) frame.after = last
      else result.push({ step: 0, at: atMs, title: '观察初始界面', after: last })
    }
    if (type === 'decision' && data.effect && Array.isArray(data.candidates)) {
      decision = data as Frame['decision']
    }
    if (type === 'action' || type === 'reset') {
      const title = type === 'reset' ? '返回起点' : (data.kind === 'fill' ? '填写 ' : '点击 ') + data.target
      result.push({ step: Number(data.step), title, at: atMs, before: last,
        decision: data.kind === 'click' && !data.replay && decision?.target === data.target ? decision : undefined,
        target: data.elementId as string | undefined, replay: Boolean(data.replay) })
      if (data.kind !== 'fill') decision = undefined
    }
    if (type === 'feedback' && frame && frame.before?.id === data.before && frame.after?.id === data.after) {
      frame.status = data.status as Feature['status']
      frame.reason = String(data.reason)
    }
  }
  return result
}
