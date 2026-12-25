import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import type { Device } from '../../contracts/lab.js'

export interface AndroidTransport {
  dump(): Promise<string>
  tap(x: number, y: number): Promise<void>
  reset(): Promise<void>
  close(): Promise<void>
}

type Command = (args: string[], signal?: AbortSignal) => Promise<string>

const leases = new Set<string>()

export function command(file: 'python3' | 'adb', args: string[], signal?: AbortSignal, input?: string) {
  signal?.throwIfAborted()
  const parser = file === 'python3'
  return new Promise<string>((resolve, reject) => {
    const child = execFile(file, args, {
      signal, timeout: parser ? 5_000 : 15_000, maxBuffer: 4 * 1024 * 1024,
      encoding: 'utf8', killSignal: 'SIGKILL',
    }, (error, stdout) => {
      if (signal?.aborted) return reject(signal.reason)
      if (!error) return resolve(stdout)
      // Native errors include adb argv (serial) and stderr (potential page content).
      if (error.code === 'ENOENT') return reject(new Error(parser ? 'ANDROID_PYTHON_UNAVAILABLE' : 'ANDROID_ADB_UNAVAILABLE'))
      reject(new Error(error.killed ? 'ANDROID_TIMEOUT' : parser ? 'ANDROID_DUMP_FAILED' : 'ANDROID_ADB_FAILED'))
    })
    child.stdin?.on('error', () => { /* the exit callback reports any reader failure */ })
    child.stdin?.end(input)
  })
}

const adb: Command = (args, signal) => command('adb', args, signal)

async function inventory(run: Command, signal?: AbortSignal) {
  const rows = (await run(['devices', '-l'], signal)).split(/\r?\n/)
  const devices: Array<{ serial: string, device: Device }> = []
  for (const row of rows) {
    const match = /^(\S+)\s+(device|unauthorized|offline)(?:\s|$)/.exec(row)
    if (!match || match[1].startsWith('-')) continue
    const serial = match[1]
    const id = 'android-' + createHash('sha256').update(serial).digest('hex').slice(0, 20)
    const model = /\bmodel:([\w.-]+)/.exec(row)?.[1]
    const name = model && !model.includes(serial) ? model.replaceAll('_', ' ').slice(0, 80) : 'Android 设备'
    devices.push({ serial, device: { id, name, state: match[2] as Device['state'] } })
  }
  return devices
}

export async function listAndroidDevices(run: Command = adb): Promise<Device[]> {
  return (await inventory(run)).map(row => row.device)
}

export async function connectAdb(
  id: string, packageName: string, signal: AbortSignal, run: Command = adb,
): Promise<AndroidTransport> {
  if (!id) throw new Error('ANDROID_DEVICE_UNAVAILABLE')
  const entry = (await inventory(run, signal)).find(d => d.device.id === id && d.device.state === 'device')
  if (!entry) throw new Error('ANDROID_DEVICE_UNAVAILABLE')
  signal.throwIfAborted()
  if (leases.has(id)) throw new Error('ANDROID_DEVICE_BUSY')
  leases.add(id)
  let closed = false
  const invoke = (...args: string[]) => {
    if (closed) throw new Error('SESSION_CLOSED')
    signal.throwIfAborted()
    return run(['-s', entry.serial, ...args], signal)
  }
  async function checkForeground() {
    const focus = await invoke('shell', 'dumpsys', 'window')
    const windows = focus.match(/mCurrentFocus=[^\r\n]+/g) ?? []
    const app = windows.length === 1 && /Window\{[^}]*?\s([\w.]+)\//.exec(windows[0])?.[1]
    if (app !== packageName) throw new Error('ANDROID_WRONG_APP')
  }
  return {
    async dump() {
      await checkForeground()
      // Some Android builds cannot stream a hierarchy to /dev/tty. Use an
      // isolated file for that case only, with cleanup independent of cancellation.
      const output = await invoke('exec-out', 'uiautomator', 'dump', '/dev/tty').catch(error => {
        if (error instanceof Error && error.message === 'ANDROID_ADB_FAILED') return ''
        throw error
      })
      const start = output.indexOf('<hierarchy')
      const end = output.lastIndexOf('</hierarchy>')
      if (start >= 0 && end > start) return output.slice(start, end + '</hierarchy>'.length)
      await checkForeground()
      const path = '/data/local/tmp/ai-test-' + randomUUID() + '.xml'
      try {
        await invoke('shell', 'umask 077 && uiautomator dump ' + path)
        return await invoke('exec-out', 'cat', path)
      } finally {
        await run(['-s', entry.serial, 'shell', 'rm', '-f', path], AbortSignal.timeout(3000))
      }
    },
    async tap(x, y) {
      if (![x, y].every(n => Number.isInteger(n) && n >= 0 && n < 32768)) throw new Error('ANDROID_ACTION_DENIED')
      await checkForeground()
      await invoke('shell', 'input', 'tap', String(x), String(y))
    },
    async reset() {
      throw new Error('ANDROID_ACTION_DENIED')
    },
    async close() {
      if (!closed) {
        closed = true
        leases.delete(id)
      }
    },
  }
}
