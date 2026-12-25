import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowRight, Eye, EyeOff, LockKeyhole, ShieldCheck, UserRound } from 'lucide-react'
import { Art } from './art.js'
import { api } from './shared.js'

type Session = { initialized: boolean, username?: string }

export function Login({ setup, complete }: { setup: boolean, complete: (session: Session) => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [visible, setVisible] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const values = new FormData(event.currentTarget)
    const username = String(values.get('username')).trim()
    const password = String(values.get('password'))
    if (setup && password !== values.get('confirm')) return setError('两次输入的密码不一致')
    setBusy(true)
    setError('')
    try {
      complete(await api<Session>(setup ? 'auth/setup' : 'auth/login', { username, password }))
    } catch (err) {
      setError((err as Error).message)
      // Another tab may have finished setup while this form was open.
      if (setup) {
        const session = await api<Session>('auth/session').catch(() => undefined)
        if (session?.initialized) complete(session)
      }
    } finally {
      setBusy(false)
    }
  }
  return <div className="access">
    <section className="access-panel">
      <div className="access-art">
        <div className="brand">
          <img width="38" height="38" src="/mark.svg" alt=""/><strong>AI Test</strong><small>Lab</small>
        </div>
        <div className="access-scene" aria-hidden="true"><Art phone={false}/><Art phone/></div>
        <div><h2>个人测试工作台</h2><p>管理 Web 和 Android 探索任务，回放每一步的界面变化。</p></div>
      </div>
      <form className="access-form" onSubmit={submit} method="post">
        <h1>{setup ? '创建本机账号' : '登录工作台'}</h1>
        <p>{setup ? '首次使用，请设置这个工作台的唯一账号。' : '使用你在这台电脑上创建的账号。'}</p>
        <label>用户名
          <span className="input-icon"><UserRound/><input name="username" autoComplete="username" required minLength={2} maxLength={40}
            placeholder={setup ? '2 至 40 个字符' : '请输入用户名'} autoCapitalize="none" spellCheck={false}/></span>
        </label>
        <label>密码
          <span className="input-icon"><LockKeyhole/>
            <input name="password" type={visible ? 'text' : 'password'} autoComplete={setup ? 'new-password' : 'current-password'}
              required minLength={8} maxLength={128} placeholder={setup ? '至少 8 个字符' : '请输入密码'}/>
            <button type="button" className="icon" aria-label={visible ? '隐藏密码' : '显示密码'} onClick={() => setVisible(!visible)}>
              {visible ? <EyeOff/> : <Eye/>}
            </button>
          </span>
        </label>
        {setup && <label>确认密码<span className="input-icon"><LockKeyhole/>
          <input name="confirm" type={visible ? 'text' : 'password'} autoComplete="new-password"
            required minLength={8} maxLength={128} placeholder="再次输入密码"/>
        </span></label>}
        {error && <div className="notice red" role="alert">{error}</div>}
        <button className="button primary" disabled={busy}>
          {busy ? '正在处理…' : setup ? '创建并进入工作台' : '登录'}<ArrowRight/>
        </button>
        <small className="row"><ShieldCheck/>账号与运行记录保存在本机</small>
      </form>
    </section>
  </div>
}

type AccountProps = { children: (username: string, logout: () => Promise<void>) => ReactNode }

export function Account({ children }: AccountProps) {
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    const expired = () => setSession({ initialized: true })
    window.addEventListener('lab:expired', expired)
    api<Session>('auth/session').then(state => {
      if (active) setSession(state)
    }).catch(() => { if (active) setError(true) })
    return () => {
      active = false
      window.removeEventListener('lab:expired', expired)
    }
  }, [retry])
  useEffect(() => {
    if (!session?.username) document.title = '账号 · AI Test'
  }, [session])
  if (!session) return <div className="access">
    {error ? <div className="empty"><p>无法连接工作台，请确认本地服务已启动。</p>
      <button className="button" onClick={() => { setError(false); setRetry(retry + 1) }}>重新连接</button>
    </div> : <p>正在读取本机账号…</p>}
  </div>
  if (!session.username) return <Login key={String(session.initialized)} setup={!session.initialized} complete={setSession}/>
  return children(session.username, async () => {
    const state = await api<Session>('auth/logout', {})
    setSession(state)
  })
}
