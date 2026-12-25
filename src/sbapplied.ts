/**
 * The chat events this machine applied, by id, so one the core hands on again is not applied twice, across restarts.
 * One line each, appended: the OpenCode processes share the file.
 */
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs"

/** The core owes at most 500 events, so this is ample. */
const KEEP = 2000

export function appliedLog(file: string) {
  const ids = () => {
    try {
      return readFileSync(file, "utf8").split("\n").filter(Boolean)
    } catch {
      // Unreadable: `add` then fails too, and a command whose id cannot be written does not run.
      return []
    }
  }
  return {
    has: (id: string) => ids().includes(id),
    add(id: string) {
      appendFileSync(file, `${id}\n`, { mode: 0o600 })
      const all = ids()
      if (all.length <= KEEP * 2) return
      const tmp = `${file}.${process.pid}`
      writeFileSync(tmp, `${all.slice(-KEEP).join("\n")}\n`, { mode: 0o600 })
      renameSync(tmp, file)
    },
  }
}
