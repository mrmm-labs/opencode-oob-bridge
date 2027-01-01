/** Keeps the button settings of `oob-buttons.jsonc` current while the bridge runs, and the last good copy of them. */
import { readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { DEFAULTS, parseButtons, type Buttons } from "./buttons.ts"
import { log } from "./logger.ts"

const EVERY_MS = 10_000

export type ButtonFile = {
  /** The `/oob status` line; undefined when there is nothing to say. */
  line(): string | undefined
  stop(): void
}

/** Applies the file now, then again after every change of its content. */
export async function watchButtons(o: {
  path: string
  /** The state directory, for the last good copy. */
  dir: string
  apply: (b: Buttons) => void
  tell: (text: string) => void
  everyMs?: number
}): Promise<ButtonFile> {
  const copy = join(o.dir, "oob-buttons.last.jsonc")
  /** The content handled last: undefined without a file, null when it cannot be read. */
  let seen: string | null | undefined
  let misses = 0
  let problem: string | undefined

  const kept = await readFile(copy, "utf8").catch(() => undefined)
  const last = kept === undefined ? undefined : parseButtons(kept)
  if (last && "buttons" in last) {
    o.apply(last.buttons)
    seen = kept
    problem = last.warnings.join("; ") || undefined
  } else if (last) log("buttons_copy_refused", { reason: last.error })

  const keep = async (text: string) => {
    try {
      await writeFile(copy + ".tmp", text, { mode: 0o600 })
      await rename(copy + ".tmp", copy)
    } catch (err) {
      log("buttons_copy_failed", { message: (err as Error).message })
    }
  }
  const refuse = (why: string) => {
    problem = why
    log("buttons_refused", { reason: why })
    o.tell(
      `⚠ The button settings were not applied: ${why}. The last good ones stay in use.`,
    )
  }

  const check = async () => {
    const next = await readFile(o.path, "utf8").catch(
      (err: NodeJS.ErrnoException) =>
        err.code === "ENOENT" ? undefined : null,
    )
    if (next !== undefined) misses = 0
    if (next === seen) return
    // an editor that replaces the file leaves a moment without one
    if (next === undefined && ++misses < 2) return
    seen = next
    if (next === undefined) {
      problem = undefined
      o.apply(DEFAULTS)
      await rm(copy, { force: true }).catch(() => {})
      log("buttons_removed")
      return o.tell(
        "🔘 The button settings file is gone: the default buttons are back.",
      )
    }
    if (next === null) return refuse("the file cannot be read")
    const r = parseButtons(next)
    if ("error" in r) return refuse(r.error)
    problem = r.warnings.join("; ") || undefined
    o.apply(r.buttons)
    await keep(next)
    log("buttons_applied", { warnings: r.warnings.length })
    o.tell(["🔘 New button settings are in use.", ...r.warnings].join("\n⚠ "))
  }

  await check()
  let running = false
  const timer = setInterval(async () => {
    if (running) return
    running = true
    await check().catch((err: Error) =>
      log("buttons_error", { message: err.message }),
    )
    running = false
  }, o.everyMs ?? EVERY_MS)
  timer.unref()
  return {
    line: () => problem,
    stop: () => clearInterval(timer),
  }
}
