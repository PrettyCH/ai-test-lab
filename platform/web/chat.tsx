import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, ArrowUp, ChartNoAxesCombined, ClipboardList, Clock3, History, MessageSquarePlus,
  ImagePlus, Pencil, Plus, Save, Sparkles, Square, Trash2, UserRound, UsersRound, X } from 'lucide-react'
import { maxImageBytes } from '../../contracts/chat.js'
import type { ChatMode, ChatReply, Persona, PersonaDraft, Thread, ThreadSummary } from '../../contracts/chat.js'
import type { RunSpec, RunSummary } from '../../contracts/lab.js'
import type { RunResult } from '../../contracts/index.js'
import { routedModel, supports, type ModelInfo, type ModelRoutes } from '../../contracts/models.js'
import { api, Badge, Modal, targets, time } from './shared.js'

const modes = {
  task: {
    icon: ClipboardList, name: '创建任务', title: '想探索哪些功能？',
    hint: '描述测试目标和平台，生成草稿后可以调整配置、保存或运行。',
    suggestions: ['在 Web 示例商店探索搜索和商品筛选，限制为 15 步', '帮我创建一个 Android 路线探索任务'],
  },
  persona: {
    icon: UserRound, name: '创建人物', title: '为谁设计这次测试？',
    hint: '描述虚构用户的行为和需求，保存后可以用这个人物规划探索任务。',
    suggestions: ['创建一位第一次使用购物网站、注重比价的新手用户', '设计一位只想找短途轻松路线的周末徒步者'],
  },
  analysis: {
    icon: ChartNoAxesCombined, name: '分析运行', title: '从这次运行中发现了什么？',
    hint: '选择一条运行记录，可追问无反馈的入口、断言证据和下一步建议。',
    suggestions: ['总结这次运行，列出值得复查的步骤和依据', '哪些结论仍缺少证据？下一次怎么验证？'],
  },
  vision: {
    icon: ImagePlus, name: '图片分析', title: '想检查这张图的哪些细节？',
    hint: '手动选择已脱敏的页面截图。每次发送需要一张图片，对话历史只保留文字。',
    suggestions: ['列出图中可操作的入口和建议优先探索的路径', '检查页面上是否有遮挡、截断或不易理解的提示'],
  },
} as const

type Props = {
  models: ModelInfo[]
  routes?: Partial<ModelRoutes>
  initialMode?: ChatMode
  runs: RunSummary[]
  initialRun?: string
  configure: (spec: RunSpec) => void
}

type Dialog = { type: 'history' | 'people' } | { type: 'save', draft: PersonaDraft }
  | { type: 'delete', path: 'chat' | 'personas', id: string, title: string }

export function Evidence({ result }: { result: RunResult }) {
  const { price, features } = result
  const findings = features.filter(item => item.status !== 'observed')
  return <details className="chat-evidence">
    <summary>本地证据 · {result.steps} 步 · {result.mode === 'check' ? result.reason :
      '共 ' + features.length + ' 个入口，' + (features.length - findings.length) + ' 个有反馈'}</summary>
    <p>{result.reason}</p>
    {price && price.expected !== undefined && price.actual !== undefined &&
      <p>{price.sku}　列表 ¥{(price.expected / 100).toFixed(2)}　详情 ¥{(price.actual / 100).toFixed(2)}</p>}
    {result.artifactStatus === 'incomplete' && <p>轨迹或结果不完整</p>}
    {findings.map(item => <div key={item.id}>
      <Badge value={item.status}/><span>{item.id} · {item.name || '未命名'}</span><small>{item.reason}</small>
    </div>)}
  </details>
}

function RunEvidence({ id }: { id: string }) {
  const [result, setResult] = useState<RunResult>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    api<RunResult>('runs/' + id + '/result', undefined, 'GET', controller.signal)
      .then(setResult)
      .catch(err => { if (!controller.signal.aborted) setError(err.message) })
    return () => controller.abort()
  }, [id])
  return result ? <Evidence result={result}/> : error ? <small>{error}</small> : null
}

export function Proposal({ reply, configure, save }: {
  reply: ChatReply, configure: Props['configure'], save: (item: PersonaDraft) => void
}) {
  const { draft, persona } = reply
  if (draft) return <section className="proposal">
    <small><ClipboardList/>任务草稿 · {targets[draft.target]} · 最多 {draft.maxSteps} 步</small>
    <strong>{draft.name}</strong><p>{draft.goal}</p>
    {draft.url && <p>{draft.url}</p>}
    {draft.packageName && <p>{draft.packageName}</p>}
    <button className="button" onClick={() => configure(draft)}><Pencil/>检查并编辑任务</button>
  </section>
  if (persona) return <section className="proposal">
    <small><UserRound/>测试人物草稿</small><strong>{persona.name}</strong><p>{persona.profile}</p>
    <button className="button" onClick={() => save(persona)}><Save/>编辑并保存人物</button>
  </section>
  return null
}

export function Chat({ models, routes = {}, runs, initialRun, initialMode = 'task', configure }: Props) {
  const [mode, setMode] = useState<ChatMode>(initialRun ? 'analysis' : initialMode)
  const [runId, setRunId] = useState(initialRun)
  const [modelId, setModelId] = useState<string>()
  const [personaId, setPersonaId] = useState<string>()
  const [people, setPeople] = useState<Persona[]>([])
  const [threads, setThreads] = useState<ThreadSummary[]>([])
  const [thread, setThread] = useState<Thread>()
  const [text, setText] = useState('')
  const [image, setImage] = useState<string>()
  const reader = useRef<FileReader | null>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [pending, setPending] = useState(false)
  const [dialog, setDialog] = useState<Dialog>()
  const log = useRef<HTMLDivElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const request = useRef<AbortController | null>(null)
  const scene = mode === 'persona' ? 'chat' : mode
  const compatible = models.filter(m => supports(m, scene))
  const model = routedModel(models, routes, scene, modelId)
  const run = runs.find(r => r.id === runId && r.status !== 'running')
  const config = modes[mode]
  const ready = Boolean(model && text.trim() && (mode !== 'analysis' || run) && (mode !== 'vision' || image))
  const busy = pending || sending

  useEffect(() => {
    let live = true
    Promise.all([api<ThreadSummary[]>('chat'), api<Persona[]>('personas')]).then(([list, items]) => {
      if (!live) return
      setThreads(list)
      setPeople(items)
    }).catch(err => { if (live) setError(err.message) })
    return () => { live = false; request.current?.abort(); reader.current?.abort() }
  }, [])
  useEffect(() => {
    if (log.current) log.current.scrollTop = (thread || sending) ? log.current.scrollHeight : 0
  }, [thread, sending])

  function selectImage(file?: File) {
    reader.current?.abort()
    reader.current = null
    setImage(undefined)
    setError('')
    if (!file) return
    if (!['image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > maxImageBytes) {
      setError('请选择不超过 3 MB 的 PNG 或 JPEG 图片')
      return
    }
    const next = new FileReader()
    reader.current = next
    next.onload = () => {
      if (reader.current === next && typeof next.result === 'string') setImage(next.result)
    }
    next.onerror = () => { if (reader.current === next) setError('无法读取图片，请重新选择') }
    next.readAsDataURL(file)
  }
  function reset(next: ChatMode, person?: string) {
    setThread(undefined)
    setMode(next)
    setPersonaId(person)
    setRunId(next === 'analysis' ? initialRun : undefined)
    setDialog(undefined)
    selectImage()
    setText('')
    setModelId(undefined)
  }
  function open(value?: Dialog) {
    setError('')
    setDialog(value)
  }
  async function manage(fn: () => Promise<void>) {
    setPending(true)
    setError('')
    try { await fn() }
    catch (err) { setError((err as Error).message) }
    finally { setPending(false) }
  }
  function history(id: string) {
    void manage(async () => {
      const item = await api<Thread>('chat/' + id)
      setThread(item)
      setMode(item.mode)
      setPersonaId(item.personaId)
      setRunId(item.runId)
      setModelId(item.turns.at(-1)?.modelId)
      selectImage()
      setText('')
      open()
    })
  }
  async function send(event: FormEvent) {
    event.preventDefault()
    if (!ready || busy || !model) return
    setError('')
    setSending(true)
    const controller = new AbortController()
    request.current = controller
    try {
      const next = await api<Thread>('chat', {
        mode, text, threadId: thread?.id, modelId: model.id, runId, personaId,
        image: mode === 'vision' ? image : undefined,
      }, 'POST', controller.signal)
      setThread(next)
      setModelId(model.id)
      selectImage()
      setText('')
      const { turns, ...meta } = next
      setThreads(list => [meta, ...list.filter(t => t.id !== next.id)])
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message)
    } finally {
      request.current = null
      setSending(false)
    }
  }
  function savePersona(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void manage(async () => {
      const saved = await api<Persona>('personas', { name: data.get('name'), profile: data.get('profile') })
      setPeople(list => [saved, ...list])
      open({ type: 'people' })
    })
  }
  function remove() {
    if (dialog?.type !== 'delete') return
    const { id, path } = dialog
    void manage(async () => {
      await api(path + '/' + id, undefined, 'DELETE')
      if (path === 'chat') {
        setThreads(rows => rows.filter(t => t.id !== id))
        if (thread?.id === id) reset(mode)
        open({ type: 'history' })
      } else {
        setPeople(items => items.filter(p => p.id !== id))
        if (personaId === id) setPersonaId(undefined)
        open({ type: 'people' })
      }
    })
  }
  const warning = error && <div role="alert" className="notice red">{error}</div>
  const setup = !compatible.length && <div className="chat-setup">
    <p>请先添加自己的{mode === 'vision' ? '视觉' : '文本或推理'}模型，工作台不提供内置密钥。</p>
    <a className="button primary" href="#models">配置模型<ArrowRight/></a>
    {mode === 'task' && <a className="link" href="#web/templates">先用本地规则体验示例</a>}
    {mode === 'persona' && <button className="link" onClick={() => open({ type: 'save', draft: { name: '', profile: '' } })}>手动填写人物</button>}
  </div>

  return <>
    <div className="page-title chat-heading">
      <h1>Chat 助手</h1>
      <div className="row">
        <button className="button" disabled={busy} onClick={() => open({ type: 'people' })}><UsersRound/>测试人物</button>
        <button className="button" disabled={busy} onClick={() => open({ type: 'history' })}><History/>历史对话</button>
        <button className="button primary" disabled={busy} onClick={() => reset(mode)}><Plus/>新对话</button>
      </div>
    </div>
    <section className="panel chat-panel">
      <div className="chat-top">
        <div className="segment chat-modes">
          {(Object.keys(modes) as ChatMode[]).map(key => {
            const Icon = modes[key].icon
            return <button key={key} aria-pressed={mode === key} disabled={busy}
              onClick={() => { if (mode !== key) reset(key) }}><Icon/>{modes[key].name}</button>
          })}
        </div>
        {compatible.length > 0 ? <select aria-label="对话模型" value={model?.id ?? ''} disabled={busy}
          onChange={e => setModelId(e.target.value)}>
          {!model && <option disabled value="">{modelId ? '原模型不可用，请重新选择' : '请选择模型'}</option>}
          {compatible.map(m => <option key={m.id} value={m.id}>{m.name} · {m.providerName} / {m.model}
            {m.id === routes[scene] ? '（场景指定）' : scene !== 'vision' && m.isDefault ? '（默认）' : ''}</option>)}
        </select> : null}
      </div>
      {mode === 'analysis' && <div className="chat-filter">
        <select aria-label="选择运行记录" value={runId ?? ''} disabled={busy || !!thread} onChange={e => setRunId(e.target.value || undefined)}>
          <option value="">请选择一条已结束的运行记录</option>
          {runs.filter(r => r.status !== 'running').map(r => <option value={r.id} key={r.id}>{r.spec.name} · {time(r.createdAt)}</option>)}
        </select>
        {run && <><Badge value={run.status}/>{run.assertion && run.assertion !== 'not_applicable' && <Badge value={run.assertion}/>}
          <a className="link" href={'#run/' + run.id}>查看原始记录<ArrowRight/></a>
          <RunEvidence key={run.id} id={run.id}/></>}
      </div>}
      {mode === 'task' && people.length > 0 && <div className="chat-filter">
        <UserRound/><select aria-label="选择测试人物" disabled={busy || !!thread} value={personaId ?? ''} onChange={e => setPersonaId(e.target.value || undefined)}>
          <option value="">不指定测试人物</option>
          {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <small>人物画像会作为任务规划的参考</small>
      </div>}
      <div className="chat-log" ref={log} role="log" aria-label="对话消息">
        {!thread && !sending && <div className="chat-welcome">
          <span className="chat-spark"><Sparkles/></span>
          <h2>{config.title}</h2><p>{config.hint}</p>
          {setup || config.suggestions.map(item => <button key={item} onClick={() => {
            setText(item)
            editor.current?.focus()
          }}>{item}<ArrowRight/></button>)}
        </div>}
        {thread?.turns.map(({ text: question, reply, model, createdAt }, index) =>
          <div className="exchange" key={index}>
            <div className="question">{question}</div>
            <div className="response"><span className="icon-tile purple"><Sparkles/></span><div>
              <small>{model} · {time(createdAt)}</small><div className="answer">{reply.content}</div>
              <Proposal reply={reply} configure={configure} save={draft => open({ type: 'save', draft })}/>
            </div></div>
          </div>)}
        {sending && <div className="exchange"><div className="question">{text}</div>
          <div className="row waiting"><Sparkles/>正在等待模型回复…</div></div>}
      </div>
      <div className="composer">
        {!dialog && warning}
        {!compatible.length ? thread && setup : <>
          {mode === 'vision' && <div className="image-picker">
            <input hidden type="file" accept="image/png,image/jpeg" ref={filePicker} onChange={e => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (file) selectImage(file)
            }}/>
            {image && <img src={image} alt="本次待发送的图片"/>}
            <button className="button" disabled={busy} onClick={() => filePicker.current?.click()}>
              <ImagePlus/>{image ? '更换图片' : '选择图片'}
            </button>
            {image && <button className="icon" disabled={busy} aria-label="移除图片" onClick={() => selectImage()}><X/></button>}
            <span>PNG / JPEG · 最大 3 MB · 请先脱敏，原图不保存到对话</span>
          </div>}
          <form onSubmit={send}>
            <textarea ref={editor} rows={3} disabled={sending} maxLength={3000} value={text}
              placeholder={thread ? '继续追问，Shift + Enter 换行' : '输入你的需求，Shift + Enter 换行'} aria-label="输入消息"
              onChange={e => setText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey && e.keyCode !== 229) {
                  e.preventDefault()
                  e.currentTarget.form?.requestSubmit()
                }
              }}/>
            {sending ? <button type="button" className="icon primary" aria-label="停止生成" onClick={() => request.current?.abort()}><Square/></button> :
              <button className="icon primary" disabled={!ready || busy} type="submit" aria-label="发送"><ArrowUp/></button>}
          </form>
          <small>{model ? '将向 ' + model.providerName + ' 发送' : '选择模型后可发送'}消息和最近对话{mode === 'analysis'
            ? '及选中运行的脱敏摘要' : mode === 'vision' ? '及本次图片' : personaId ? '及选中人物的画像' : ''}。服务商可能收费，请勿输入密码或密钥。</small>
        </>}
      </div>
    </section>
    {dialog && <Modal title={({ history: '历史对话', people: '测试人物', save: '保存测试人物', delete: '确认删除' })[dialog.type]}
      close={() => { if (!pending) open() }}>
      {warning}
      {dialog.type === 'history' && <div className="chat-collection">
        {!threads.length && <div className="empty"><Clock3/>还没有对话记录</div>}
        {threads.map(t => <div className="conversation" key={t.id}>
          <button className="grow" disabled={pending} onClick={() => history(t.id)}>{t.title}
            <small>{modes[t.mode].name} · {time(t.updatedAt)}</small></button>
          <button className="icon" aria-label="删除对话" disabled={pending} onClick={() => open({ type: 'delete', path: 'chat', id: t.id, title: t.title })}><Trash2/></button>
        </div>)}
      </div>}
      {dialog.type === 'people' && <div className="chat-collection">
        {!people.length && <div className="empty"><UsersRound/>还没有保存的测试人物</div>}
        {people.map(p => <div className="person" key={p.id}>
          <strong>{p.name}</strong><p>{p.profile}</p>
          <div className="row">
            <button className="link" onClick={() => reset('task', p.id)}>用此人物创建任务<ArrowRight/></button>
            <button className="icon" aria-label="删除人物" onClick={() => open({ type: 'delete', path: 'personas', id: p.id, title: p.name })}><Trash2/></button>
          </div>
        </div>)}
        <div className="form-footer">
          <button className="button" onClick={() => open({ type: 'save', draft: { name: '', profile: '' } })}><Pencil/>手动填写</button>
          <button className="button primary" onClick={() => reset('persona')}><MessageSquarePlus/>对话创建</button>
        </div>
      </div>}
      {dialog.type === 'save' && <form onSubmit={savePersona}>
        <div className="form-body">
          <label>人物名称<input required name="name" maxLength={60} defaultValue={dialog.draft.name}/></label>
          <label>人物画像<textarea required name="profile" maxLength={1200} rows={7} placeholder="使用场景、目标、习惯和关注点" defaultValue={dialog.draft.profile}/></label>
        </div>
        <div className="form-footer"><button className="button primary" disabled={pending}><Save/>保存人物</button></div>
      </form>}
      {dialog.type === 'delete' && <>
        <div className="form-body"><p>删除「{dialog.title}」后无法恢复。{dialog.path === 'personas' && '已有的对话内容和任务仍会保留。'}</p></div>
        <div className="form-footer">
          <button className="button" disabled={pending} onClick={() => open()}>取消</button>
          <button className="button danger" disabled={pending} onClick={remove}>确认删除</button>
        </div>
      </>}
    </Modal>}
  </>
}
