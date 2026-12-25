import { setTimeout as delay } from 'node:timers/promises'
import { actionSchema, observationSchema, type Observation, type RunEvent, type RunResult,
  type Task, type UIElement, type ExecutionSession } from '../../contracts/index.js'

export class Stop extends Error {
  constructor(readonly status: RunResult['executionStatus'], message: string) {
    super(message)
  }
}

export type RecordEvent = (type: RunEvent['type'], data: RunEvent['data']) => void

// The driver owns the action budget across planning, workflow calls and path replay.
export class Driver {
  current!: Observation
  steps = 0
  modelCalls = 0
  truncated = false

  constructor(
    private session: ExecutionSession,
    readonly task: Task,
    readonly signal: AbortSignal,
    readonly record: RecordEvent,
    private deadline: number,
  ) {}

  // An AbortSignal timer can only run when the event loop regains control.
  checkTime() {
    this.signal.throwIfAborted()
    if (performance.now() >= this.deadline) throw new Stop('limited', '达到运行时限')
  }

  async observe() {
    this.checkTime()
    this.current = observationSchema.parse(await this.session.observe())
    this.truncated ||= this.current.truncated
    this.record('observation', this.current)
    this.checkTime()
    return this.current
  }

  checkBudget() {
    this.checkTime()
    if (this.steps >= this.task.maxSteps) throw new Stop('limited', '动作预算耗尽')
  }

  async reset() {
    this.checkBudget()
    this.steps++
    this.record('reset', { step: this.steps })
    await this.session.reset()
    return this.observe()
  }

  private named(name: string, input: boolean) {
    const matches = this.current.elements.filter(el => el.name === name && (el.role === 'textbox') === input)
    if (matches.length !== 1) throw new Stop('blocked', '找不到唯一控件「' + name + '」')
    return matches[0]
  }

  fill(name: string, value: string, replay = false) {
    return this.perform(this.named(name, true), value, replay)
  }

  click(name: string) {
    return this.perform(this.named(name, false))
  }

  async perform(target: UIElement, value?: string, replay = false) {
    this.checkBudget()
    if (this.current.authRequired || target.disabled || !this.current.elements.includes(target)) {
      throw new Stop('blocked', '需要人工介入或目标已失效')
    }
    const action = actionSchema.parse({
      observationId: this.current.id, elementId: target.id,
      kind: value === undefined ? 'click' : 'fill', value,
    })
    this.steps++
    this.record('action', {
      step: this.steps, replay, kind: action.kind, target: target.name,
      elementId: target.id, observationId: this.current.id,
    })
    // Never retry an action whose outcome is unknown.
    try {
      await this.session.act(action)
    } catch (error) {
      if (error instanceof Error && error.message.includes('STALE_ELEMENT')) {
        await this.observe()
        throw new Stop('blocked', '目标已失效，已重新观察并停止本次操作')
      }
      throw error
    }
    if (this.task.settleMs > 0) await delay(this.task.settleMs, undefined, { signal: this.signal })
    return this.observe()
  }
}
