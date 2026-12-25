import { decisionSchema, type Actor, type Effect, type Feature, type Observation,
  type UIElement } from '../../contracts/index.js'
import { Driver, Stop } from './driver.js'
import { expectedEffect, pageTitle, resolve, verifyEffect } from './feedback.js'

type Hop = { target: UIElement, effect: Effect }
type Entry = { feature: Feature, target: UIElement, source: string, path: Hop[] }
export type ControlHint = {
  effect: Effect
  input?: { field: string, value: string }
  defer?: boolean
}
type Scope = { fixture: boolean, actor?: Actor, hints?: ReadonlyMap<string, ControlHint> }

function pageKey(o: Observation) {
  return JSON.stringify([o.url, pageTitle(o)])
}

const messages = {
  unavailable: '无名称、禁用或不支持的入口',
  ambiguous: '同名入口无法唯一定位',
  sensitive: '敏感操作仅记录入口',
  permission: '未在允许点击的控件中指定',
}
function skipCode(o: Observation, el: UIElement, fixture: boolean, allow: string[]): Feature['skipCode'] {
  if (!el.name || el.disabled) return 'unavailable'
  if (!resolve(o, el)) return 'ambiguous'
  if (/删除|清空|支付|付款|下单|购买|提交订单|注销|退出|发送|验证码|登录|授权|delete|pay|logout|sign out|send|purchase/i.test(el.name)) {
    return 'sensitive'
  }
  if (!fixture && !allow.includes(el.name)) return 'permission'
}

function discover(driver: Driver, frontier: Map<string, Entry>, features: Feature[], path: Hop[], scope: Scope) {
  const o = driver.current
  if (o.authRequired) return
  const source = pageKey(o)
  for (const target of o.elements) {
    if (target.role === 'textbox') continue
    const key = JSON.stringify([source, target.role, target.name, target.href, target.controls])
    const known = frontier.get(key)
    if (known && known.feature.status !== 'skipped') continue
    const code = skipCode(o, target, scope.fixture, driver.task.allow)
    const reason = code ? messages[code] : ''
    const effect = scope.hints?.get(target.name)?.effect ?? expectedEffect(target)
    if (known) {
      if (code) {
        known.feature.skipCode = code
        known.feature.reason = reason
        known.feature.evidenceIds = [o.id]
        continue
      }
      // A dependent control can become enabled after the previous action.
      delete known.feature.skipCode
      Object.assign(known.feature, {
        status: 'pending', reason: '', evidenceIds: [o.id], effect,
      })
      frontier.set(key, { feature: known.feature, target, source, path })
      continue
    }
    const feature: Feature = {
      id: 'c' + (features.length + 1), name: target.name, role: target.role,
      page: pageTitle(o), effect,
      status: code ? 'skipped' : 'pending', skipCode: code, reason, evidenceIds: [o.id],
    }
    features.push(feature)
    frontier.set(key, { feature, target, source, path })
  }
}

// A trusted fixture can declare a single authorized text input. Stop the batch on
// any unexpected transition and resolve its button from the new snapshot.
async function trigger(driver: Driver, hop: Hop, scope: Scope, replay: boolean) {
  const { target, effect } = hop
  const input = scope.hints?.get(target.name)?.input
  if (scope.fixture && input) {
    const start = pageKey(driver.current)
    await driver.fill(input.field, input.value, replay)
    if (driver.current.authRequired || pageKey(driver.current) !== start) {
      throw new Stop('blocked', '输入后环境已变化，放弃剩余动作')
    }
  }
  const before = driver.current
  const element = resolve(before, target)
  if (!element || skipCode(before, element, scope.fixture, driver.task.allow)) {
    throw new Stop('blocked', '控件失效或超出操作范围')
  }
  const after = await driver.perform(element, undefined, replay)
  const feedback = verifyEffect(before, after, element, effect)
  driver.record('feedback', { target: element.name, before: before.id, after: after.id, ...feedback, replay })
  return { ...feedback, evidenceIds: [before.id, after.id] }
}

function priority(f: Feature, scope: Scope) {
  if (scope.hints?.get(f.name)?.defer) return 4
  if (f.effect.kind === 'expanded') return 0
  if (f.effect.kind === 'toggled') return 1
  return f.effect.kind === 'auto' ? 3 : 2
}

export async function explore(driver: Driver, features: Feature[], scope: Scope) {
  const { fixture, actor } = scope
  const frontier = new Map<string, Entry>()
  const recent: string[] = []
  let path: Hop[] = []
  while (true) {
    driver.checkTime()
    discover(driver, frontier, features, path, scope)
    const pending = [...frontier.values()].filter(e => e.feature.status === 'pending')
    const here = driver.current
    if (here.authRequired && (!fixture || !features.length)) throw new Stop('blocked', '当前页面需要人工验证')
    if (!pending.length) break
    driver.checkBudget()
    const source = pageKey(here)
    const available = pending.filter(e => !here.authRequired && e.source === source
      && resolve(here, e.target)?.disabled === false)
    if (!available.length) {
      if (driver.task.planner === 'local') throw new Stop('limited', '当前分支结束，仍有其他分支待探索')
      // Only replay paths on the resettable, synthetic site. A real site may
      // have side effects even for actions that previously looked harmless.
      const resume = pending.find(e => fixture || e.path.length === 0)
      if (!resume) throw new Stop('limited', '保留未访问的分支，外部站点不重放操作')
      await driver.reset()
      path = []
      for (const hop of resume.path) {
        const result = await trigger(driver, hop, scope, true)
        if (result.status !== 'observed') throw new Stop('blocked', '恢复路径未复现原反馈')
        path.push(hop)
      }
      if (resume.source !== pageKey(driver.current) || resolve(driver.current, resume.target)?.disabled !== false) {
        throw new Stop('blocked', '重访后目标已变化')
      }
      continue
    }

    // On a group of variants try an unselected choice before the active one.
    const score = (entry: Entry) => {
      const el = resolve(here, entry.target)!
      return priority(entry.feature, scope) + (el.pressed || el.selected ? 0.5 : 0)
    }
    available.sort((a, b) => score(a) - score(b))
    const candidates = available.slice(0, 40).map(({ feature: { id, name, role, effect } }) => ({ id, name, role, effect }))
    let choice = candidates[0].id
    let effect = candidates[0].effect
    let usage
    if (actor) {
      driver.modelCalls++
      const decision = decisionSchema.parse(await actor({
        goal: driver.task.goal, page: pageTitle(here), candidates, recent: recent.slice(-4),
      }, driver.signal))
      const valid = candidates.find(c => c.id === decision.id)
      if (!valid) throw new Stop('error', '模型返回越界候选项')
      choice = valid.id
      effect = valid.effect.kind === 'auto' ? decision.effect : valid.effect
      usage = decision.usage
    }
    const { feature, target } = available.find(e => e.feature.id === choice)!
    const hop = { target, effect }
    driver.record('decision', {
      choice, target: target.name, effect, usage, observationId: here.id,
      candidates: candidates.map(c => ({ id: c.id, name: c.name, role: c.role })),
    })
    feature.effect = effect
    feature.status = 'attempting'
    const result = await trigger(driver, hop, scope, false)
    Object.assign(feature, result)
    recent.push(feature.name + ' / ' + result.status)
    if (result.status === 'observed') path = [...path, hop]
  }
  if (driver.truncated) throw new Stop('limited', '观察已截断，仍可能存在未发现的入口')
}
