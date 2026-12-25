import { randomUUID } from 'node:crypto'
import { eventSchema, priceSchema, runSchema, taskSchema, type Actor, type Feature, type PriceResult,
  type RunEvent, type RunResult, type Task, type ExecutionSession } from '../../contracts/index.js'
import { Driver, Stop, type RecordEvent } from './driver.js'
import { explore, type ControlHint } from './explore.js'

export interface Experiment {
  open: (signal: AbortSignal) => Promise<ExecutionSession>
  fixture: boolean
  describeError?: (error: unknown) => string | undefined
  actor?: Actor
  hints?: ReadonlyMap<string, ControlHint>
  check?: (driver: Driver) => Promise<PriceResult>
  signal?: AbortSignal
  onEvent?: (event: RunEvent) => void
  runId?: string
}

export async function execute(input: Task, experiment: Experiment): Promise<RunResult> {
  const task = taskSchema.parse(input)
  const { open, fixture, actor, check, onEvent, runId = randomUUID() } = experiment
  if (task.mode === 'check' && (!fixture || !check || actor)) {
    throw new Error('显式比价需要指定合成站点工作流')
  }
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const timeout = AbortSignal.timeout(task.timeoutMs)
  const signal = experiment.signal ? AbortSignal.any([experiment.signal, timeout]) : timeout
  let seq = 0
  const record: RecordEvent = (type, data) => onEvent?.(eventSchema.parse({
    runId, seq: ++seq, type, atMs: elapsed(), data,
  }))
  let session: ExecutionSession | undefined
  let driver: Driver | undefined
  let price: PriceResult | undefined
  let executionStatus: RunResult['executionStatus'] = 'completed'
  let reason = '已处理观察范围内的候选入口'
  const features: Feature[] = []
  record('start', {
    mode: task.mode, planner: task.planner, fixture, scenario: fixture ? task.scenario : undefined,
    actor: actor ? 'model' : 'rules', maxSteps: task.maxSteps, timeoutMs: task.timeoutMs, settleMs: task.settleMs,
  })
  try {
    signal.throwIfAborted()
    session = await open(signal)
    driver = new Driver(session, task, signal, record, started + task.timeoutMs)
    await driver.observe()
    if (task.mode === 'check') {
      price = priceSchema.parse(await check!(driver))
      record('assertion', price)
      reason = price.reason
      if (price.verdict === 'inconclusive') executionStatus = 'blocked'
    } else {
      await explore(driver, features, { fixture, actor, hints: fixture ? experiment.hints : undefined })
    }
    driver.checkTime()
  } catch (error) {
    if (signal.aborted) {
      executionStatus = timeout.aborted ? 'limited' : 'cancelled'
      reason = timeout.aborted ? '达到运行时限' : '已取消'
    } else if (error instanceof Stop) {
      executionStatus = error.status
      reason = error.message
    } else {
      // Avoid writing provider bodies, URLs or page text from arbitrary exceptions.
      executionStatus = 'error'
      const message = error instanceof Error ? error.message : ''
      reason = experiment.describeError?.(error) ?? (/Executable doesn't exist|browserType.launch/.test(message)
        ? '无法启动浏览器，请通过 pnpm exec playwright install 安装对应内核'
        : /^(模型|仅支持 HTTPS)/.test(message) ? message : '执行异常，请检查环境和轨迹中的最后一个事件')
    }
    for (const feature of features) {
      if (feature.status === 'attempting') {
        feature.status = 'error'
        feature.reason = reason
      }
    }
  } finally {
    try {
      await session?.close()
    } catch {
      executionStatus = 'error'
      reason = '会话释放失败'
    }
  }

  const attempted = features.filter(f => !['pending', 'skipped'].includes(f.status))
  let goalStatus: RunResult['goalStatus'] = 'unmet'
  if (task.mode === 'check') {
    if (price && price.verdict !== 'inconclusive') goalStatus = 'achieved'
  } else if (attempted.length) {
    goalStatus = executionStatus === 'completed' && attempted.every(f => f.status === 'observed')
      ? 'achieved' : 'partial'
  } else if (executionStatus === 'completed') {
    reason = '仅发现入口，没有可自动操作的候选项'
  }
  const result = runSchema.parse({
    runId, mode: task.mode, executionStatus, goalStatus, reason,
    assertionStatus: task.mode === 'explore' ? 'not_applicable' : price?.verdict ?? 'inconclusive',
    artifactStatus: 'incomplete', // The caller confirms persistence of trace and report.
    steps: driver?.steps ?? 0, modelCalls: driver?.modelCalls ?? 0,
    durationMs: elapsed(), features, price,
  })
  record('finish', { executionStatus, goalStatus, assertionStatus: result.assertionStatus, reason })
  return result
}
