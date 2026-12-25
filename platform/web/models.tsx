import { useEffect, useState, type FormEvent } from 'react'
import { Boxes, ChartNoAxesCombined, CircleCheck, Globe, Image, KeyRound, LoaderCircle, MessagesSquare,
  MousePointerClick, Pencil, PlugZap, Plus, RefreshCw, Route, Save, Server, Star, Trash2 } from 'lucide-react'
import { sceneLabels, supports, type ModelInfo, type ModelRoutes, type ModelScene, type ProviderInfo } from '../../contracts/models.js'
import { capabilityName, ModelFields, modelInput, ProviderFields, providerInput } from './model-forms.js'
import { Usage } from './model-usage.js'
import { api, duration, Modal } from './shared.js'

type Props = { models: ModelInfo[], refresh: () => Promise<void> }
type Dialog =
  | { kind: 'provider', item?: ProviderInfo }
  | { kind: 'model', item?: ModelInfo, providerId?: string }
  | { kind: 'delete', path: 'providers' | 'models', item: ProviderInfo | ModelInfo }
type TestResult = { id: string, success: boolean, message: string }
const tabs = {
  providers: ['服务商', Server],
  models: ['模型列表', Boxes],
  routes: ['场景路由', Route],
  usage: ['调用统计', ChartNoAxesCombined],
} as const
type Tab = keyof typeof tabs
const scenes = {
  chat: [MessagesSquare, '协助创建测试人物和完善画像'],
  task: [Pencil, '根据需求生成探索任务草稿'],
  analysis: [ChartNoAxesCombined, '根据选中运行的摘要分析数据'],
  actor: [MousePointerClick, '为启用模型决策的任务选择动作'],
  vision: [Image, '分析用户提交的图片，仅支持视觉模型'],
} as const

export function SceneRoute({ scene, models, selected, save, busy }: {
  scene: ModelScene, models: ModelInfo[], selected: string | null, busy: boolean,
  save: (scene: ModelScene, modelId: string | null) => void,
}) {
  const [value, setValue] = useState(selected ?? '')
  const options = models.filter(item => supports(item, scene))
  const fallback = options.find(item => item.isDefault)
  const [Icon, hint] = scenes[scene]
  return <div className="catalog-route">
    <span className={'icon-tile ' + (scene === 'vision' ? 'green' : 'purple')}><Icon/></span>
    <div><h3>{sceneLabels[scene]}</h3><small>{hint}</small></div>
    <div className="catalog-select">
      <select value={value} disabled={busy || (!selected && !options.length)}
        aria-label={sceneLabels[scene] + '使用的模型'} onChange={e => setValue(e.target.value)}>
        <option value="">{scene === 'vision' ? '使用时手动选择' : fallback ? '跟随默认 · ' + fallback.name : '未配置默认模型'}</option>
        {options.map(model => <option value={model.id} key={model.id}>{model.name} · {model.providerName} / {model.model}</option>)}
      </select>
      <button className="button" aria-label={'保存' + sceneLabels[scene] + '路由'} disabled={busy || value === (selected ?? '')}
        onClick={() => save(scene, value || null)}>保存</button>
    </div>
  </div>
}

export function Models({ models, refresh }: Props) {
  const [tab, setTab] = useState<Tab>('providers')
  const [providers, setProviders] = useState<ProviderInfo[]>()
  const [routes, setRoutes] = useState<ModelRoutes>()
  const [revision, setRevision] = useState(0)
  const [dialog, setDialog] = useState<Dialog>()
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState('')
  const [result, setResult] = useState<TestResult>()
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setLoadError('')
    Promise.all([api<ProviderInfo[]>('providers', undefined, 'GET', signal), api<ModelRoutes>('routes', undefined, 'GET', signal)])
      .then(([list, scenes]) => {
        if (signal.aborted) return
        setProviders(list)
        setRoutes(scenes)
      }).catch(err => { if (!signal.aborted) setLoadError(err.message) })
    return () => controller.abort()
  }, [revision])

  function open(next?: Dialog) {
    if (busy) return
    setError('')
    setNotice('')
    setDialog(next)
  }

  function select(next: Tab) {
    open()
    setTab(next)
  }

  async function change(write: () => Promise<unknown>, message: string, next?: Tab) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await write()
      setDialog(undefined)
      setResult(undefined)
      setNotice(message)
      if (next) setTab(next)
      setRevision(v => v + 1)
      await refresh()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (dialog?.kind === 'provider') {
      const item = dialog.item
      void change(() => api(item ? 'providers/' + item.id : 'providers', providerInput(data, item), item ? 'PUT' : 'POST'),
        item ? '已更新服务商配置' : '已添加服务商，可以为它添加模型。', 'providers')
    } else if (dialog?.kind === 'model') {
      const item = dialog.item
      void change(() => api(item ? 'models/' + item.id : 'models', modelInput(data), item ? 'PUT' : 'POST'),
        item ? '模型配置已更新' : '已添加模型，可测试连接或配置场景路由。', 'models')
    }
  }

  async function probe(id: string) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    setResult(undefined)
    setTesting(id)
    try {
      const { durationMs } = await api<{ durationMs: number }>('models/' + id + '/test', {})
      setResult({ id, success: true, message: '连接成功 · ' + duration(durationMs) })
    } catch (err) {
      setResult({ id, success: false, message: (err as Error).message })
    } finally {
      setTesting('')
      setBusy(false)
    }
  }

  const addProvider = <button className="button primary" disabled={busy} onClick={() => open({ kind: 'provider' })}><Plus/>添加服务商</button>
  const addModel = <button className="button primary" disabled={busy} onClick={() => open({ kind: 'model' })}><Plus/>添加模型</button>
  const feedback = error && <div role="alert" className="notice red">{error}</div>
  const linked = (id: string) => models.filter(model => model.providerId === id).length
  return <>
    <div className="page-title">
      <div><h1>模型管理</h1><p className="catalog-subtitle">使用自己的服务商账号或本机模型。外部调用费用由你的服务商结算。</p></div>
      {tab === 'providers' && !!providers?.length && addProvider}
      {tab === 'models' && !!providers?.length && !!models.length && addModel}
    </div>
    <div className="catalog-tabs" role="group" aria-label="模型管理功能">
      {(Object.keys(tabs) as Tab[]).map(key => {
        const [name, Icon] = tabs[key]
        return <button key={key} type="button" aria-pressed={tab === key} disabled={busy} onClick={() => select(key)}><Icon/>{name}</button>
      })}
    </div>
    {!dialog && feedback}
    {notice && <div role="status" className="notice green">{notice}</div>}
    {tab === 'usage' ? <Usage/> : loadError ? <div role="alert" className="notice red">{loadError}
      <button className="link" onClick={() => setRevision(v => v + 1)}><RefreshCw/>重新加载</button></div> :
    !providers || !routes ? <div className="empty panel">正在读取配置…</div> :
    tab === 'routes' ? <section className="panel catalog">
      <div className="panel-title"><h2>场景路由</h2><small>手动指定的模型优先。调用失败时不会自动切换。</small></div>
      {(Object.keys(scenes) as ModelScene[]).map(scene =>
        <SceneRoute key={scene + routes[scene]} scene={scene} selected={routes[scene]} models={models} busy={busy}
          save={(scene, modelId) => change(() => api('routes', { scene, modelId }, 'PUT'), '已保存「' + sceneLabels[scene] + '」的模型选择')}/>)}
      <div className="catalog-footer">
        <small>各场景仅列出能力匹配的模型。真机操作使用本地规则。</small>
        <button className="link" disabled={busy} onClick={() => select('models')}>管理模型</button>
      </div>
    </section> :
    !providers.length ? <section className="panel empty catalog-empty">
      <span className="icon-tile purple"><Server/></span>
      <h2>先连接你的模型服务</h2>
      <p>填写服务商的接口地址和 API Key，再添加模型。<br/>本机服务无需鉴权时可留空密钥。未配置模型也能运行本地规则和示例。</p>
      {addProvider}
    </section> :
    tab === 'providers' ? <section className="panel catalog">
      <div className="panel-title"><h2>已配置的服务商 <span>{providers.length}</span></h2><small>同一服务商下的模型共用地址与密钥。</small></div>
      {providers.map(item => <article key={item.id} className="catalog-item">
        <span className="icon-tile blue"><Globe/></span>
        <div className="catalog-info">
          <div className="catalog-name"><h3>{item.name}</h3><span className="badge gray">{linked(item.id)} 个模型</span></div>
          <div className="catalog-meta"><small>OpenAI 兼容</small><small><KeyRound/>{item.hasKey ? '已配置密钥' : '无密钥'}</small></div>
          <small className="catalog-address">{item.endpoint}</small>
        </div>
        <div className="catalog-actions">
          <button className="button" disabled={busy} onClick={() => open({ kind: 'model', providerId: item.id })}><Plus/>添加模型</button>
          <button className="icon" aria-label={'编辑服务商 ' + item.name} title="编辑" disabled={busy}
            onClick={() => open({ kind: 'provider', item })}><Pencil/></button>
          <button className="icon catalog-trash" aria-label={'删除服务商 ' + item.name} disabled={busy}
            title={linked(item.id) ? '请先移除或改绑关联模型' : '删除'} onClick={() => open({ kind: 'delete', path: 'providers', item })}><Trash2/></button>
        </div>
      </article>)}
    </section> : models.length ? <section className="panel catalog">
      <div className="panel-title"><h2>模型列表 <span>{models.length}</span></h2>
        <small>测试连接会发送简短请求，视觉模型会附带一张合成色块图，可能产生费用。</small>
      </div>
      {models.map(item => <article className="catalog-item" key={item.id}>
        <span className={'icon-tile ' + (item.isDefault ? 'purple' : 'gray')}><Boxes/></span>
        <div className="catalog-info">
          <div className="catalog-name"><h3>{item.name}</h3>
            {item.isDefault && <span className="badge purple"><Star/>默认模型</span>}
            {item.capabilities.map(key => <span className="badge gray" key={key}>{capabilityName(key)}</span>)}
          </div>
          <div className="catalog-meta"><code>{item.model}</code><small>{item.providerName}</small></div>
          <small className="catalog-address">{item.inputPrice == null && item.outputPrice == null ? '未配置单价' :
            '每百万 Token · 输入 ' + (item.inputPrice ?? '未知') + ' / 输出 ' + (item.outputPrice ?? '未知') + ' ' + item.currency}</small>
          {result?.id === item.id && <div className={'catalog-result ' + (result.success ? 'green' : 'red')} role="status">
            {result.success && <CircleCheck/>}{result.message}
          </div>}
        </div>
        <div className="catalog-actions">
          <button className="button" disabled={busy} onClick={() => probe(item.id)} aria-label={'测试连接 ' + item.name}>
            {testing === item.id ? <><LoaderCircle/>测试中…</> : <><PlugZap/>测试连接</>}
          </button>
          {!item.isDefault && supports(item, 'chat') && <button className="link" disabled={busy} aria-label={'将 ' + item.name + ' 设为默认'}
            onClick={() => change(() => api('models/' + item.id + '/default', {}), '已将「' + item.name + '」设为默认模型')}>设为默认</button>}
          <button className="icon" aria-label={'编辑模型 ' + item.name} title="编辑" disabled={busy}
            onClick={() => open({ kind: 'model', item })}><Pencil/></button>
          <button className="icon catalog-trash" aria-label={'删除模型 ' + item.name} title="删除" disabled={busy}
            onClick={() => open({ kind: 'delete', path: 'models', item })}><Trash2/></button>
        </div>
      </article>)}
    </section> : <section className="panel empty catalog-empty"><span className="icon-tile purple"><Boxes/></span>
      <h2>为服务商添加模型</h2><p>按服务商提供的模型 ID 填写，可为同一服务商配置多个模型。</p>
      {addModel}
    </section>}
    {dialog && dialog.kind !== 'delete' && providers && <Modal
      title={(dialog.item ? '编辑' : '添加') + (dialog.kind === 'provider' ? '服务商' : '模型')} close={() => open()}>
      <form className="config-form" onSubmit={save} autoComplete="off" method="post">
        {dialog.kind === 'provider'
          ? <ProviderFields item={dialog.item} linked={dialog.item ? linked(dialog.item.id) : 0}/>
          : <ModelFields item={dialog.item} providers={providers} providerId={dialog.providerId}/>}
        <div className="form-footer">
          {feedback}
          <button type="button" className="button" disabled={busy} onClick={() => open()}>取消</button>
          <button type="submit" className="button primary" disabled={busy}><Save/>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </Modal>}
    {dialog?.kind === 'delete' && <Modal title={dialog.path === 'providers' ? '删除服务商' : '删除模型'} close={() => open()}>
      {dialog.path === 'providers' && linked(dialog.item.id) > 0 ? <>
        <div className="form-body"><p>「{dialog.item.name}」仍有 {linked(dialog.item.id)} 个模型。请先移除这些模型或改绑其他服务商。</p></div>
        <div className="form-footer"><button className="button primary" onClick={() => select('models')}>查看模型列表</button></div>
      </> : dialog.path === 'models' && routes && Object.values(routes).includes(dialog.item.id) ? <>
        <div className="form-body"><p>「{dialog.item.name}」仍用于
          {(Object.keys(routes) as ModelScene[]).filter(key => routes[key] === dialog.item.id).map(key => sceneLabels[key]).join('、')}。请先修改关联路由。</p></div>
        <div className="form-footer"><button className="button primary" onClick={() => select('routes')}>修改场景路由</button></div>
      </> : <>
        <div className="form-body">
          <p>确认删除「{dialog.item.name}」吗？{dialog.path === 'providers'
            ? '服务地址和密钥将一并删除。' : '使用此模型的已保存任务将需要重新选择模型，历史记录会保留。'}</p>{feedback}
        </div>
        <div className="form-footer">
          <button type="button" className="button" disabled={busy} onClick={() => open()}>取消</button>
          <button type="button" className="button danger" disabled={busy}
            onClick={() => change(() => api(dialog.path + '/' + dialog.item.id, undefined, 'DELETE'), '已删除「' + dialog.item.name + '」')}>确认删除</button>
        </div>
      </>}
    </Modal>}
  </>
}
