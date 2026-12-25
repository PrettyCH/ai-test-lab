import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { eventSchema, runSchema, type RunEvent, type RunResult } from '../../contracts/index.js'
import { runSpecSchema } from '../../contracts/lab.js'

const manifest = z.object({
  id: z.uuid(),
  spec: runSpecSchema,
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
})

function read(dir: string, file: string) {
  const path = join(dir, file)
  // Ignore symlinks, devices, and other non-regular files in the output tree.
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return
  return readFileSync(path, 'utf8')
}

function trace(dir: string, id: string) {
  const events: RunEvent[] = []
  let complete = false
  try {
    const lines = (read(dir, 'trace.jsonl') ?? '').split('\n')
    // Only newline-terminated records were committed by the old writer.
    const tail = lines.pop()
    for (const line of lines) {
      const event = eventSchema.parse(JSON.parse(line))
      if (event.runId !== id || event.seq !== events.length + 1 ||
        (events.length === 0) !== (event.type === 'start') || events.at(-1)?.type === 'finish') {
        return { events, complete: false }
      }
      events.push(event)
    }
    complete = tail === '' && events.at(-1)?.type === 'finish'
  } catch {
    // Retain only the contiguous prefix before an invalid line.
  }
  return { events, complete }
}

export function* legacyRuns(root: string, imported: (id: string) => boolean) {
  for (const folder of readdirSync(root, { withFileTypes: true })) {
    if (!folder.isDirectory() || !z.uuid().safeParse(folder.name).success || imported(folder.name)) continue
    const dir = join(root, folder.name)
    let meta: z.infer<typeof manifest>
    try {
      const json = read(dir, 'lab.json')
      if (!json) continue // CLI runs do not have a workbench manifest.
      meta = manifest.parse(JSON.parse(json))
      if (meta.id !== folder.name) continue
    } catch {
      continue
    }
    const { events, complete } = trace(dir, meta.id)
    let result: RunResult | undefined
    try {
      const json = read(dir, 'result.json')
      if (json) {
        const raw = runSchema.parse(JSON.parse(json))
        if (raw.runId === meta.id && raw.mode === meta.spec.mode) {
          result = complete ? raw : { ...raw, artifactStatus: 'incomplete' }
        }
      }
    } catch {
      // A missing or unreadable result is recorded as an interrupted run.
    }
    yield { meta, events, result }
  }
}
