import { useEffect, useState } from 'react'
import { ArrowRight, ClipboardList, Globe, Pencil, Play, Plus, Smartphone, Trash2 } from 'lucide-react'
import type { LabStatus, RunSpec, RunSummary } from '../../contracts/lab.js'
import { routedModel, type ModelInfo, type ModelRoutes } from '../../contracts/models.js'
import { getPlatform, type Platform, type SavedTask } from '../../contracts/tasks.js'
import { Art } from './art.js'
import { History, Stats, Templates, type ListControls } from './overview.js'
import { api, draft, Modal, TargetIcon, targets, time } from './shared.js'

export function Dashboard({ runs, status }: { runs: RunSummary[], status: LabStatus }) {
  if (!runs.length) return <>
    <p className="intro">选择一个平台开始首次探索。内置示例使用本地规则，无需配置模型。</p>
    <div className="platform-stats">
      <a className="launch lilac welcome" href="#web" aria-label="进入 Web 探索">
        <Art phone={false}/>
        <div><h2><Globe/>Web 探索</h2>
          <p>在选物商店搜索商品、切换规格。</p>
          <span className="button launch-now">进入 Web 探索<ArrowRight/></span>
        </div>
      </a>
      <a className="launch mint welcome" href="#android" aria-label="进入 Android 探索">
        <Art phone/>
        <div><h2><Smartphone/>Android 探索</h2>
          <p>在野径 App 筛选路线，无需真机。</p>
          <span className="button launch-now">进入 Android 探索<ArrowRight/></span>
        </div>
      </a>
    </div>
    <section className="panel first-review">
      <h2>如何查看测试结果？</h2>
      <p>探索结束后，打开「探索结果」查看各入口的反馈，点击「查看证据」对比操作前后的界面。</p>
      <a className="link" href="#web/templates">用 T100 比价体验断言检查<ArrowRight/></a>
    </section>
  </>
  return <>
    <Stats runs={runs} status={status}/>
    <div className="platform-stats">
      {(['web','android'] as const).map(platform => {
        const list = runs.filter(r => getPlatform(r.spec.target) === platform)
        const phone = platform === 'android'
        const Icon = phone ? Smartphone : Globe
        const counts = [
          ['流程完成', list.filter(r => r.status === 'completed').length, 'completed'],
          ['运行中', list.filter(r => r.status === 'running').length, 'running'],
          ['已阻塞', list.filter(r => r.status === 'blocked').length, 'blocked'],
          ['其他', list.filter(r => !['running', 'completed', 'blocked'].includes(r.status)).length, 'other'],
        ] as const
        return <section className={'panel summary-panel ' + platform} key={platform}>
          <div className="panel-title">
            <h2 className="row"><Icon/>{phone ? 'Android' : 'Web'} 运行概况</h2>
            <a className="link" href={'#' + platform} aria-label={phone ? '进入 Android 探索' : '进入 Web 探索'}>进入探索<ArrowRight/></a>
          </div>
          {list.length ? <div className="summary-body">
            <div className="summary-caption"><a href={'#' + platform + '/runs'} className="row" aria-label={'查看 ' + (phone ? 'Android' : 'Web') + ' 运行记录'}>
              <strong>{list.length} 次运行</strong><ArrowRight/></a>
              <small>最近 {time(list[0].createdAt)}</small>
            </div>
            <div className="summary-bar" aria-hidden="true">
              {counts.map(([label,count,key]) => count > 0 && <i className={key} key={label} style={{ flex: count }}/>)}
            </div>
            <div className="summary-legend">{counts.map(([label,count,key]) =>
              <span key={label} title={key === 'other' ? '已取消、已达限制或执行异常' : undefined}>
                <i className={key}/>{label} <b>{count}</b>
              </span>)}
            </div>
          </div> : <p className="summary-empty">{phone ? '还没有 Android 记录。可先体验野径路线探索。' : '还没有 Web 记录。可先体验选物商店。'}</p>}
        </section>
      })}
    </div>
    <History runs={runs} all={false}/>
  </>
}

type Actions = {
  configure: (spec: RunSpec, controls?: string[], taskId?: string) => void
  launch: (spec: RunSpec) => Promise<void>
  models?: ModelInfo[]
  routes?: Partial<ModelRoutes>
  busy: boolean
}

interface ExploreProps extends Actions {
  platform: Platform
  page: string
  revision: number
  runs: RunSummary[]
  historyControls?: ListControls
}

export function Explore({ platform, page, revision, runs, historyControls, ...actions }: ExploreProps) {
  const phone = platform === 'android'
  const Icon = phone ? Smartphone : Globe
  const demo = draft(phone ? 'android-demo' : 'web-demo')
  const scoped = runs.filter(r => getPlatform(r.spec.target) === platform)
  const tabs = { tasks: '我的任务', templates: '实验模板', runs: '运行记录' }
  const selected = page === 'runs' || page === 'templates' ? page : 'tasks'
  return <>
    <div className="page-title">
      <h1>{phone ? 'Android 探索' : 'Web 探索'}</h1>
      <button className="button primary" onClick={() => actions.configure(draft(platform))}>
        <Plus/>{phone ? '新建 Android 任务' : '新建 Web 任务'}
      </button>
    </div>
    {selected === 'tasks' && <section className={'launch ' + (phone ? 'mint' : 'lilac')}>
      <Art phone={phone}/>
      <div className="launch-copy">
        <h2><Icon/>{phone ? '野径 App · 路线探索' : '选物商店 · 功能探索'}</h2>
        <p>{phone ? '内置示例，无需连接手机' : '内置示例，无需安装浏览器'}</p>
        <div className="row">
          <button className="button launch-now" disabled={actions.busy} onClick={() => actions.launch(demo)}>
            <Play fill="currentColor"/>运行示例
          </button>
          <button className="button soft" onClick={() => actions.configure(demo)}>调整配置<ArrowRight/></button>
        </div>
      </div>
    </section>}
    <div className="tab-strip">
      {Object.entries(tabs).map(([key, label]) => <a key={key} href={'#' + platform + (key === 'tasks' ? '' : '/' + key)}
        aria-current={selected === key ? 'page' : undefined}>{label}</a>)}
      {phone && <a className="link" href="#devices">设备管理<ArrowRight/></a>}
    </div>
    {selected === 'templates' ? <Templates {...actions} platform={platform}/> :
      selected === 'runs' ? <History runs={scoped} all configure={actions.configure} scope={platform} controls={historyControls}/> :
      <TaskList platform={platform} revision={revision} {...actions}/>}
  </>
}

function TaskList({ platform, revision, configure, launch, busy, models = [], routes = {} }: Actions & { platform: Platform, revision: number }) {
  const [tasks, setTasks] = useState<SavedTask[]>()
  const [remove, setRemove] = useState<Pick<SavedTask, 'id' | 'spec'>>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let live = true
    setError('')
    api<SavedTask[]>('tasks?platform=' + platform).then(rows => {
      if (live) setTasks(rows)
    }).catch(err => { if (live) setError(err.message) })
    return () => { live = false }
  }, [platform, revision, retry])
  const confirm = async () => {
    if (!remove || pending) return
    setPending(true)
    try {
      await api('tasks/' + remove.id, undefined, 'DELETE')
      setTasks(list => list?.filter(item => item.id !== remove.id))
      setRemove(undefined)
    } catch (err) { setError((err as Error).message) }
    finally { setPending(false) }
  }
  const close = () => { if (!pending) { setRemove(undefined); setError('') } }
  if (error && !remove) return <div className="notice red">{error}<button onClick={() => setRetry(retry + 1)}>重试</button></div>
  if (!tasks) return <div className="panel empty">正在读取任务…</div>
  if (!tasks.length) return <div className="panel empty">
    <ClipboardList/><h3>还没有保存的{platform === 'web' ? ' Web ' : ' Android '}任务</h3>
    <p>创建探索任务时选择「保存任务」，下次可以直接复用配置。</p>
    <button className="link" onClick={() => configure(draft(platform))}><Plus/>新建探索任务</button>
  </div>
  return <section className="panel task-list">
    {tasks.map(({ id, spec, updatedAt }) => {
      const actor = spec.actor === 'model' ? routedModel(models, routes, 'actor', spec.modelId) : undefined
      return <div className="task-row" key={id}>
      <TargetIcon spec={spec}/>
      <div className="task-meta">
        <strong>{spec.name}</strong>
        <small>{targets[spec.target]} · {spec.packageName ?? spec.url ?? (platform === 'web' ? '选物商店' : '野径')}</small>
      </div>
      <div>
        {spec.actor === 'model' ? actor ? <span title={actor.providerName + ' / ' + actor.model}>{actor.name} · 可能收费</span> : '请重新选模型' : '本地规则'}
        <small>{spec.target.endsWith('-demo') ? '最多 ' + spec.maxSteps + ' 步' : spec.allow.length ? '允许点击 ' + spec.allow.length + ' 项' : '仅观察'}</small>
      </div>
      <small>更新于 {time(updatedAt)}</small>
      <div className="row task-controls">
        <button className="button" disabled={busy || (spec.actor === 'model' && !actor)}
          onClick={() => launch(actor ? { ...spec, modelId: actor.id } : spec)}><Play/>运行</button>
        <button className="icon" title="编辑任务" aria-label={'编辑 ' + spec.name} onClick={() => configure(spec, [], id)}><Pencil/></button>
        <button className="icon" title="删除任务" aria-label={'删除 ' + spec.name} onClick={() => setRemove({ id, spec })}><Trash2/></button>
      </div>
    </div>})}
    {remove && <Modal title="删除任务" close={close}>
      <div className="form-body">
        <p>确认删除「{remove.spec.name}」吗？已产生的运行记录和回放会保留。</p>
        {error && <div className="notice red" role="alert">{error}</div>}
      </div>
      <div className="form-footer">
        <button className="button" onClick={close}>取消</button>
        <button className="button danger" disabled={pending} onClick={confirm}>确认删除</button>
      </div>
    </Modal>}
  </section>
}
