import { taskSchema, type RunEvent, type RunResult } from '../../contracts/index.js'
import { runSpecSchema, type LabStatus, type RunSpec } from '../../contracts/lab.js'
import type { ModelConfig } from '../../contracts/models.js'
import { androidHints, createAndroidDemo } from '../../experiments/android/index.js'
import { checkPrice } from '../../experiments/shop/check.js'
import { shopHints, shopHtml } from '../../experiments/shop/index.js'
import { androidErrorMessage, createAndroidSession, listAndroidDevices } from '../../workers/mobile/index.js'
import { createDomSession, createPlaywrightSession } from '../../workers/web/index.js'
import { createModelActor } from '../models/index.js'
import { execute, type Experiment } from '../runtime/index.js'

// The web workbench resolves its own model catalog. The CLI may read its
// operator's environment, but the lab must never inherit those credentials.
export async function getStatus(): Promise<Omit<LabStatus, 'modelReady'>> {
  try {
    return { devices: await listAndroidDevices() }
  } catch (err) {
    return { devices: [], deviceError: androidErrorMessage(err) ?? '无法读取 ADB 设备列表' }
  }
}

export interface RunOptions {
  runId: string
  signal: AbortSignal
  onEvent: (event: RunEvent) => void
  modelConfig?: ModelConfig
}

export async function runExperiment(input: RunSpec, options: RunOptions): Promise<RunResult> {
  const spec = runSpecSchema.parse(input)
  const { target, actor, url, deviceId, packageName, browser, name, modelId, ...config } = spec
  const task = taskSchema.parse(config)
  const { modelConfig, ...runtime } = options
  const choose = actor === 'model' && modelConfig && modelId !== 'env' ? createModelActor(modelConfig) : undefined
  if (actor === 'model' && !choose) throw new Error('模型尚未配置')

  function setup(): Pick<Experiment, 'fixture' | 'open' | 'hints' | 'check'> {
    switch (target) {
      case 'web-demo':
        return { fixture: true, open: () => createDomSession(shopHtml(task.scenario)), hints: shopHints, check: checkPrice }
      case 'web':
        return { fixture: false, open: signal => createPlaywrightSession({ browser, url, headless: true, signal }) }
      case 'android-demo':
        return { fixture: true, open: createAndroidDemo, hints: androidHints }
      case 'android':
        return { fixture: false, open: signal => createAndroidSession({
          deviceId, packageName: packageName!, allow: task.allow, signal,
        }) }
    }
  }
  return execute(task, {
    ...runtime, ...setup(), actor: choose,
    describeError: target.startsWith('android') ? androidErrorMessage : undefined,
    onEvent(event) {
      if (event.type === 'start') {
        event.data.target = target
        if (target === 'web') event.data.browser = browser
        if (choose) event.data.model = modelConfig?.model
      }
      options.onEvent(event)
    },
  })
}
