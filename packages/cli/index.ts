import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod'
import { runSchema, taskSchema, type Feature, type RunEvent, type RunResult } from '../../contracts/index.js'
import { shopHtml, shopHints } from '../../experiments/shop/index.js'
import { checkPrice } from '../../experiments/shop/check.js'
import { createDomSession, createPlaywrightSession } from '../../workers/web/index.js'
import { createModelActor } from '../models/index.js'
import { execute } from '../runtime/index.js'

const help = `AI Test Lab · Web 实验
  pnpm demo                                    本地合成商店，动态探索 L2
  pnpm demo --trace --scenario noisy           查看动作与证据，检查广告轮播误判
  pnpm start check --scenario mismatch         独立验证 T100 黑色规格价差
  pnpm start explore --browser chrome --headed
  pnpm start explore --browser chrome --url http://localhost:3000 --allow 筛选 --allow 分类

  --scenario normal | noisy | mismatch | missing | blocked   仅合成站点
  --planner dynamic | local     动态回访待探索分支，或只沿当前分支执行
  --max-steps 32                操作上限，含重置和回放
  --timeout-ms 60000            总时限
  --settle-ms 0                 动作后观察前的等待时间，浏览器默认 500 ms
  --browser dom | chrome | chromium | firefox | webkit
                                dom 仅执行内置 HTML，chrome 使用本机安装的 Chrome
  --headed                      显示 Playwright 窗口
  --url                         已授权的测试站点，默认 chromium
  --allow                       站点可操作的完整控件名称，可重复。缺省只观察
  --actor rules | model         默认本地规则，model 才会发送目标和控件等数据
  --goal "优先探索筛选"         model 的选择偏好，不改变权限和停止条件
  --trace                       在终端实时显示步骤、预期和反馈（stderr）
  --json                        仅打印运行结果 JSON

模型模式需要 AI_TEST_ENDPOINT（完整 chat/completions 地址）、AI_TEST_MODEL，
可选 AI_TEST_API_KEY。模型只能从当轮候选中选择。外部站点仅限同源 GET，
不填写表单、不自动登录。仅在隔离测试环境使用，轨迹包含页面文字。
退出码 0 正常结束，1 参数或执行错误，2 业务断言失败，3 阻塞或未完成。`

const labels: Record<Feature['status'], string> = {
  observed: '反馈', skipped: '仅发现', no_feedback: '无反馈', pending: '待探索',
  auth_required: '需登录', error: '异常', attempting: '进行中',
}

function terminalText(line: string) {
  return line.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
}

function traceLine({ type, data, atMs }: RunEvent) {
  let text = ''
  switch (type) {
    case 'decision': text = '选择「' + data.target + '」 预期 ' + JSON.stringify(data.effect); break
    case 'action': text = (data.replay ? '回放' : '执行') + ' #' + data.step + ' ' + data.kind + ' ' + data.target; break
    case 'reset': text = '返回起点，恢复待探索分支'; break
    case 'feedback': text = '反馈 ' + data.reason; break
    case 'assertion': text = '断言 ' + data.reason; break
    default: return
  }
  console.error(terminalText('+' + atMs + 'ms  ' + text))
}

function summarize(r: RunResult, dir: string) {
  const lines = ['AI Test Lab  ·  ' + (r.mode === 'explore' ? 'L2 功能探索' : 'T100 价格检查')]
  if (r.mode === 'explore') {
    const attempted = r.features.filter(f => !['skipped', 'pending'].includes(f.status))
    lines.push('发现 ' + r.features.length + ' 个入口，尝试 ' + attempted.length + ' 个，观察到预期反馈 ' +
      attempted.filter(f => f.status === 'observed').length + ' 个')
    for (const f of r.features) {
      lines.push('  [' + labels[f.status] + '] ' + f.page + ' / ' + (f.name || '无名称') + '  ' + f.reason)
    }
  } else if (r.price?.expected !== undefined && r.price.actual !== undefined) {
    lines.push('  ' + r.price.sku + '  列表 ¥' + (r.price.expected / 100).toFixed(2) +
      '  详情 ¥' + (r.price.actual / 100).toFixed(2))
  }
  lines.push('执行 ' + r.executionStatus + ' · 目标 ' + r.goalStatus + ' · 断言 ' + r.assertionStatus,
    r.reason + ' · ' + r.steps + ' 步 · ' + r.modelCalls + ' 次模型调用 · ' + r.durationMs + ' ms',
    '本地结果  ' + dir + '/result.json  ·  trace.jsonl')
  return lines.map(terminalText).join('\n')
}

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' }, trace: { type: 'boolean' },
      browser: { type: 'string' }, headed: { type: 'boolean' }, url: { type: 'string' },
      allow: { type: 'string', multiple: true }, scenario: { type: 'string' },
      'max-steps': { type: 'string' }, 'timeout-ms': { type: 'string' }, 'settle-ms': { type: 'string' },
      planner: { type: 'string' }, actor: { type: 'string' }, goal: { type: 'string' },
    },
  })
  if (v.help) { console.log(help); return 0 }
  if (positionals.length > 1) throw new Error('只支持 explore 或 check 一个命令')
  const fixture = v.url === undefined
  const browser = z.enum(['dom', 'chrome', 'chromium', 'firefox', 'webkit']).parse(v.browser ?? (fixture ? 'dom' : 'chromium'))
  const useModel = z.enum(['rules', 'model']).parse(v.actor ?? 'rules') === 'model'
  const task = taskSchema.parse({
    mode: positionals[0] ?? 'explore', scenario: v.scenario, planner: v.planner,
    goal: v.goal, allow: v.allow,
    maxSteps: v['max-steps'] === undefined ? undefined : Number(v['max-steps']),
    timeoutMs: v['timeout-ms'] === undefined ? undefined : Number(v['timeout-ms']),
    settleMs: v['settle-ms'] === undefined ? (browser === 'dom' ? 0 : 500) : Number(v['settle-ms']),
  })
  if (task.mode === 'check' && (!fixture || useModel || v.planner)) throw new Error('check 只运行内置的确定性比价流程')
  if (browser === 'dom' && (v.headed || !fixture)) throw new Error('外部站点或显示窗口需要选择 Playwright 浏览器')
  if (!fixture && v.scenario) throw new Error('--scenario 仅用于内置商店')
  if (fixture && v.allow) throw new Error('--allow 仅用于外部测试站点')
  if (v.goal && !useModel) throw new Error('--goal 需要 --actor model')
  if (!fixture) {
    const entry = URL.parse(v.url!)
    if (!entry || !/^https?:$/.test(entry.protocol) || entry.username || entry.password) throw new Error('需要 HTTP(S) 测试站点 URL，不能内嵌账号或密码')
  }
  const { AI_TEST_ENDPOINT: endpoint, AI_TEST_MODEL: model, AI_TEST_API_KEY: apiKey } = process.env
  if (useModel && (!endpoint || !model)) throw new Error('请配置 AI_TEST_ENDPOINT 和 AI_TEST_MODEL')
  const actor = useModel ? createModelActor({ endpoint: endpoint!, model: model!, apiKey }) : undefined
  const html = fixture ? shopHtml(task.scenario) : undefined
  const runId = randomUUID()
  const dir = join('output', runId)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const controller = new AbortController()
  const abort = () => controller.abort()
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  try {
    const run = await execute(task, {
      runId, fixture, actor, check: checkPrice, signal: controller.signal, hints: fixture ? shopHints : undefined,
      open: signal => browser === 'dom' ? createDomSession(html!)
        : createPlaywrightSession({ html, url: v.url, browser, headless: !v.headed, signal }),
      onEvent: event => {
        if (event.type === 'start') {
          event.data.browser = browser
          if (useModel) event.data.model = model
        }
        appendFileSync(join(dir, 'trace.jsonl'), JSON.stringify(event) + '\n', { mode: 0o600 })
        if (v.trace) traceLine(event)
      },
    })
    const result = runSchema.parse({ ...run, artifactStatus: 'complete' })
    writeFileSync(join(dir, 'result.tmp'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 })
    renameSync(join(dir, 'result.tmp'), join(dir, 'result.json'))
    console.log(v.json ? JSON.stringify(result) : summarize(result, dir))
    if (result.executionStatus === 'error') return 1
    if (result.assertionStatus === 'failed') return 2
    return result.executionStatus === 'completed' ? 0 : 3
  } finally {
    process.off('SIGINT', abort)
    process.off('SIGTERM', abort)
  }
}

main().then(code => { process.exitCode = code }).catch(error => {
  const message = error instanceof z.ZodError
    ? error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join('，')
    : error.message
  console.error('运行失败。' + terminalText(String(message)) + '\n使用 pnpm start --help 查看参数。')
  process.exitCode = 1
})
