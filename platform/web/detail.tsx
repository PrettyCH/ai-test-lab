import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Download, MessagesSquare, Pause, Play, RotateCcw, Square } from 'lucide-react'
import type { Observation, RunEvent, UIElement } from '../../contracts/index.js'
import type { RunDetail, RunSpec } from '../../contracts/lab.js'
import { api, Badge, duration, scenarios, TargetIcon, targets, time } from './shared.js'
import { evidenceIndex, frames, priceEvidence, type Frame } from './replay.js'

const effects = { expanded: '展开或收起', toggled: '选中状态改变', navigation: '进入目标页', text: '出现相关内容', auto: '目标控件或相关内容发生变化' }
const roles = new Map(Object.entries({ button: '按钮', textbox: '输入框', tab: '标签', link: '链接', checkbox: '复选框', radio: '单选框', switch: '开关' }))
function stateOf(el: UIElement) {
  if (el.disabled) return '不可用'
  if (el.expanded !== undefined) return el.expanded ? '已展开' : '已收起'
  const on = el.checked ?? el.selected ?? el.pressed
  if (on !== undefined) return on ? '已选中' : '未选中'
}

function Snapshot({ value, target, heading }: { value: Observation, target?: string, heading: string }) {
  return <section className="snapshot">
    <div className="snapshot-top">{heading}<small>{value.elements.length} 个控件</small></div>
    <h3>{value.title || '未命名页面'}</h3>
    <small className="location">{value.url}</small>
    {value.authRequired && <div className="notice amber">需要人工验证</div>}
    {value.truncated && <div className="notice amber">内容已截断</div>}
    {value.signals.map((s, i) => s.text === value.title ? null : <p className="signal" key={i}>{s.text}</p>)}
    {value.elements.map(el => <div key={el.id} className={'control' + (target === el.id ? ' highlight' : '')}>
      <small>{roles.get(el.role) ?? el.role}</small><span>{el.name || '未命名'}</span><small>{stateOf(el)}</small>
    </div>)}
    {!value.elements.length && !value.signals.length && <p>没有可显示的控件或信号</p>}
  </section>
}

function download(detail: RunDetail) {
  const file = new Blob([JSON.stringify(detail, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(file)
  a.download = 'run-' + detail.run.id + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function Playback({ detail, canSelect }: { detail: RunDetail, canSelect: boolean }) {
  const { run, result, events } = detail
  const steps = useMemo(() => frames(events), [events])
  const [selected, setSelected] = useState<{ index: number, jump?: boolean } | null>(null)
  const [playing, setPlaying] = useState(false)
  const [tab, setTab] = useState<'steps' | 'features' | 'config'>('steps')
  const index = selected?.index ?? steps.length - 1
  const current = steps[index]
  const quotes = result?.price ? priceEvidence(steps, result.price) : []
  const quote = quotes.find(item => item.index === index && item.cents !== undefined)
  const container = useRef<HTMLDivElement>(null)
  const evidence = useRef<HTMLDivElement>(null)
  const show = (i: number | null, jump = false) => {
    setPlaying(false)
    setSelected(i === null ? null : { index: i, jump })
    setTab('steps')
  }
  useEffect(() => {
    if (!playing) return
    if (index >= steps.length - 1) { setPlaying(false); return }
    const timer = setTimeout(() => setSelected({ index: index + 1 }), 1200)
    return () => clearTimeout(timer)
  }, [index, playing, steps.length])
  useLayoutEffect(() => {
    const parent = container.current
    const el = parent?.querySelector<HTMLElement>('.chosen')
    if (parent && el && (el.offsetTop < parent.scrollTop || el.offsetTop + el.offsetHeight > parent.scrollTop + parent.clientHeight)) {
      parent.scrollTop = el.offsetTop - parent.clientHeight / 2
    }
    if (evidence.current) evidence.current.scrollTop = 0
  }, [index, tab])
  // Only explicit evidence links should move the page or keyboard focus.
  useLayoutEffect(() => {
    if (!selected?.jump || !evidence.current) return
    evidence.current.scrollTop = 0
    evidence.current.focus({ preventScroll: true })
    evidence.current.scrollIntoView({ block: 'start' })
  }, [selected])
  const spec = run.spec
  return <>
    <Outcome detail={detail} canSelect={canSelect} steps={steps} quotes={quotes} jump={i => show(i, true)}/>
    <section className="panel playback">
      <div className="panel-title">
        <div className="tabs">
          <button aria-pressed={tab === 'steps'} onClick={() => setTab('steps')}>运行轨迹</button>
          {spec.mode === 'explore' && <button aria-pressed={tab === 'features'} onClick={() => { setPlaying(false); setTab('features') }}>探索结果{result && ' · ' + result.features.length}</button>}
          <button aria-pressed={tab === 'config'} onClick={() => { setPlaying(false); setTab('config') }}>任务配置</button>
        </div>
        {tab === 'steps' && steps.length > 1 && <div className="row">
          {run.status === 'running' ? <button className="link" disabled={selected === null} onClick={() => show(null)}>跟随最新</button> :
            <button className="link" onClick={() => {
              if (!playing && index === steps.length - 1) setSelected({ index: 0 })
              setPlaying(!playing)
            }}>{playing ? <Pause/> : <Play/>}{playing ? '暂停' : '回放'}</button>}
          <button className="icon" aria-label="上一步" disabled={index <= 0} onClick={() => show(index - 1)}><ChevronLeft/></button>
          <button className="icon" aria-label="下一步" disabled={index >= steps.length - 1} onClick={() => show(index + 1)}><ChevronRight/></button>
        </div>}
      </div>
      {tab === 'steps' && (current ? <div className="viewer">
        <div className="timeline" ref={container}>
          {steps.map((step, i) => <button className={i === index ? 'chosen' : ''} aria-current={i === index ? 'step' : undefined} key={i} onClick={() => show(i)}>
            <span className="step-no">{step.step}</span>
            <span><strong>{step.title}</strong><small>{step.replay ? '路径重放 · ' : ''}{duration(step.at)}</small></span>
            {step.status && <Badge value={step.status}/>}
          </button>)}
        </div>
        <div className="evidence" ref={evidence} tabIndex={-1} role="region" aria-labelledby="evidence-title">
          <h3 id="evidence-title">{current.step > 0 && '第 ' + current.step + ' 步 · '}{current.title}</h3>
          {quote?.cents !== undefined
            ? <p>操作后记录到{quote.label} ¥{(quote.cents / 100).toFixed(2)}</p>
            : <p>{current.reason || (current.after ? '已记录界面控件与页面信号' : run.status === 'running' ? '等待操作后观察…' : '本步未获得后续观察')}</p>}
          {current.decision && <details className="decision">
            <summary>{spec.actor === 'model' ? '模型' : '规则'}从 {current.decision.candidates.length} 个候选中选择 · 预期{effects[current.decision.effect.kind]} {current.decision.effect.text}</summary>
            <div>{current.decision.candidates.map(c =>
              <span className={c.id === current.decision?.choice ? 'purple' : 'gray'} key={c.id}>{c.name}</span>)}</div>
          </details>}
          <div className="columns">
            {current.before && <Snapshot value={current.before} target={current.target} heading="操作前"/>}
            {current.after && <Snapshot value={current.after} heading={current.before ? '操作后' : '初始观察'}/>}
          </div>
        </div>
      </div> : <div className="empty">{run.status === 'running' ? '正在准备执行环境…' : '未收到界面观察'}</div>)}
      {tab === 'features' && (result?.features.length ? <div className="features">
        {result.features.map(f => {
          const source = evidenceIndex(steps, f.evidenceIds.at(-1))
          return <div className="feature" key={f.id}>
            <div><strong>{f.name || '未命名'}</strong><small>{f.id} · {f.page} · {roles.get(f.role) ?? f.role}</small></div>
            <Badge value={f.status}/><span>{f.reason || '未执行'}</span>
            {source < 0 ? <small>缺少轨迹</small> :
              <button className="link" onClick={() => show(source, true)}>查看证据<ArrowRight/></button>}
          </div>
        })}
      </div> : <div className="empty">{result ? '未发现入口' : '运行结束后将列出入口和反馈'}</div>)}
      {tab === 'config' && <dl className="config-list">
        {Object.entries({
          '运行标识': run.id, '执行环境': targets[spec.target], '目标地址': spec.url, '应用包名': spec.packageName,
          '设备标识': spec.deviceId, '浏览器': spec.target === 'web' ? spec.browser : undefined,
          '允许点击': spec.target.endsWith('-demo') ? undefined : spec.allow.join('、') || '仅观察',
          '场景': spec.target === 'web-demo' ? scenarios[spec.scenario] : undefined,
          '规划策略': spec.mode === 'check' ? '固定比价流程' : spec.planner === 'local' ? '当前分支' : '动态探索',
          '动作决策': spec.actor === 'model' ? String(events[0]?.data.model ?? '模型') : '本地规则', '探索目标': spec.mode === 'explore' ? spec.goal : undefined,
          '模型调用': result?.modelCalls, '动作上限': spec.maxSteps, '运行时限': duration(spec.timeoutMs), '动作后等待': duration(spec.settleMs),
          '本机数据库': 'output/lab.sqlite',
        }).map(([label, value]) => value === undefined ? null : <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>}
    </section>
  </>
}

interface Props {
  id: string
  back?: { href: string, label: string }
  configure: (spec: RunSpec, choices?: string[]) => void
  update: () => void
}
export function Detail({ id, back, configure, update }: Props) {
  const [detail, setDetail] = useState<RunDetail>()
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [revision, retry] = useState(0)
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    let events: RunEvent[] = []
    async function poll() {
      try {
        const next = await api<RunDetail>('runs/' + id + '?after=' + (events.at(-1)?.seq ?? 0))
        if (!alive) return
        events = events.concat(next.events)
        setDetail({ ...next, events })
        if (next.run.status === 'running') timer = setTimeout(poll, 280)
        else update()
      } catch (err) {
        if (alive) setError((err as Error).message)
      }
    }
    void poll()
    return () => { alive = false; clearTimeout(timer) }
  }, [id, update, revision])

  const stop = async () => {
    setCancelling(true)
    try { await api('runs/' + id + '/cancel', {}) }
    catch (err) { setError((err as Error).message); setCancelling(false) }
  }
  const warning = error && <div className="notice red" role="alert">{error} <button onClick={() => { setError(''); retry(revision + 1) }}>重新加载</button></div>
  const returnLink = <a href={back?.href ?? '#runs'} className="link back"><ArrowLeft/>{back?.label ?? '运行记录'}</a>
  if (!detail) return <>{returnLink}{warning || <p>正在读取运行记录…</p>}</>
  const { run, result } = detail
  const external = !run.spec.target.endsWith('-demo')
  const choices = external ? [...new Set(result?.features.filter(f =>
    f.status === 'observed' || f.status === 'no_feedback' || f.skipCode === 'permission'
  ).map(f => f.name))] : []
  return <>
    {returnLink}
    <div className="page-title">
      <h1><TargetIcon spec={run.spec}/>{run.spec.name}</h1>
      <div className="row run-actions">
        {run.status === 'running' ?
          <button className="button danger" disabled={cancelling} onClick={stop}><Square/>{cancelling ? '取消中' : '取消运行'}</button> :
          <>{result && <a className="button" href={'#chat/run/' + run.id}><MessagesSquare/>Chat 分析</a>}
          <button className="button" onClick={() => download(detail)}><Download/>导出 JSON</button>
          <button className="button primary" onClick={() => configure(run.spec, choices)}><RotateCcw/>再次运行</button></>}
      </div>
    </div>
    {warning}
    <Playback detail={detail} canSelect={external && run.spec.allow.length === 0 && choices.length > 0}/>
  </>
}

function Outcome({ detail, canSelect, steps, quotes, jump }: {
  detail: RunDetail, canSelect: boolean, steps: Frame[], quotes: ReturnType<typeof priceEvidence>, jump: (index: number) => void,
}) {
  const { run, result } = detail
  const price = result?.price
  return <section className="panel outcome">
    <div className="row">
      <Badge value={run.status}/>
      {run.assertion && run.assertion !== 'not_applicable' && <Badge value={run.assertion}/>}
      <span>{targets[run.spec.target]}</span><span>{time(run.createdAt)}</span>
      <span>{run.steps} / {run.spec.maxSteps} 步</span><span>{duration(run.durationMs)}</span>
      {run.spec.mode === 'explore' && <span>{run.observed} 个入口有反馈{result ? '，共发现 ' + run.discovered + ' 个' : ''}</span>}
    </div>
    <p>{run.reason || '执行中，正在接收步骤与观察结果…'}</p>
    {result?.mode === 'explore' && <small className="breakdown">
      {result.goalStatus === 'partial' ? '探索部分达成' : result.goalStatus === 'achieved' ? '探索目标达成' : '探索目标未达成'}
      {(['no_feedback', 'auth_required', 'skipped', 'pending', 'error'] as const).map(key => {
        const count = result.features.filter(f => f.status === key).length
        return count ? <span key={key}>{({ no_feedback: '无反馈', auth_required: '需人工验证', skipped: '已跳过', pending: '待探索', error: '异常' })[key]} {count}</span> : null
      })}
    </small>}
    {canSelect && <p>本次仅观察。点击「再次运行」可勾选允许点击的入口。</p>}
    {result?.artifactStatus === 'incomplete' && <div className="notice amber">保存的轨迹或结果不完整</div>}
    {quotes.length > 0 && <div className="price">
      {price?.sku && <small>{price.sku}</small>}
      {quotes.map(({ label, cents, index }, i) => {
        const quote = <strong>{label}{cents !== undefined && ' ¥' + (cents / 100).toFixed(2)}</strong>
        if (index < 0) return <span key={i}>{quote}<small>缺少轨迹</small></span>
        const step = steps[index].step
        return <button key={i} onClick={() => jump(index)}>
          {quote}<span className="link">{step === 0 ? '初始观察' : '第 ' + step + ' 步'}<ArrowRight/></span>
        </button>
      })}
    </div>}
  </section>
}
