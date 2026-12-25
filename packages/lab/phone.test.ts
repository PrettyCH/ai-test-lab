import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runSpecSchema } from '../../contracts/lab.js'
import { getStatus, runExperiment } from './index.js'

// Exercise the non-fixture path, including child-process argv and Python XML
// decoding. PATH contains only the test double and the real Python interpreter.
test('Android 外部目标通过命令行桥接，仅观察、授权点击和错误包名分别处理', {
  skip: process.platform === 'win32',
}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-test-device-'))
  const path = process.env.PATH
  t.after(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  })
  const python = execFileSync('python3', ['-c', 'import sys;print(sys.executable)'], { encoding: 'utf8' }).trim()
  symlinkSync(python, join(dir, 'python3'))
  const marker = join(dir, 'adb.click')
  writeFileSync(join(dir, 'adb'), `#!/bin/sh
case "$*" in
  'devices -l') echo 'sample123 device model:Local_Phone' ;;
  '-s sample123 shell dumpsys window') echo 'mCurrentFocus=Window{a0 u0 com.example.notes/.MainActivity}' ;;
  '-s sample123 exec-out uiautomator dump /dev/tty')
    value=false
    if [ -e "$0.click" ]; then value=true; fi
    printf '<hierarchy><node package="com.example.notes" text="显示标签" class="android.widget.Switch" enabled="true" clickable="true" checked="%s" bounds="[0,0][160,60]"/></hierarchy>' "$value"
    ;;
  '-s sample123 shell input tap 80 30') echo 1 > "$0.click" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 })
  process.env.PATH = dir
  const { devices } = await getStatus()
  assert.equal(devices.length, 1)
  assert.doesNotMatch(JSON.stringify(devices), /sample123/)
  const run = (allow: string[], packageName = 'com.example.notes') => runExperiment(runSpecSchema.parse({
    name: '公开控件探索', target: 'android', deviceId: devices[0].id, packageName, planner: 'local', allow,
  }), { runId: 'android', signal: new AbortController().signal, onEvent: () => {} })
  const read = await run([])
  assert.equal(read.steps, 0)
  assert.equal(read.features[0].status, 'skipped')
  assert.equal(read.features[0].skipCode, 'permission')
  const wrong = await run(['显示标签'], 'com.example.other')
  assert.match(wrong.reason, /前台应用/)
  assert.equal(existsSync(marker), false)
  const click = await run(['显示标签'])
  assert.equal(click.steps, 1)
  assert.equal(click.features[0].status, 'observed')
  assert.equal(existsSync(marker), true)
})
