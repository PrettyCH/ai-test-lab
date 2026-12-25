import { useState } from 'react'
import type { ModelCapability, ModelInfo, ModelInput, ProviderInfo, ProviderInput } from '../../contracts/models.js'

const capabilities: Record<ModelCapability, string> = { text: '文本', reasoning: '推理', vision: '视觉' }
export function capabilityName(value: ModelCapability) {
  return capabilities[value]
}

function read(form: FormData, name: string) {
  return String(form.get(name) ?? '').trim()
}

// Only providers own API keys. Omit unchanged credentials entirely.
export function providerInput(form: FormData, item?: ProviderInfo): ProviderInput {
  const input: ProviderInput = { name: read(form, 'name'), protocol: 'openai', endpoint: read(form, 'endpoint') }
  if (!input.name) throw new Error('请填写服务商名称')
  let url: URL
  try { url = new URL(input.endpoint) } catch { throw new Error('请填写完整的服务地址') }
  if (!/^https?:\/\//i.test(input.endpoint) || url.username || url.password || /[\s\\?#]/.test(input.endpoint)
      || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('请填写完整的 HTTPS 或本机 HTTP 地址，去除凭据、查询参数和片段')
  }
  const key = read(form, 'apiKey')
  if (item?.hasKey && form.has('clearKey')) {
    input.clearKey = true
  } else if (key) {
    if (!/^[!-~]{1,4096}$/.test(key)) throw new Error('API Key 只能包含可见的 ASCII 字符，请检查空格或换行')
    input.apiKey = key
  } else if (item?.hasKey && item.endpoint !== input.endpoint) {
    throw new Error('服务地址已更改，请重新输入 API Key 或明确清除原密钥')
  }
  return input
}

export function ProviderFields({ item, linked }: { item?: ProviderInfo, linked: number }) {
  const [endpoint, setEndpoint] = useState(item?.endpoint ?? '')
  const [clear, setClear] = useState(false)
  const changed = item?.hasKey && endpoint.trim() !== item.endpoint
  return <div className="form-body">
    <label>服务商名称<input name="name" required maxLength={80} defaultValue={item?.name}
      placeholder="例如，团队测试服务或本机模型" autoComplete="off"/></label>
    <label>服务地址
      <input name="endpoint" type="url" required maxLength={2048} value={endpoint}
        onChange={event => setEndpoint(event.target.value)} autoComplete="off" spellCheck={false} autoCapitalize="off"
        placeholder="https://example.com/v1/chat/completions"/>
      <span className="hint">填写兼容 OpenAI Chat Completions 的完整接口地址，支持 HTTPS 和本机 HTTP。请勿在地址中填写密钥。</span>
    </label>
    <div>
      <label>API Key
        <input key={endpoint + String(clear)} name="apiKey" type="password" maxLength={4096} autoComplete="new-password"
          placeholder={clear ? '保存后将清除原密钥' : changed ? '请填写新地址对应的密钥' : item?.hasKey ? '留空保留原密钥' : '可选，无需鉴权时留空'}
          disabled={clear} required={changed && !clear} spellCheck={false}/>
      </label>
      {item?.hasKey && <label className="catalog-clear"><input type="checkbox" name="clearKey" checked={clear}
        onChange={event => setClear(event.target.checked)}/>清除已保存的密钥</label>}
      {changed && !clear && <small className="catalog-warning">更换地址后请重新输入密钥，或勾选清除原密钥。</small>}
    </div>
    <p className="hint">密钥加密保存在本机。登录此工作台账号的人都可以调用该服务，请勿共享账号。{linked > 0 && '修改服务地址或密钥将影响该服务商下的 ' + linked + ' 个模型。'}</p>
  </div>
}

export function modelInput(form: FormData): ModelInput {
  const name = read(form, 'name')
  const model = read(form, 'model')
  const providerId = read(form, 'providerId')
  const currency = read(form, 'currency')
  if (!providerId || !name || !model) throw new Error('请选择服务商并填写模型名称和 ID')
  if (currency !== 'CNY' && currency !== 'USD') throw new Error('请选择计价币种')
  const selected = form.getAll('capabilities')
  const keys = (Object.keys(capabilities) as ModelCapability[]).filter(key => selected.includes(key))
  if (!keys.length) throw new Error('请至少选择一项模型能力')
  const input: ModelInput = { providerId, name, model, capabilities: keys, currency }
  for (const field of ['inputPrice', 'outputPrice'] as const) {
    const raw = read(form, field)
    if (raw === '') continue
    const value = Number(raw)
    if (!Number.isFinite(value) || value < 0 || value > 1e9) throw new Error('单价应为 0 至 10 亿的数字')
    input[field] = value
  }
  return input
}

export function ModelFields({ item, providers, providerId }: {
  item?: ModelInfo, providers: ProviderInfo[], providerId?: string
}) {
  const [selected, setSelected] = useState(item?.providerId ?? providerId ?? (providers.length === 1 ? providers[0].id : ''))
  const provider = providers.find(row => row.id === selected)
  return <div className="form-body">
    <label>服务商<select name="providerId" required value={selected} onChange={e => setSelected(e.target.value)}>
      <option value="">请选择已配置的服务商</option>
      {providers.map(p => <option key={p.id} value={p.id}>{p.name} · {new URL(p.endpoint).host}</option>)}
    </select>
      {provider && <span className="hint catalog-address">{provider.endpoint} · {provider.hasKey ? '使用此服务商的密钥' : '未填写密钥'}</span>}
    </label>
    <div className="fields catalog-fields">
      <label>显示名称<input name="name" required maxLength={80} defaultValue={item?.name}
        placeholder="例如，日常测试" autoComplete="off"/></label>
      <label>模型 ID<input name="model" required maxLength={200} defaultValue={item?.model}
        placeholder="按服务商提供的 ID 填写" autoComplete="off" spellCheck={false} autoCapitalize="off"/></label>
    </div>
    <fieldset className="catalog-capabilities">
      <legend>模型能力</legend>
      <div>{(Object.keys(capabilities) as ModelCapability[]).map(key =>
        <label key={key}><input type="checkbox" name="capabilities" value={key}
          defaultChecked={item ? item.capabilities.includes(key) : key === 'text'}/>{capabilities[key]}</label>)}</div>
      <span className="hint">按服务商声明的实际能力多选。图片分析需要视觉能力。首次添加的文本或推理模型会设为默认。</span>
    </fieldset>
    <div className="fields catalog-fields">
      <label>计价币种<select name="currency" defaultValue={item?.currency ?? 'CNY'}>
        <option value="CNY">人民币 CNY</option><option value="USD">美元 USD</option>
      </select></label>
      <label>输入单价<input name="inputPrice" type="number" inputMode="decimal" min="0" max="1000000000" step="any" placeholder="未设置" defaultValue={item?.inputPrice}/></label>
      <label>输出单价<input name="outputPrice" type="number" inputMode="decimal" min="0" max="1000000000" step="any" placeholder="未设置" defaultValue={item?.outputPrice}/></label>
    </div>
    <p className="hint">按每百万 Token 填写价格，留空表示未知。价格仅用于估算后续调用费用。</p>
  </div>
}
