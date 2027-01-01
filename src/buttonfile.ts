/** Keeps the button settings of `oob-buttons.jsonc` current while the bridge runs, and the last good copy of them. */
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"

import {
  DEFAULTS,
  MAX_FILE,
  parseButtons,
  TOO_BIG,
  type Buttons,
  type Entry,
} from "./buttons.ts"
import { RESERVED } from "./commandmenu.ts"
import { log } from "./logger.ts"

const EVERY_MS = 10_000

export type ButtonFile = {
  /** The `/oob status` line; undefined when there is nothing to say. */
  line(): string | undefined
  stop(): void
}

type Read = { text: string } | { why: string } | undefined

/** The file's text, or why it is not read; undefined without a file. Reading a pipe would never end. */
async function read(path: string): Promise<Read> {
  try {
    const s = await stat(path)
    if (!s.isFile()) return { why: "it is not a regular file" }
    if (s.size > MAX_FILE) return { why: TOO_BIG }
    return { text: await readFile(path, "utf8") }
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT"
      ? undefined
      : { why: "the file cannot be read" }
  }
}

/** What every member can use now and could not before, or what does something else now: buttons by their id, commands by what is typed. */
const opened = (was: Buttons, now: Buttons): string[] => {
  const typed = (b: Buttons) =>
    (b.commands ?? [])
      .filter((id) => !RESERVED.has(id))
      .map((id) => b.actions.get(id)!)
  const before = typed(was)
  const named = (e: Entry) => {
    const a = e.action
    const does = "command" in a ? a.command : "control" in a ? a.control : e.id
    const more = [
      ...(does === e.id ? [] : [does]),
      ...("args" in a && a.args ? ["with fixed arguments"] : []),
    ].join(" ")
    return more ? `${e.id} (${more})` : e.id
  }
  return [
    ...[...now.actions.values()]
      .filter(
        (e) =>
          e.tap === "group" &&
          e.action.type !== "open" &&
          was.actions.get(e.id)?.print !== e.print,
      )
      .map(named),
    // who can type it does not depend on `tap`, but for a stop it does, and above it is named when it opens
    ...typed(now)
      .filter(
        (e) =>
          !(e.action.type === "control" && e.action.control === "stop") &&
          !before.some(
            (x) => x.id === e.id && isDeepStrictEqual(x.action, e.action),
          ),
      )
      .map((e) => "/" + named(e)),
  ].sort()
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
  /** What was handled last: the content, or why there was none. Undefined without a file. */
  let seen: string | undefined
  let used = DEFAULTS
  let misses = 0
  let problem: string | undefined

  const kept = await read(copy)
  const last = kept && "text" in kept ? parseButtons(kept.text) : undefined
  if (last && "buttons" in last) {
    o.apply((used = last.buttons))
    seen = JSON.stringify(kept)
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
      `⚠ The button settings were not applied: ${why}. ${used === DEFAULTS ? "The default buttons are in use." : "The last good ones stay in use."}`,
    )
  }

  const check = async () => {
    const next = await read(o.path)
    if (next) misses = 0
    const now = next && JSON.stringify(next)
    if (now === seen) return
    // an editor that replaces the file leaves a moment without one
    if (!next && ++misses < 2) return
    seen = now
    if (!next) {
      problem = undefined
      o.apply((used = DEFAULTS))
      await rm(copy, { force: true }).catch(() => {})
      log("buttons_removed")
      return o.tell(
        "🔘 The button settings file is gone: the default buttons are back.",
      )
    }
    if ("why" in next) return refuse(next.why)
    const r = parseButtons(next.text)
    if ("error" in r) return refuse(r.error)
    problem = r.warnings.join("; ") || undefined
    const open = opened(used, r.buttons)
    o.apply((used = r.buttons))
    await keep(next.text)
    log("buttons_applied", { warnings: r.warnings.length })
    o.tell(
      [
        "🔘 New button settings are in use.",
        ...(open.length
          ? [`Everyone in the group can now use: ${open.join(", ")}.`]
          : []),
        ...r.warnings,
      ].join("\n⚠ "),
    )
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
