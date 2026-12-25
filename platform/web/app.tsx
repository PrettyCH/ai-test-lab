import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Boxes, ChevronRight, CircleCheck, CircleHelp, Globe, History as HistoryIcon, LayoutDashboard,
  LogOut, Menu, MessagesSquare, MonitorSmartphone, RefreshCw, Settings2, Smartphone, X } from 'lucide-react'
import type { LabStatus, RunSpec, RunSummary } from '../../contracts/lab.js'
import type { ModelInfo, ModelRoutes } from '../../contracts/models.js'
import { getPlatform } from '../../contracts/tasks.js'
import { api } from './shared.js'
import { Account } from './account.js'
import { Configure, Guide } from './config.js'
import { defaultFilters, Devices, History, type ListControls } from './overview.js'
import { Dashboard, Explore } from './explore.js'
import { Detail } from './detail.js'
import { Chat } from './chat.js'
import { Models } from './models.js'
import './style.css'
import './workspace.css'
import './config.css'
import './models.css'
import './chat.css'

const views = {
  home: ['测试工作台', LayoutDashboard],
  chat: ['Chat 助手', MessagesSquare],
  runs: ['运行记录', HistoryIcon],
  web: ['Web 探索', Globe],
  android: ['Android 探索', Smartphone],
  devices: ['设备管理', MonitorSmartphone],
  models: ['模型管理', Settings2],
} as const
type View = keyof typeof views

const runOrigins: Record<string, string> = {
  '#home': '测试工作台', '#runs': '运行记录',
  '#web': 'Web 探索', '#android': 'Android 探索',
  '#web/runs': 'Web 运行记录', '#android/runs': 'Android 运行记录',
  '#web/templates': 'Web 实验模板', '#android/templates': 'Android 实验模板',
}

function App({ username, logout }: { username: string, logout: () => Promise<void> }) {
  const [route, setRoute] = useState(location.hash)
  const [drawer, setDrawer] = useState(false)
  const menu = useRef<HTMLButtonElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const [lists, setLists] = useState<Partial<Record<View, typeof defaultFilters>>>({})
  const [back, setBack] = useState<{ href: string, label: string }>()
  const scroll = useRef(0)
  const origin = useRef<{ href: string, top: number, detail: string } | undefined>(undefined)
  const [guide, setGuide] = useState(false)
  const [choices, setChoices] = useState<string[]>([])
  const [editing, setEditing] = useState<string>()
  const [revision, setRevision] = useState(0)
  const [saved, setSaved] = useState<{ href: string, name: string }>()
  const [spec, setSpec] = useState<RunSpec>()
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [models, setModels] = useState<ModelInfo[]>([])
  const [routes, setRoutes] = useState<Partial<ModelRoutes>>({})
  const [status, setStatus] = useState<LabStatus>({ modelReady: false, devices: [] })
  const [loading, setLoading] = useState(false)
  const [online, setOnline] = useState<boolean>()
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(0)
  const deviceRequest = useRef(0)
  const catalogRequest = useRef(0)
  const active = runs.find(r => r.status === 'running')
  const segment = route.slice(1)
  const [section, page] = (segment === 'templates' ? 'web/templates' : segment).split('/')
  const id = /^run\/([a-f0-9-]{36})$/.exec(segment)?.[1]
  const view: View = id ? 'runs' : Object.hasOwn(views, section) ? section as View : 'home'
  const exploring = view === 'web' || view === 'android'
  const title = id ? '运行详情' : views[view][0]
  const historyControls: ListControls = {
    value: lists[view] ?? defaultFilters,
    change: value => setLists(current => ({ ...current, [view]: value })),
  }
  const refreshModels = useCallback(async () => {
    const token = ++catalogRequest.current
    try {
      const [items, mapping] = await Promise.all([api<ModelInfo[]>('models'), api<ModelRoutes>('routes')])
      if (token === catalogRequest.current) {
        setModels(items)
        setRoutes(mapping)
      }
    } catch (err) {
      if (token === catalogRequest.current) setError((err as Error).message)
    }
  }, [])
  const loadRuns = useCallback(async () => {
    const token = ++request.current
    try {
      const result = await api<RunSummary[]>('runs')
      if (token === request.current) { setRuns(result); setOnline(true) }
    } catch { if (token === request.current) setOnline(false) }
  }, [])
  const refresh = useCallback(async () => {
    setLoading(true)
    void loadRuns()
    void refreshModels()
    const token = ++deviceRequest.current
    try {
      const value = await api<LabStatus>('status')
      if (token === deviceRequest.current) setStatus(value)
    } catch {
      if (token === deviceRequest.current) setStatus({ modelReady: false, devices: [], deviceError: '无法获取设备信息' })
    } finally { if (token === deviceRequest.current) setLoading(false) }
  }, [loadRuns, refreshModels])
  useEffect(() => {
    void refresh()
    const navigate = (event: HashChangeEvent) => {
      const from = new URL(event.oldURL).hash || '#home'
      const to = location.hash || '#home'
      scroll.current = from.startsWith('#run/') && origin.current?.href === to ? origin.current.top : 0
      if (to.startsWith('#run/')) {
        if (from.startsWith('#run/') && origin.current) {
          origin.current.detail = to
        } else if (!(from.startsWith('#chat/') && origin.current?.detail === to)) {
          const href = from === '#templates' ? '#web/templates' : from
          origin.current = { href, top: window.scrollY, detail: to }
          setBack(runOrigins[href] ? { href, label: runOrigins[href] } : undefined)
        }
      }
      setRoute(location.hash)
      setSaved(value => value?.href === to ? value : undefined)
      setError('')
      setDrawer(false)
      setSpec(undefined)
      setGuide(false)
      void loadRuns()
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [loadRuns, refresh])
  useLayoutEffect(() => { window.scrollTo(0, scroll.current) }, [route])
  useEffect(() => {
    if (!drawer) return
    const wide = window.matchMedia('(min-width:1041px)')
    const dismiss = () => setDrawer(false)
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    const trigger = menu.current
    sidebar.current?.querySelector<HTMLElement>('nav [aria-current]')?.focus()
    window.addEventListener('keydown', key)
    wide.addEventListener('change', dismiss)
    return () => {
      window.removeEventListener('keydown', key)
      wide.removeEventListener('change', dismiss)
      trigger?.focus({ preventScroll: true })
    }
  }, [drawer])
  useEffect(() => {
    document.title = title + ' · AI Test'
    if (view === 'devices') void refresh()
  }, [view, title, refresh])
  useEffect(() => {
    const timer = setInterval(loadRuns, active ? 1200 : 8000)
    return () => clearInterval(timer)
  }, [loadRuns, active])
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(undefined), 2800)
    return () => clearTimeout(timer)
  }, [saved])
  const configure = (value: RunSpec, controls: string[] = [], taskId?: string) => {
    setChoices(controls)
    setError('')
    setSaved(undefined)
    setEditing(taskId)
    setSpec(value)
    if (value.target === 'android') void refresh()
  }
  const save = async (value: RunSpec) => {
    setPosting(true)
    setError('')
    try {
      await api(editing ? 'tasks/' + editing : 'tasks', value, editing ? 'PUT' : 'POST')
      setSpec(undefined)
      setRevision(v => v + 1)
      location.hash = getPlatform(value.target)
      setSaved({ href: location.hash, name: value.name.trim() })
    } catch (err) { setError((err as Error).message) }
    finally { setPosting(false) }
  }
  const launch = async (value: RunSpec) => {
    setPosting(true)
    setError('')
    try {
      const run = await api<RunSummary>('runs', value)
      setSpec(undefined)
      location.hash = 'run/' + run.id
    } catch (err) { setError((err as Error).message) }
    finally { setPosting(false) }
  }
  const actions = { configure, launch, busy: posting || !!active, models, routes }
  const help = () => { setDrawer(false); setGuide(true) }
  const signOut = async () => {
    try { await logout() }
    catch { setDrawer(false); setError('无法退出登录，请检查本机服务后重试') }
  }
  return <>
    {drawer && <div className="shade" onClick={() => setDrawer(false)}/>}
    <aside id="navigation" ref={sidebar} className={drawer ? 'open' : ''}>
      <button aria-label="关闭导航" className="icon close-nav" onClick={() => setDrawer(false)}><X/></button>
      <a href="#home" className="brand" onClick={() => setDrawer(false)}>
        <img width="35" height="35" src="/mark.svg" alt=""/><strong>AI Test</strong><small>Lab</small>
      </a>
      <nav>
        {Object.keys(views).map(k => {
          const key = k as View
          const [label, Icon] = views[key]
          return <div key={key}>
            {key === 'web' && <small className="nav-title">探索任务</small>}
            {key === 'devices' && <small className="nav-title">运行环境</small>}
            <a href={'#' + key} onClick={() => setDrawer(false)} aria-current={view === key ? 'page' : undefined}>
              <Icon/>{label}{key === 'runs' && runs.length > 0 && <span>{runs.length}</span>}
            </a>
          </div>
        })}
      </nav>
      <a className="model-card" href="#models" onClick={() => setDrawer(false)}>
        <Boxes/><span className="clip"><strong>{models.length ? '默认模型' : '本地规则'}</strong>
          <small className="clip">{models.find(m => m.isDefault)?.name ?? (models.length ? '未设默认' : '添加模型')}</small></span>
        <ChevronRight/>
      </a>
      <button className="help" onClick={help}><CircleHelp/>使用指南</button>
      <div className="user-row">
        <span>{Array.from(username)[0]}</span><strong title={username}>{username}</strong>
        <button className="icon" onClick={signOut} aria-label="退出登录" title="退出登录"><LogOut/></button>
      </div>
    </aside>
    <div className="shell" inert={drawer}>
      <header>
        <button ref={menu} className="icon menu" aria-label="打开导航" aria-expanded={drawer} aria-controls="navigation" onClick={() => setDrawer(true)}><Menu/></button>
        <a href="#home">{view === 'home' ? 'AI Test' : '工作台'}</a>
        <ChevronRight/><strong>{title}</strong>
        <span className={'connection ' + (online ? 'good' : '')}><i/>{online == null ? '连接中' : online ? '本地服务在线' : '未连接'}</span>
        <button className={'icon' + (loading ? ' spin' : '')} disabled={loading} aria-label="刷新工作台" onClick={() => { setRevision(v => v + 1); void refresh() }}><RefreshCw/></button>
      </header>
      <main>
        {saved && saved.href === route && <div className="save-notice" role="status"><CircleCheck/>
          <span className="clip">已保存「{saved.name}」</span></div>}
        {online === false && <div role="alert" className="notice red">本地服务已断开。请在项目目录运行 pnpm lab，然后刷新。</div>}
        {error && !spec && <div role="alert" className="notice red">{error}<button className="icon" onClick={() => setError('')}><X/></button></div>}
        {active && active.id !== id && <a className="notice purple" href={'#run/' + active.id}>{exploring && getPlatform(active.spec.target) !== view ? '另一平台有任务运行中' : '正在运行　' + active.spec.name}<ChevronRight/></a>}
        {!id && !exploring && view !== 'chat' && view !== 'models' && <div className="page-title"><h1>{title}</h1></div>}
        {id ? <Detail key={id} id={id} back={back} configure={configure} update={loadRuns}/> :
          view === 'models' ? <Models models={models} refresh={refreshModels}/> :
          view === 'chat' ? <Chat key={route} models={models} routes={routes} runs={runs} configure={configure}
            initialMode={page === 'vision' ? 'vision' : 'task'}
            initialRun={/^chat\/run\/([a-f0-9-]{36})$/.exec(segment)?.[1]}/> :
          view === 'devices' ? <Devices {...{ status, configure, refresh }}/> :
          exploring ? <Explore key={view} platform={view} page={page} revision={revision} runs={runs} historyControls={historyControls} {...actions}/> :
          online == null ? <p role="status">正在读取运行记录…</p> :
          !online && !runs.length ? null :
          view === 'runs' ? <History runs={runs} all configure={configure} controls={historyControls}/> :
          <Dashboard runs={runs} status={status}/>}
      </main>
    </div>
    {guide && <Guide close={() => setGuide(false)}/>}
    {spec && <Configure initial={spec} {...{ status, refresh, error, choices, save, models, routes }} busy={posting} running={!!active} editing={!!editing}
      start={launch} close={() => { setError(''); setSpec(undefined) }}/>}
  </>
}

createRoot(document.getElementById('root')!).render(
  <Account>{(username, logout) => <App username={username} logout={logout}/>}</Account>
)
