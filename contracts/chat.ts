import type { RunSpec } from './lab.js'

export type ChatMode = 'task' | 'analysis' | 'persona' | 'vision'
export const maxImageBytes = 3 * 1024 * 1024
export type PersonaDraft = { name: string, profile: string }
export type Persona = PersonaDraft & { id: string }
export type ChatReply = { content: string, draft?: RunSpec, persona?: PersonaDraft }
export type ChatTurn = {
  text: string
  reply: ChatReply
  model: string
  modelId: string
  createdAt: string
}
export type ThreadSummary = {
  id: string
  title: string
  mode: ChatMode
  runId?: string
  personaId?: string
  updatedAt: string
}
export type Thread = ThreadSummary & { turns: ChatTurn[] }
