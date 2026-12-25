import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, Play, RefreshCw, Save } from 'lucide-react'
import type { LabStatus, RunSpec } from '../../contracts/lab.js'
import { routedModel, supports, type ModelInfo, type ModelRoutes } from '../../contracts/models.js'
import { getPlatform } from '../../contracts/tasks.js'
import { draft, Modal, scenarios, targets } from './shared.js'

interface Props {
  initial: RunSpec
  choices?: string[]
  status: LabStatus
  models?: ModelInfo[]
  routes?: Partial<ModelRoutes>
  close: () => void
  refresh: () => void
  start: (spec: RunSpec) => Promise<void>
  save?: (spec: RunSpec) => Promise<void>
  editing?: boolean
  running?: boolean
  busy: boolean
  error: string
}

function formDraft(spec: RunSpec) {
  return {
    spec, allow: spec.allow.join('\n'), maxSteps: String(spec.maxSteps),
    timeout: String(spec.timeoutMs / 1000), settleMs: String(spec.settleMs),
  }
}

type Issue = { field: string, message: string }

function validationIssue(form: HTMLFormElement, spec: RunSpec, allowed: string[]): Issue | undefined {
  if (!spec.name.trim()) return { field: 'name', message: '请填写任务名称' }
  if (spec.target === 'web') {
    let url: URL
    try { url = new URL(spec.url ?? '') }
    catch { return { field: 'url', message: '请填写完整的测试地址，例如 https://example.test/' } }
    if (!/^https?:$/.test(url.protocol)) {
      return { field: 'url', message: '请填写以 http:// 或 https:// 开头的测试地址' }
    }
    if (url.username || url.password) return { field: 'url', message: '请移除测试地址中的账号和密码' }
    if (url.search || url.hash) return { field: 'url', message: '请移除测试地址中的查询参数或片段（? 或 # 及其后面的内容）' }
  }
  if (spec.target === 'android' && !/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(spec.packageName?.trim() ?? '')) {
    return { field: 'packageName', message: '请填写完整的应用包名，例如 com.example.app' }
  }
  if (allowed.length > 80 || allowed.some(name => name.length > 160)) {
    return { field: 'allow', message: '最多允许 80 个控件，每个控件名称最多 160 个字符' }
  }
  if (spec.mode === 'explore' && !spec.goal.trim()) return { field: 'goal', message: '请填写探索目标' }
  const limit = form.querySelector<HTMLInputElement>('.advanced input:invalid')
  if (limit) {
    const field = limit.name
    return { field, message: field === 'maxSteps' ? '动作上限应为 1 到 300 的整数' :
      field === 'timeout' ? '超时应为 0.001 到 600 秒，最多保留三位小数' : '动作后等待应为 0 到 10000 毫秒的整数' }
  }
}

export function Configure({ initial, choices = [], models = [], routes = {}, status, close, start, refresh, busy, error, save, editing, running }: Props) {
  const [current, setCurrent] = useState(() => formDraft(initial))
  const drafts = useRef<Partial<Record<RunSpec['target'], typeof current>>>({})
  const [issue, setIssue] = useState<Issue>()
  const [dismissed, setDismissed] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const { spec, allow } = current
  const edit = (patch: Partial<RunSpec>) => {
    const changed = 'url' in patch || 'browser' in patch || 'deviceId' in patch || 'packageName' in patch
    setCurrent({ ...current, spec: { ...spec, ...patch }, allow: changed ? '' : allow })
  }
  const setAllow = (allow: string) => setCurrent({ ...current, allow })
  const clearError = () => { setIssue(undefined); setDismissed(true) }
  const field = (name: string) => issue?.field === name
    ? { name, 'aria-invalid': true, 'aria-describedby': 'config-error' }
    : { name }
  useLayoutEffect(() => {
    if (!issue) return
    const control = form.current?.elements.namedItem(issue.field)
    if (!(control instanceof HTMLElement)) return
    const details = control.closest('details')
    if (details) details.open = true
    control.focus({ preventScroll: true })
    control.scrollIntoView({ block: 'center' })
  }, [issue])
  const { target, mode } = spec
  const site = target === 'web'
  const phone = target === 'android'
  const check = mode === 'check'
  const platform = getPlatform(initial.target)
  const title = check ? '配置 T100 比价' : (editing ? '编辑' : '新建') + (platform === 'web' ? ' Web ' : ' Android ') + '探索任务'
  const devices = status.devices.filter(d => d.state === 'device')
  const selected = devices.find(d => d.id === spec.deviceId)
  const allowed = [...new Set(allow.split('\n').map(v => v.trim()).filter(Boolean))]
  const sameTarget = target === initial.target && spec.url === initial.url && spec.packageName === initial.packageName
    && spec.deviceId === initial.deviceId && spec.browser === initial.browser
  const compatible = models.filter(m => supports(m, 'actor'))
  const byRoute = routedModel(models, routes, 'actor')
  const selectedModel = routedModel(models, routes, 'actor', spec.modelId)
  const actorUnavailable = spec.actor === 'model' && (!selectedModel || phone)
  const warning = issue?.message || (!dismissed && error) || (actorUnavailable && '当前模型不可用，请重新配置或切换本地规则。')
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const saveOnly = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'save'
    if (busy || actorUnavailable || (phone && !selected) || (!saveOnly && running)) return
    const invalid = validationIssue(event.currentTarget, spec, allowed)
    setIssue(invalid)
    if (invalid) return
    setDismissed(false)
    const action = saveOnly && save && !check ? save : start
    void action({
      ...spec,
      modelId: spec.actor === 'model' ? (saveOnly ? spec.modelId : selectedModel?.id) : undefined,
      allow: phone || site ? allowed : [],
      maxSteps: Number(current.maxSteps), settleMs: Number(current.settleMs),
      timeoutMs: Math.round(Number(current.timeout) * 1000),
    })
  }
  return <Modal title={title} close={() => { if (!busy) close() }}>
    <form className="config-form" ref={form} noValidate onSubmit={submit} onChange={clearError}>
      <div className="form-body">
        {!check && <div>
          <div className="label">测试目标</div>
          <div className="segment">{(Object.keys(targets) as RunSpec['target'][]).filter(key => getPlatform(key) === platform).map(key =>
            <button type="button" key={key} aria-pressed={target === key} onClick={() => {
              if (target === key) return
              drafts.current[target] = current
              const customName = spec.name === draft(target).name ? undefined : spec.name
              setCurrent(drafts.current[key] ?? formDraft(draft(key, customName)))
              clearError()
              if (key === 'android') refresh()
            }}>{targets[key]}</button>)}</div>
        </div>}
        <label>任务名称<input {...field('name')} required maxLength={80} value={spec.name} onChange={e => edit({ name: e.target.value })}/></label>
        {target === 'web-demo' && <div className="fields">
          <label>测试场景<select value={spec.scenario} onChange={e => edit({ scenario: e.target.value as RunSpec['scenario'] })}>
            {Object.entries(scenarios).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
          </select></label>
        </div>}
        {site && <>
          <label>测试地址<input {...field('url')} type="url" required maxLength={1500} value={spec.url ?? ''} placeholder="https://your-test-site.example/" onChange={e => edit({ url: e.target.value })}/></label>
          <label>浏览器<select value={spec.browser} onChange={e => edit({ browser: e.target.value as RunSpec['browser'] })}>
            <option value="chrome">本机 Chrome</option><option value="chromium">Chromium</option>
            <option value="firefox">Firefox</option><option value="webkit">WebKit</option>
          </select></label>
          <p className="hint">使用已安装的浏览器内核，在独立会话中仅允许同源 GET。地址需去掉查询参数、凭据和片段。</p>
        </>}
        {phone && <>
          <div className="row end">
            <label className="grow">已授权设备<select required value={selected?.id ?? ''} onChange={e => edit({ deviceId: e.target.value })}>
              <option value="">{devices.length ? '请选择设备' : '暂无在线设备'}</option>
              {devices.map(d => <option key={d.id} value={d.id}>{d.name} · {d.id.slice(-6)}</option>)}
            </select></label>
            <button type="button" className="button" onClick={refresh}><RefreshCw/>刷新</button>
          </div>
          <label>前台应用包名<input {...field('packageName')} required maxLength={190} placeholder="com.example.app" value={spec.packageName ?? ''} onChange={e => edit({ packageName: e.target.value })}/></label>
          <p className="hint">{status.deviceError || '请授权 USB 调试，保持设备解锁，并打开目标测试应用。仅在当前分支操作，不重置应用。'}</p>
        </>}
        {(site || phone) && <label>允许点击的控件名称
          <textarea {...field('allow')} value={allow} rows={3} placeholder={'每行一个完整名称，留空时只观察页面'} onChange={e => setAllow(e.target.value)}/>
          <span className="hint">仅使用已获授权的测试环境。名称按整项匹配，轨迹会保存控件文字，请使用脱敏数据。遇到身份验证会停止。</span>
        </label>}
        {(site || phone) && sameTarget && choices.length > 0 && <fieldset className="choices">
          <legend>从上次观察的入口中选择</legend>
          {choices.map(name => <label key={name}>
            <input type="checkbox" checked={allowed.includes(name)} onChange={e => {
              setAllow((e.target.checked ? [...allowed, name] : allowed.filter(item => item !== name)).join('\n'))
            }}/>{name}
          </label>)}
        </fieldset>}
        {!check && <div className="fields">
          <label>规划策略<select disabled={phone} value={spec.planner} onChange={e => edit({ planner: e.target.value as RunSpec['planner'] })}>
            <option value="dynamic">动态探索 · 可回起点</option><option value="local">仅当前分支</option>
          </select></label>
          <label>动作决策<select disabled={phone} value={spec.actor} onChange={e => edit({ actor: e.target.value as RunSpec['actor'], modelId: undefined })}>
            <option value="rules">本地规则</option>
            <option value="model" disabled={!compatible.length || phone}>{phone ? '真机仅限规则' : compatible.length ? '模型决策' : '决策模型未配置'}</option>
          </select></label>
        </div>}
        {spec.actor === 'model' && <label>决策模型<select value={spec.modelId ?? ''} onChange={e => edit({ modelId: e.target.value || undefined })}>
          {spec.modelId && !selectedModel && <option value={spec.modelId} disabled>原模型不可用</option>}
          <option value="" disabled={!byRoute}>{byRoute ? '跟随探索决策路由 · ' + byRoute.name : '请选择决策模型'}</option>
          {compatible.map(m => <option key={m.id} value={m.id}>{m.name} · {m.providerName} / {m.model}</option>)}
        </select>
          {selectedModel && <span className="hint">运行时可能多次调用 {selectedModel.providerName} 的 {selectedModel.model}，费用由服务商收取。</span>}
        </label>}
        {!check && <label>探索目标<textarea {...field('goal')} required maxLength={500} rows={2} value={spec.goal} onChange={e => edit({ goal: e.target.value })}/>
          <span className="hint">{spec.actor === 'model' ? '目标、页面标题、候选控件及近期动作会发往所选模型。' : '本地规则仅记录目标，按控件状态和规划策略决定操作顺序。'}</span></label>}
        {check && <p className="hint">按固定流程搜索 T100，比较同一黑色规格的列表与详情普通售价。</p>}
        <details key={target} className="advanced">
          <summary><ChevronDown/>运行限制</summary>
          <div className="fields">
            <label>动作上限<input {...field('maxSteps')} type="number" required min="1" max="300" value={current.maxSteps} onChange={e => setCurrent({ ...current, maxSteps: e.target.value })}/></label>
            <label>超时（秒）<input {...field('timeout')} type="number" required min="0.001" max="600" step="0.001" value={current.timeout} onChange={e => setCurrent({ ...current, timeout: e.target.value })}/></label>
            <label>动作后等待（毫秒）<input {...field('settleMs')} type="number" required min="0" max="10000" value={current.settleMs} onChange={e => setCurrent({ ...current, settleMs: e.target.value })}/></label>
          </div>
        </details>
      </div>
      <div className="form-footer">
        {running && <p className="hint">已有任务运行中，请在结束后运行新任务。</p>}
        {warning && <div id="config-error" className="notice red" role="alert">{warning}</div>}
        <button type="button" className="button" disabled={busy} onClick={close}>取消</button>
        {!check && save && <button type="submit" value="save" className="button" disabled={busy || actorUnavailable || (phone && !selected)}>
          <Save/>{editing ? '保存更改' : '保存任务'}
        </button>}
        <button type="submit" value="run" className="button primary" disabled={running || busy || actorUnavailable || (phone && !selected)}>
          <Play/>{(phone || site) && !allow.trim() ? '仅观察' : editing ? '单次运行' : '开始运行'}
        </button>
      </div>
    </form>
  </Modal>
}

export function Guide({ close }: { close: () => void }) {
  return <Modal title="使用指南" close={close}>
    <div className="guide">
      <h3>从示例开始</h3>
      <p>从工作台进入 Web 探索或 Android 探索，点击「运行示例」。保存任务会保留配置，直接运行只记录本次执行。L2 探索只判断入口是否产生预期变化。若要验证业务结果，可在 Web 探索的实验模板中运行 T100 比价。</p>
      <h3>接入测试环境</h3>
      <p>Web 可使用本机 Chrome，也可先运行 <code>pnpm exec playwright install chromium</code>。Android 依赖 Python 3 与 adb，在设备管理中查看连接步骤。外部目标默认只观察，只有明确允许的控件才可点击。</p>
      <h3>模型决策</h3>
      <p>在「模型管理」添加自己的兼容服务和模型，可为人物、任务、运行分析、图片分析和探索决策分别指定模型。工作台没有内置密钥，连接测试也会发送请求。图片仅在主动上传并发送时交给所选服务。Android 真机探索仅允许本地规则。</p>
      <h3>记录与隐私</h3>
      <p>工作台使用本机 SQLite 数据库 <code>output/lab.sqlite</code> 保存账号、任务、运行与事件。退出登录不会取消运行。回放只读取记录，不会再次触发动作。轨迹与导出的 JSON 可能包含页面信息，请在分享前检查。</p>
    </div>
  </Modal>
}
