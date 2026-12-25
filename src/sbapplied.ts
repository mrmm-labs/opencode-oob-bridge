/**
 * The chat events this machine applied, by id, so one the core hands on again is not applied twice, across restarts.
 * One line each, a command that only started marked with `?`. Only the process that hosts the bridge writes it, so it is read once.
 */
import { appendFile, readFile, rename, writeFile } from "node:fs/promises"

/** The core owes at most 500 events, so this is ample. */
const KEEP = 2000

export async function appliedLog(file: string) {
  let text = ""
  try {
    text = await readFile(file, "utf8")
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
  }
  // id -> whether it was applied; false for a command that started and was not seen to end
  let ids = new Map<string, boolean>()
  const line = (id: string, done: boolean) => (done ? id : `?${id}`)
  for (const l of text.split("\n").filter(Boolean)) {
    if (l.startsWith("?")) ids.set(l.slice(1), false)
    else ids.set(l, true)
  }
  let lines = ids.size
  const write = async (id: string, done: boolean) => {
    await appendFile(file, `${line(id, done)}\n`, { mode: 0o600 })
    ids.set(id, done)
    if (++lines <= KEEP * 2) return
    ids = new Map([...ids].slice(-KEEP))
    lines = ids.size
    const tmp = `${file}.tmp`
    const body = [...ids].map(([i, d]) => line(i, d)).join("\n")
    await writeFile(tmp, `${body}\n`, { mode: 0o600 })
    await rename(tmp, file)
  }
  let last: Promise<unknown> = Promise.resolve()
  const queue = (id: string, done: boolean) => {
    const next = last.then(() => write(id, done))
    last = next.catch(() => {})
    return next
  }
  return {
    has: (id: string) => ids.has(id),
    unfinished: (id: string) => ids.get(id) === false,
    /** Both reject when the id could not be written: a command is then not run. */
    start: (id: string) => queue(id, false),
    add: (id: string) => queue(id, true),
  }
}
