import type { Effect, Feature, Observation, UIElement } from '../../contracts/index.js'

export function pageTitle(o: Observation): string {
  return o.signals.find(s => s.role === 'heading')?.text ?? o.title
}

export function sameTarget(a: UIElement, b: UIElement) {
  return a.role === b.role && a.name === b.name && a.href === b.href && a.controls === b.controls
}

// Snapshot ids are disposable. Resolve a semantic target afresh after each observation.
export function resolve(o: Observation, target: UIElement) {
  const matches = o.elements.filter(item => sameTarget(item, target))
  return matches.length === 1 ? matches[0] : undefined
}

export function expectedEffect(element: UIElement): Effect {
  if (element.expanded !== undefined) return { kind: 'expanded' }
  if ([element.checked, element.pressed, element.selected].some(v => v !== undefined)) {
    return { kind: 'toggled' }
  }
  if (element.role === 'link') return { kind: 'navigation' }
  return { kind: 'auto' }
}

export type Feedback = {
  status: Extract<Feature['status'], 'observed' | 'auth_required' | 'error' | 'no_feedback'>
  reason: string
}

export function verifyEffect(before: Observation, after: Observation, target: UIElement, effect: Effect): Feedback {
  if (after.authRequired) return { status: 'auth_required', reason: '需要登录或人工验证，未操作验证控件' }

  const next = resolve(after, target)
  const changed = (key: 'expanded' | 'pressed' | 'checked' | 'selected') =>
    target[key] !== undefined && next?.[key] !== undefined && target[key] !== next[key]
  const signals = after.signals.filter(s => !before.signals.some(b => b.role === s.role && b.text === s.text))
  if (signals.some(s => s.role === 'alert' && /错误|失败|异常|error|failed/i.test(s.text))) {
    return { status: 'error', reason: '页面出现错误提示' }
  }
  const accepts = (kind: Effect['kind']) => effect.kind === kind || effect.kind === 'auto'
  if (accepts('expanded') && changed('expanded')) {
    return { status: 'observed', reason: next?.expanded ? '控件展开' : '控件收起' }
  }
  if (accepts('toggled') && (changed('pressed') || changed('checked') || changed('selected'))) {
    return { status: 'observed', reason: '目标控件选中状态改变' }
  }
  const relatedHeading = signals.some(s => s.role === 'heading' && target.name && s.text.includes(target.name))
  if (accepts('navigation') && after.url !== before.url &&
      (target.href ? target.href === after.url : relatedHeading)) {
    return { status: 'observed', reason: '进入目标页面' }
  }
  // Avoid treating background refreshes and a URL change alone as a button's effect.
  if (effect.kind === 'text' || effect.kind === 'auto') {
    const text = effect.text ?? target.name
    if (text && signals.some(s => s.role !== 'alert' && s.text.includes(text)
        && !before.signals.some(b => b.role === s.role && b.text.includes(text)))) {
      return { status: 'observed', reason: '出现相关内容「' + text + '」' }
    }
  }
  return { status: 'no_feedback', reason: '未观察到预期反馈' }
}
