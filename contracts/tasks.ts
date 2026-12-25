import type { RunSpec } from './lab.js'

export type Platform = 'web' | 'android'
export type SavedTask = {
  id: string
  spec: RunSpec
  createdAt: string
  updatedAt: string
}

export function getPlatform(target: RunSpec['target']): Platform {
  return target === 'android' || target === 'android-demo' ? 'android' : 'web'
}
