import { z } from 'zod'

const id = z.string().min(1)
export const uiElementSchema = z.strictObject({
  id, name: z.string(), disabled: z.boolean(),
  role: z.enum(['button', 'link', 'textbox', 'checkbox', 'tab', 'radio', 'switch']),
  expanded: z.boolean().optional(), pressed: z.boolean().optional(),
  selected: z.boolean().optional(), checked: z.boolean().optional(),
  controls: z.string().optional(), href: z.string().optional(),
})
export type UIElement = z.infer<typeof uiElementSchema>

const signalSchema = z.strictObject({
  role: z.enum(['dialog', 'heading', 'status', 'alert', 'region']),
  text: z.string(),
})
export type Signal = z.infer<typeof signalSchema>

export const observationSchema = z.strictObject({
  id, url: z.string(), title: z.string(),
  elements: z.array(uiElementSchema), signals: z.array(signalSchema),
  authRequired: z.boolean(), truncated: z.boolean(),
}).refine(o => new Set(o.elements.map(e => e.id)).size === o.elements.length, {
  message: '同一观察中的元素 ID 必须唯一',
})
export type Observation = z.infer<typeof observationSchema>

export const actionSchema = z.strictObject({
  observationId: id, elementId: id, kind: z.enum(['click', 'fill']), value: z.string().optional(),
}).refine(a => (a.kind === 'fill') === (a.value !== undefined), {
  message: '只有 fill 需要提供值',
})
export type Action = z.infer<typeof actionSchema>

export interface ExecutionSession {
  observe(): Promise<Observation>
  act(action: Action): Promise<void>
  reset(): Promise<void>
  close(): Promise<void>
}

// Compatibility for callers of the original Web adapter.
export type WebSession = ExecutionSession

export const effectSchema = z.strictObject({
  kind: z.enum(['expanded', 'toggled', 'navigation', 'text', 'auto']),
  text: z.string().trim().min(2).max(48).optional(),
}).refine(s => (s.kind === 'text') === (s.text !== undefined))
export type Effect = z.infer<typeof effectSchema>
export type Candidate = { id: string, name: string, role: string, effect: Effect }
export type ActorInput = {
  goal: string, page: string, candidates: Candidate[], recent: string[],
}
export const decisionSchema = z.strictObject({
  id, effect: effectSchema,
  usage: z.strictObject({ input: z.int().nonnegative(), output: z.int().nonnegative() }).optional(),
})
export type Decision = z.infer<typeof decisionSchema>
export type Actor = (ctx: ActorInput, signal: AbortSignal) => Promise<Decision>

// Commands, terminal states, and local replay events share the same validation
// in the CLI and in programmatic experiments.
export const taskSchema = z.strictObject({
  mode: z.enum(['explore', 'check']),
  scenario: z.enum(['normal', 'noisy', 'blocked', 'missing', 'mismatch']).default('normal'),
  goal: z.string().trim().min(1).max(500).default('探索页面可用功能，观察直接反馈'),
  planner: z.enum(['dynamic', 'local']).default('dynamic'),
  allow: z.array(z.string().trim().min(1).max(160)).max(80).default([]),
  maxSteps: z.int().min(1).max(300).default(32),
  timeoutMs: z.int().min(1).max(600_000).default(60_000),
  settleMs: z.int().min(0).max(10_000).default(0),
})
export type Task = z.infer<typeof taskSchema>
export const priceSchema = z.strictObject({
  verdict: z.enum(['passed', 'failed', 'inconclusive']),
  reason: id, evidenceIds: z.array(id),
  sku: id.optional(), expected: z.int().nonnegative().optional(), actual: z.int().nonnegative().optional(),
}).refine(p => p.verdict === 'inconclusive' || (
  p.expected !== undefined && p.actual !== undefined && !!p.sku &&
  new Set(p.evidenceIds).size >= 2 && (p.expected === p.actual) === (p.verdict === 'passed')
), { message: '可判定比价需要 SKU、两份证据和一致的整数分结论' })
export type PriceResult = z.infer<typeof priceSchema>

export const featureSchema = z.strictObject({
  id, page: z.string(), name: z.string(), role: id,
  status: z.enum(['pending', 'skipped', 'attempting', 'observed', 'no_feedback', 'auth_required', 'error']),
  skipCode: z.enum(['unavailable', 'ambiguous', 'sensitive', 'permission']).optional(),
  reason: z.string(), effect: effectSchema, evidenceIds: z.array(id),
})
export type Feature = z.infer<typeof featureSchema>

export const runSchema = z.strictObject({
  runId: id, mode: z.enum(['explore', 'check']),
  executionStatus: z.enum(['completed', 'blocked', 'limited', 'cancelled', 'error']),
  goalStatus: z.enum(['achieved', 'partial', 'unmet']),
  assertionStatus: z.enum(['not_applicable', 'passed', 'failed', 'inconclusive']),
  artifactStatus: z.enum(['complete', 'incomplete']),
  reason: id,
  steps: z.int().nonnegative(), durationMs: z.int().nonnegative(),
  modelCalls: z.int().nonnegative(), features: z.array(featureSchema),
  price: priceSchema.optional(),
}).refine(run => run.mode === 'explore'
  ? run.assertionStatus === 'not_applicable' && !run.price
  : run.assertionStatus === (run.price?.verdict ?? 'inconclusive'),
{ message: '探索、显式断言与运行结束状态需要分别判断' })
export type RunResult = z.infer<typeof runSchema>

export const eventSchema = z.strictObject({
  seq: z.int().positive(), runId: id, atMs: z.int().nonnegative(),
  type: z.enum(['start', 'observation', 'decision', 'action', 'feedback', 'reset', 'assertion', 'finish']),
  data: z.record(z.string(), z.unknown()),
})
export type RunEvent = z.infer<typeof eventSchema>
