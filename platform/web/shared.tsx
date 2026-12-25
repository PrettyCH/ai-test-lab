import { useEffect, useRef, type ReactNode } from 'react'
import { Globe, Smartphone, X } from 'lucide-react'
import type { RunSpec, RunSummary } from '../../contracts/lab.js'

export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/' + path, {
    method, signal, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('auth/')) {
      window.dispatchEvent(new Event('lab:expired'))
    }
    const payload = await response.json().catch(() => ({}))
    throw new Error(payload.error || '请求失败，请检查工作台服务')
  }
  return response.json()
}

export const targets = {
  'web-demo': 'Web 示例', 'android-demo': 'Android 示例', web: 'Web 站点', android: 'Android 设备',
}
export const scenarios = {
  normal: '标准商店', noisy: '无关变化', blocked: '身份验证', mismatch: '价格不一致', missing: '缺少价格',
}

export function draft(target: RunSpec['target'], name?: string): RunSpec {
  return {
    target, name: name ?? ({
      'web-demo': '选物商店 · 功能探索', 'android-demo': '野径 · 路线探索',
      web: 'Web 站点探索', android: 'Android 应用探索',
    })[target],
    mode: 'explore', scenario: 'normal', actor: 'rules', goal: '探索页面可用功能，观察直接反馈',
    planner: target === 'android' ? 'local' : 'dynamic',
    maxSteps: 32, timeoutMs: 90000, settleMs: target.endsWith('-demo') ? 250 : 600, allow: [], browser: 'chrome',
  }
}

const statuses = {
  completed: ['已完成', 'green'], blocked: ['已阻塞', 'amber'], running: ['运行中', 'purple'],
  limited: ['已达限制', 'amber'], cancelled: ['已取消', 'gray'], error: ['执行异常', 'red'],
  passed: ['断言通过', 'green'], failed: ['断言失败', 'red'], inconclusive: ['未判定', 'amber'],
  observed: ['有反馈', 'green'], skipped: ['已跳过', 'gray'], attempting: ['执行中', 'purple'],
  no_feedback: ['无反馈', 'amber'], auth_required: ['需人工验证', 'amber'], pending: ['待探索', 'gray'],
} as const
export function Badge({ value }: { value: keyof typeof statuses }) {
  const [label, color] = statuses[value]
  return <span className={'badge ' + color}><i/>{label}</span>
}
export function RunBadge({ run }: { run: RunSummary }) {
  return run.assertion && run.assertion !== 'not_applicable'
    ? <span className="run-verdict"><Badge value={run.assertion}/><small>{run.status === 'completed' ? '流程完成' : statuses[run.status][0]}</small></span>
    : <Badge value={run.status}/>
}
export function TargetIcon({ spec }: { spec: RunSpec }) {
  return spec.target.startsWith('android')
    ? <span className="icon-tile green"><Smartphone/></span> : <span className="icon-tile purple"><Globe/></span>
}
export function time(iso: string) {
  return new Date(iso).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  })
}
export function duration(ms: number) {
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' 秒'
}

export function Modal({ title, close, children }: { title: string, close: () => void, children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); close() }} aria-labelledby="modal-title">
    <div className="panel-title">
      <h2 id="modal-title">{title}</h2>
      <button className="icon" aria-label="关闭" onClick={close}><X/></button>
    </div>
    {children}
  </dialog>
}
