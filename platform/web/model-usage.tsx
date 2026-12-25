import { useEffect, useState } from 'react'
import { ChartNoAxesCombined, RefreshCw } from 'lucide-react'
import { sceneLabels, type Currency, type UsageGroup, type UsageReport } from '../../contracts/models.js'
import { api, duration, time } from './shared.js'

function cost(value: number | null, currency: Currency) {
  if (value == null) return '未知'
  if (value > 0 && value < 0.00000001) return '< 0.00000001 ' + currency
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 8 }) + ' ' + currency
}

function costText(costs: UsageGroup['costs']) {
  const units: Currency[] = ['CNY', 'USD']
  return units.filter(unit => costs[unit] !== undefined).map(unit => cost(costs[unit]!, unit)).join(' · ') || '未知'
}

export function usageTotal(groups: UsageGroup[]) {
  const total = {
    calls: 0, successes: 0, durationMs: 0, inputTokens: 0, outputTokens: 0,
    unknownTokens: 0, unknownCost: 0, costs: {} as UsageGroup['costs'],
  }
  for (const group of groups) {
    total.calls += group.calls
    total.successes += group.successes
    total.durationMs += group.durationMs
    total.inputTokens += group.inputTokens
    total.outputTokens += group.outputTokens
    total.unknownTokens += group.unknownTokens
    total.unknownCost += group.unknownCost
    for (const unit of ['CNY', 'USD'] as const) {
      const value = group.costs[unit]
      if (value !== undefined) total.costs[unit] = (total.costs[unit] ?? 0) + value
    }
  }
  return total
}

function tokens(n: number | null) {
  return n == null ? '未知' : n.toLocaleString('zh-CN')
}

function percent(successes: number, calls: number) {
  return calls ? (100 * successes / calls).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%' : '—'
}

export function UsageSummary({ report }: { report: UsageReport }) {
  const [scene, setScene] = useState('')
  const groups = report.groups.filter(row => !scene || scene === row.scene)
  const recent = report.recent.filter(row => !scene || scene === row.scene)
  const total = usageTotal(groups)
  const unknownCost = total.unknownCost
  return <>
    <div className="usage-filter">
      <select aria-label="筛选调用场景" value={scene} onChange={e => setScene(e.target.value)}>
        <option value="">所有场景</option>
        {Object.entries(sceneLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <small>仅统计本工作台记录的调用。按调用时的单价估算，实际费用以服务商账单为准。</small>
    </div>
    {!groups.length ? <div className="empty"><ChartNoAxesCombined/><h3>暂无调用记录</h3>
      <p>连接测试、Chat 对话和模型决策产生的调用会显示在这里。</p></div> : <>
      <div className="usage-stats">
        <div><small>调用总数</small><strong>{total.calls.toLocaleString('zh-CN')}</strong>
          <small>成功率 {percent(total.successes, total.calls)}</small></div>
        <div><small>平均耗时</small><strong>{duration(Math.round(total.durationMs / total.calls))}</strong>
          <small>失败 {total.calls - total.successes} 次</small></div>
        <div><small>已记录 Token</small><strong>{total.unknownTokens === total.calls ? '未知' : tokens(total.inputTokens + total.outputTokens)}</strong>
          <small>{total.unknownTokens ? total.unknownTokens + ' 次未返回用量' : '输入和输出合计'}</small></div>
        <div><small>已估算费用</small><strong>{costText(total.costs)}</strong>
          <small>{unknownCost ? unknownCost + ' 次无法估算' : '按币种分别统计'}</small></div>
      </div>
      <h3 className="usage-title">模型与场景</h3>
      <div className="usage-row usage-head"><span>模型</span><span>场景</span><span>调用 / 成功率</span><span>平均耗时</span><span>输入 / 输出 Token</span><span>估算费用</span></div>
      {groups.map((group, index) => <div className="usage-row" key={index}>
        <div><strong>{group.name}</strong><small>{group.providerName} · {group.model}</small></div>
        <span data-label="场景">{sceneLabels[group.scene]}</span>
        <span data-label="调用 / 成功率">{group.calls} / {percent(group.successes, group.calls)}</span>
        <span data-label="平均耗时">{duration(Math.round(group.durationMs / group.calls))}</span>
        <span data-label="输入 / 输出 Token">{group.unknownTokens === group.calls ? '未知' : tokens(group.inputTokens) + ' / ' + tokens(group.outputTokens)}
          {group.unknownTokens > 0 && <small>{group.unknownTokens} 次未知</small>}</span>
        <span data-label="估算费用">{costText(group.costs)}{group.unknownCost > 0 && <small>{group.unknownCost} 次未知</small>}</span>
      </div>)}
      {recent.length > 0 && <>
        <h3 className="usage-title">最近调用</h3>
        <div className="usage-row usage-head"><span>模型与时间</span><span>场景</span><span>结果</span><span>耗时</span><span>输入 / 输出 Token</span><span>估算费用</span></div>
        {recent.map((record, index) => <div className="usage-row" key={index}>
          <div><strong>{record.name}</strong><small>{record.providerName} · {time(record.createdAt)}</small></div>
          <span data-label="场景">{sceneLabels[record.scene]}</span>
          <span data-label="结果"><span className={'badge ' + (record.success ? 'green' : 'red')}>{record.success ? '成功' : '失败'}</span></span>
          <span data-label="耗时">{duration(record.durationMs)}</span>
          <span data-label="输入 / 输出 Token">{tokens(record.inputTokens)} / {tokens(record.outputTokens)}</span>
          <span data-label="估算费用">{cost(record.cost, record.currency)}</span>
        </div>)}
      </>}
    </>}
  </>
}

export function Usage() {
  const [report, setReport] = useState<UsageReport>()
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    api<UsageReport>('usage', undefined, 'GET', controller.signal)
      .then(setReport)
      .catch(err => { if (!controller.signal.aborted) setError(err.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [version])
  return <section className="panel catalog">
    <div className="panel-title">
      <h2>调用统计</h2><button className={'link' + (loading ? ' spin' : '')} disabled={loading}
        onClick={() => setVersion(v => v + 1)}><RefreshCw/>刷新统计</button>
    </div>
    {error && <div role="alert" className="notice red">{error}</div>}
    {report ? <UsageSummary report={report}/> : loading && <div className="empty">正在读取记录…</div>}
  </section>
}
