import { z } from 'zod'
import { taskSchema, type RunEvent, type RunResult } from './index.js'

export type Device = { id: string, name: string, state: 'device' | 'unauthorized' | 'offline' }
export type LabStatus = { modelReady: boolean, devices: Device[], deviceError?: string }

export const runSpecSchema = taskSchema.extend({
  name: z.string().trim().min(1).max(80),
  target: z.enum(['web-demo', 'web', 'android-demo', 'android']),
  mode: taskSchema.shape.mode.default('explore'),
  actor: z.enum(['rules', 'model']).default('rules'),
  // Legacy records may refer to env. The workbench never saves or executes that reference.
  modelId: z.union([z.uuid(), z.literal('env')]).optional(),
  browser: z.enum(['chrome', 'chromium', 'firefox', 'webkit']).default('chrome'),
  url: z.string().trim().max(1500).optional(),
  packageName: z.string().trim().max(190).regex(/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/).optional(),
  deviceId: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/).optional(),
}).superRefine((spec, ctx) => {
  function invalid(message: string) {
    ctx.addIssue({ code: 'custom', message })
  }
  if (spec.target === 'web') {
    const url = URL.parse(spec.url ?? '')
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
      invalid('请填写无凭据、查询参数和片段的 HTTP(S) 测试地址')
    }
  } else if (spec.url !== undefined) invalid('仅 Web 站点可设置地址')
  if (spec.target === 'android') {
    if (!spec.deviceId || !spec.packageName) invalid('请选择在线设备并指定前台应用包名')
    if (spec.planner !== 'local') invalid('真机只允许当前分支探索')
  } else if (spec.deviceId !== undefined || spec.packageName !== undefined) invalid('仅真机任务可指定设备和应用')
  if (spec.target !== 'web-demo' && (spec.mode === 'check' || spec.scenario !== 'normal')) {
    invalid('比价及场景选择只适用于 Web 合成商店')
  }
  if (spec.target.endsWith('-demo') && spec.allow.length) invalid('内置样例不使用白名单')
  if (spec.mode === 'check' && spec.actor !== 'rules') invalid('T100 比价使用确定性流程')
  if (spec.actor === 'model' && spec.target === 'android') invalid('真机控件仅供本地规则使用')
  if (spec.actor !== 'model' && spec.modelId !== undefined) invalid('只有模型决策任务可以指定模型')
})
export type RunSpec = z.infer<typeof runSpecSchema>
export interface RunSummary {
  id: string
  spec: RunSpec
  createdAt: string
  finishedAt?: string
  status: 'running' | RunResult['executionStatus']
  steps: number
  durationMs: number
  observed: number
  discovered: number
  assertion?: RunResult['assertionStatus']
  reason?: string
}
export type RunDetail = { run: RunSummary, events: RunEvent[], result?: RunResult }
