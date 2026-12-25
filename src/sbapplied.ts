/**
 * The chat events this machine applied, by id, so one the core hands on again is not applied twice, across restarts.
 * One line each. Only the process that hosts the bridge writes it, so it is read once.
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
  let ids = new Set(text.split("\n").filter(Boolean))
  const write = async (id: string) => {
    await appendFile(file, `${id}\n`, { mode: 0o600 })
    ids.add(id)
    if (ids.size <= KEEP * 2) return
    ids = new Set([...ids].slice(-KEEP))
    const tmp = `${file}.tmp`
    await writeFile(tmp, `${[...ids].join("\n")}\n`, { mode: 0o600 })
    await rename(tmp, file)
  }
  let last: Promise<unknown> = Promise.resolve()
  return {
    has: (id: string) => ids.has(id),
    /** Rejects when the id could not be written: a command is then not run. */
    add(id: string) {
      const next = last.then(() => write(id))
      last = next.catch(() => {})
      return next
    },
  }
}
