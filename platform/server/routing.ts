import { routedModel, type ModelConfig, type UsageScene } from '../../contracts/models.js'
import { RequestError } from './http.js'
import type { ModelStore } from './models.js'
import type { UsageStore } from './usage.js'

export class ModelRouter {
  constructor(private readonly models: ModelStore, private readonly usage: UsageStore) {}

  // Pin configuration and rates for the whole operation. Neither an expired
  // model id nor a provider failure may redirect the request elsewhere.
  select(scene: UsageScene, id?: string) {
    const models = this.models.list()
    const model = scene === 'test' ? models.find(m => m.id === id)
      : routedModel(models, this.models.routes(), scene, id)
    if (!model) throw new RequestError(409, id ? '该模型不可用或与场景不匹配，请重新选择' : '请先为该场景配置自己的模型')
    const config = this.models.resolve(model.id)
    if (!config) throw new RequestError(409, '未找到该模型的服务商配置')
    const selected: ModelConfig = {
      ...config,
      onUsage: stat => this.usage.record(model, scene, stat),
    }
    return { model, config: selected }
  }
}
