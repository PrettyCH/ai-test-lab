import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { actionSchema, observationSchema, type Signal, type UIElement, type WebSession } from '../../contracts/index.js'
import { command, connectAdb, type AndroidTransport } from './adb.js'

export { listAndroidDevices, type AndroidTransport } from './adb.js'

const messages: Record<string, string> = {
  ANDROID_ADB_UNAVAILABLE: '找不到 adb，请安装 Android SDK Platform-Tools 并加入 PATH',
  ANDROID_PYTHON_UNAVAILABLE: '解析 Android 控件树需要 Python 3，请在 PATH 中提供 python3',
  ANDROID_DEVICE_UNAVAILABLE: '请连接设备，在设备上授权 USB 调试后刷新并选择在线设备',
  ANDROID_DEVICE_BUSY: '设备正在执行其他任务，请等待任务结束',
  ANDROID_INVALID_PACKAGE: '请指定完整的 Android 应用包名',
  ANDROID_WRONG_APP: '前台应用与目标包名不符或焦点不明确，请检查设备界面',
  ANDROID_TIMEOUT: '读取 Android 设备或解析控件树超时',
  ANDROID_DUMP_FAILED: '无法读取 Android 控件树，请确认屏幕已解锁且界面稳定',
  ANDROID_ACTION_DENIED: '仅允许唯一、启用且在授权范围内的普通点击',
  ANDROID_ADB_FAILED: 'adb 命令失败，请检查设备连接和调试权限',
}

export function androidErrorMessage(error: unknown): string | undefined {
  const code = error instanceof Error ? error.message : String(error)
  return Object.hasOwn(messages, code) ? messages[code] : undefined
}

type Frame = {
  authRequired: boolean
  truncated: boolean
  signals: Signal[]
  controls: { element: UIElement, x: number, y: number, fingerprint: string }[]
}

type Options = {
  packageName: string
  signal: AbortSignal
  deviceId?: string
  allow: string[]
  /** Trusted in-process fixtures only. Never populated from request data. */
  transport?: AndroidTransport
}

const source = new URL('./parse.py', import.meta.url)
const parser = fileURLToPath(existsSync(source) ? source : new URL('../../../workers/mobile/parse.py', import.meta.url))

function title(frame: Frame, packageName: string) {
  if (frame.authRequired) return '身份验证'
  return frame.signals.find(s => s.role === 'heading')?.text ?? packageName
}

export async function createAndroidSession(options: Options, openDevice = connectAdb): Promise<WebSession> {
  const { packageName, signal } = options
  if (!/^[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/.test(packageName)) throw new Error('ANDROID_INVALID_PACKAGE')
  signal.throwIfAborted()
  const allow = new Set(options.allow)
  const fixture = !!options.transport
  const transport = options.transport ?? await openDevice(options.deviceId ?? '', packageName, signal)
  let snapshot: { id: string, frame: Frame } | undefined
  let closed = false
  let generation = 0

  function check(token: number) {
    signal.throwIfAborted()
    if (closed) throw new Error('SESSION_CLOSED')
    if (token !== generation) throw new Error('STALE_ELEMENT')
  }

  async function read(token: number): Promise<Frame> {
    check(token)
    const xml = await transport.dump()
    check(token)
    const result = await command('python3', ['-I', '-B', parser, packageName], signal, xml)
    check(token)
    const frame = JSON.parse(result) as Frame & { error?: string }
    if (frame.error) throw new Error(frame.error)
    return frame
  }

  function resolve(frame: Frame, id: string) {
    const target = frame.controls.find(c => c.element.id === id)
    if (!target || frame.authRequired) throw new Error('STALE_ELEMENT')
    const { disabled, name } = target.element
    if (disabled || !name || (!fixture && !allow.has(name))
      || frame.controls.filter(c => c.element.name === name).length !== 1) {
      throw new Error('ANDROID_ACTION_DENIED')
    }
    return target
  }

  return {
    async observe() {
      snapshot = undefined
      const token = ++generation
      const frame = await read(token)
      check(token)
      const id = randomUUID()
      const observation = observationSchema.parse({
        id, url: 'android://' + packageName, title: title(frame, packageName),
        authRequired: frame.authRequired, truncated: frame.truncated,
        elements: frame.controls.map(c => c.element), signals: frame.signals,
      })
      snapshot = { id, frame }
      return observation
    },
    async act(input) {
      const token = ++generation
      check(token)
      const previous = snapshot
      snapshot = undefined
      const action = actionSchema.safeParse(input)
      if (!action.success || action.data.kind !== 'click') throw new Error('ANDROID_ACTION_DENIED')
      if (!previous || action.data.observationId !== previous.id) throw new Error('STALE_ELEMENT')
      const original = resolve(previous.frame, action.data.elementId)
      const latest = await read(token)
      const target = resolve(latest, action.data.elementId)
      if (original.fingerprint !== target.fingerprint || title(previous.frame, packageName) !== title(latest, packageName)) {
        throw new Error('STALE_ELEMENT')
      }
      check(token)
      await transport.tap(target.x, target.y)
    },
    async reset() {
      check(++generation)
      snapshot = undefined
      await transport.reset()
    },
    async close() {
      if (closed) return
      closed = true
      snapshot = undefined
      await transport.close()
    },
  }
}
