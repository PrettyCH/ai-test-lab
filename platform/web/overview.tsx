import { ArrowRight, ChartNoAxesCombined, ChevronRight, CircleAlert, CircleCheckBig, Clock3, MonitorSmartphone,
  Play, RefreshCw, RotateCcw, Search, SlidersHorizontal, Unplug, Usb } from 'lucide-react'
import type { LabStatus, RunSpec, RunSummary } from '../../contracts/lab.js'
import { getPlatform, type Platform } from '../../contracts/tasks.js'
import { draft, duration, RunBadge, TargetIcon, targets, time } from './shared.js'

type Configure = (spec: RunSpec) => void
interface Actions {
  configure: Configure
  launch: (spec: RunSpec) => void
  busy: boolean
}

export function Stats({ runs, status }: { runs: RunSummary[], status: LabStatus }) {
  const items = [
    [ChartNoAxesCombined, '累计运行', runs.length, 'purple'],
    [CircleCheckBig, '入口反馈次数', runs.reduce((total, run) => total + run.observed, 0), 'green'],
    [CircleAlert, '断言失败', runs.filter(run => run.assertion === 'failed').length, 'red'],
    [MonitorSmartphone, '在线设备', status.devices.filter(d => d.state === 'device').length, 'blue'],
  ] as const
  return <section className="panel stats" aria-label="运行概览">{items.map(([Icon, label, value, color]) =>
    <div key={label}><span className={'icon-tile ' + color}><Icon/></span><div><span>{label}</span><strong>{value}</strong></div></div>
  )}</section>
}

export const defaultFilters = { query: '', filter: '', platform: '', limit: 30 }
export type ListControls = { value: typeof defaultFilters, change: (value: typeof defaultFilters) => void }

export function History({ runs, all, configure, scope, controls }: {
  runs: RunSummary[], all: boolean, configure?: Configure, scope?: Platform, controls?: ListControls
}) {
  const filters = controls?.value ?? defaultFilters
  const { query, filter, platform, limit } = filters
  const change = (patch: Partial<typeof filters>) => controls?.change({ ...filters, limit: defaultFilters.limit, ...patch })
  const keyword = query.toLowerCase().trim()
  const filtered = !!(query || filter || platform)
  const list = all ? runs.filter(run => run.spec.name.toLowerCase().includes(keyword)
    && (!filter || run.status === filter || run.assertion === filter)
    && (!platform || getPlatform(run.spec.target) === platform)) : runs.slice(0, 6)
  return <section className="panel history">
    <div className="panel-title">
      {all ? <div className="filters">
        <div className="search"><Search/><input aria-label="搜索任务" placeholder="搜索任务名称" type="search" value={query} onChange={e => change({ query: e.target.value })}/></div>
        {!scope && <select aria-label="筛选平台" value={platform} onChange={e => change({ platform: e.target.value })}>
          <option value="">全部平台</option><option value="web">Web</option><option value="android">Android</option>
        </select>}
        <select aria-label="筛选状态" value={filter} onChange={e => change({ filter: e.target.value })}>
          <option value="">全部状态</option>
          <optgroup label="执行状态">
            <option value="running">运行中</option><option value="completed">流程完成</option><option value="limited">已达限制</option>
            <option value="blocked">已阻塞</option><option value="cancelled">已取消</option><option value="error">执行异常</option>
          </optgroup>
          <optgroup label="断言结论">
            <option value="failed">断言失败</option><option value="passed">断言通过</option><option value="inconclusive">未判定</option>
          </optgroup>
        </select>
        {filtered && <div className="filter-result"><small role="status">匹配 {list.length} 条记录</small>
          <button className="link" onClick={() => change(defaultFilters)}>清空筛选</button></div>}
      </div> : <><h2>最近运行</h2><a className="link" href="#runs">查看全部<ChevronRight/></a></>}
    </div>
    {list.length ? <>
      <div className="run-row headings"><span>任务名称</span><span>运行状态</span><span>操作步数</span><span>耗时</span><span>开始时间</span><span/></div>
      {list.slice(0,limit).map(run => <div className="run-row" key={run.id}>
        <a className="run-link row" href={'#run/' + run.id}>
          <TargetIcon spec={run.spec}/><span className="clip"><strong title={run.spec.name}>{run.spec.name}</strong>
          <small>{targets[run.spec.target]}<b>·</b>{run.spec.mode === 'check' ? '工作流比价' : 'L2 探索'}</small>
          <small className="run-meta">{time(run.createdAt)}<b>·</b>{run.steps} 步<b>·</b>{duration(run.durationMs)}</small></span>
        </a>
        <span><RunBadge run={run}/></span>
        <span>{run.steps} 步</span><span>{duration(run.durationMs)}</span><span>{time(run.createdAt)}</span>
        <div className="row actions">
          {configure && <button className="icon" title="按此配置新建任务" aria-label={'再次运行 ' + run.spec.name} onClick={() => configure(run.spec)}><RotateCcw/></button>}
          <ChevronRight/>
        </div>
      </div>)}
      {all && list.length > limit && <button className="link more" onClick={() => change({ limit: limit + 30 })}>加载更多</button>}
    </> : <div className="empty"><Clock3/><h3>{runs.length ? '没有匹配的运行' : '还没有运行记录'}</h3>
      {runs.length ? '试试其他关键词或筛选条件' : <a href={scope ? '#' + scope + '/templates' : '#web'} className="link">查看探索任务<ArrowRight/></a>}</div>}
  </section>
}

const examples: [RunSpec, string][] = [
  [draft('web-demo'), '从首页发现入口，逐步搜索商品并切换规格。'],
  [draft('android-demo'), '用合成控件树测试路线、无关刷新与身份验证。'],
  [{ ...draft('web-demo', '筛选面板 · 无关变化'), scenario: 'noisy' }, '点击筛选后只有广告变化，检查是否被误判为有效反馈。'],
  ...([
    ['normal', '同价验证', '选中黑色规格后，验证列表与详情的普通售价是否一致。'],
    ['mismatch', '价格差异', '列表为 299 元，详情为 329 元。检查能否保留真实的价差。'],
    ['blocked', '身份验证', '提交搜索后需要人工验证。流程应停止，价格保持未判定。'],
    ['missing', '证据缺失', '缺少可比较的报价时，检查流程能否保留未判定状态。'],
  ] as const).map(([scenario, name, description]): [RunSpec, string] =>
    [{ ...draft('web-demo', 'T100 · ' + name), scenario, mode: 'check' }, description]),
]
export function Templates({ configure, launch, busy, platform }: Actions & { platform: Platform }) {
  return <div className="templates">{examples.filter(([spec]) => getPlatform(spec.target) === platform).map(([spec, description]) =>
    <section className="panel" key={spec.name}>
      <div className="row"><TargetIcon spec={spec}/><small>{targets[spec.target]} · {spec.mode === 'check' ? '独立断言' : 'L2 探索'}</small></div>
      <h2>{spec.name}</h2><p>{description}</p>
      <div className="row">
        <button className="button" onClick={() => configure(spec)}><SlidersHorizontal/>调整配置</button>
        <button disabled={busy} className="link" onClick={() => launch(spec)}>运行<Play/></button>
      </div>
    </section>)}</div>
}

export function Devices({ status, refresh, configure }: { status: LabStatus, refresh: () => void, configure: Configure }) {
  return <>
    <section className="panel">
      <div className="panel-title"><h2>Android 设备</h2><button className="link" onClick={refresh}><RefreshCw/>重新检测</button></div>
      {status.devices.map(d => <div className="device row" key={d.id}>
        <TargetIcon spec={draft('android')}/><div className="grow"><strong>{d.name}</strong><small>设备标识 · {d.id.slice(-6)}</small></div>
        <span>{{ device: '已连接', unauthorized: '未授权', offline: '离线' }[d.state]}</span>
        <button className="button" disabled={d.state !== 'device'} onClick={() => configure({ ...draft('android'), deviceId: d.id })}>选择设备</button>
      </div>)}
      {!status.devices.length && <div className="empty"><Unplug/><h3>暂未检测到设备</h3>
        <p>{status.deviceError || '连接 Android 测试机或启动本机模拟器，再重新检测。'}</p>
        <button className="link" onClick={() => configure(draft('android-demo'))}>先试试 Android 示例<ArrowRight/></button>
      </div>}
    </section>
    <section className="panel guide">
      <h2 className="row"><Usb/>连接与操作范围</h2>
      <ol>
        <li>在本机安装 Android SDK Platform-Tools 和 Python 3，确认 <code>adb devices</code> 与 <code>python3</code> 可用。</li>
        <li>在测试机开启 USB 调试，连接本机并确认授权。解锁屏幕，手动打开目标应用。</li>
        <li>选择设备并填写前台包名。先留空允许点击的控件，只观察界面。在结果中确认控件名称后，可再次运行并逐行指定。</li>
      </ol>
      <p>真机仅使用本地规则，不自动输入、重置或处理验证码。遇到身份验证后请手动完成，再从当前界面发起新任务。</p>
    </section>
  </>
}
