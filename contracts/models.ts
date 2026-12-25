// Only provider and model summaries cross the API boundary on reads.
export type ModelScene = 'chat' | 'task' | 'analysis' | 'actor' | 'vision'
export type UsageScene = ModelScene | 'test'
export type ModelCapability = 'text' | 'reasoning' | 'vision'
export type Currency = 'CNY' | 'USD'
export type ModelRoutes = Record<ModelScene, string | null>
export const sceneLabels: Record<UsageScene, string> = {
  chat: '对话与人物', task: '任务草稿', analysis: '运行分析', actor: '探索决策', vision: '图片分析', test: '连接测试',
}

export type ProviderInput = {
  name: string
  protocol: 'openai'
  endpoint: string
  apiKey?: string
  clearKey?: boolean
}
export type ProviderInfo = Pick<ProviderInput, 'name' | 'protocol' | 'endpoint'> & { id: string, hasKey: boolean }
export type ModelInput = {
  name: string
  model: string
  providerId: string
  capabilities: ModelCapability[]
  currency: Currency
  inputPrice?: number
  outputPrice?: number
}
export type ModelInfo = ModelInput & {
  id: string
  providerName: string
  endpoint: string
  hasKey: boolean
  isDefault: boolean
  source: 'saved'
}
export type UsageStat = {
  durationMs: number
  success: boolean
  inputTokens?: number
  outputTokens?: number
}

type UsageIdentity = {
  scene: UsageScene
  modelId: string
  name: string
  model: string
  providerName: string
  durationMs: number
}
export type UsageRecord = UsageIdentity & {
  createdAt: string
  success: boolean
  inputTokens: number | null
  outputTokens: number | null
  cost: number | null
  currency: Currency
}
export type UsageGroup = UsageIdentity & {
  calls: number
  successes: number
  inputTokens: number
  outputTokens: number
  unknownTokens: number
  unknownCost: number
  costs: Partial<Record<Currency, number>>
}
export type UsageReport = { groups: UsageGroup[], recent: UsageRecord[] }

export function supports(model: ModelInfo, scene: UsageScene): boolean {
  if (scene === 'test') return true
  if (scene === 'vision') return model.capabilities.includes('vision')
  return model.capabilities.some(c => c === 'text' || c === 'reasoning')
}

// An explicit choice that has become invalid must never silently bill another model.
export function routedModel(models: ModelInfo[], routes: Partial<ModelRoutes>, scene: ModelScene, explicit?: string) {
  const id = explicit ?? routes[scene]
  const selected = id ? models.find(model => model.id === id)
    : scene === 'vision' ? undefined : models.find(model => model.isDefault)
  return selected && supports(selected, scene) ? selected : undefined
}

// Server-only. Never place this object in a task, trace, or HTTP response.
export type ModelConfig = {
  endpoint: string
  model: string
  apiKey?: string
  timeoutMs?: number
  onUsage?: (stat: UsageStat) => void
}
