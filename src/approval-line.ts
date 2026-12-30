// The "waiting for approval" line of a session, and the wake once it is decided. Of a tool result only the request id
// is taken; every word shown or sent comes from what Switchboard answers for that id.

import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"

export type View = {
  state: string
  class?: string
  target?: string
  level?: number
  url?: string
  reason?: string
}

export type LineDeps = {
  /** `lease.get` of one request, holding up to `wait` seconds while it is pending. */
  read(id: string, wait: number): Promise<View>
  line(session: string, data: Record<string, unknown>): Promise<unknown>
  wake(session: string, text: string): Promise<unknown>
  busy(session: string): boolean
  pause?: () => Promise<unknown>
  /** Where the requests still waited for are kept over a restart. */
  file?: string
  log(code: string): void
}

type Entry = { session: string; posted?: boolean; known?: boolean }

// the pod's server is `switchboard` with `sb_` tools; the gateway on a desk is `sb`
const TOOL = /^(sb|switchboard)(_sb)?_(access_request|lease_get)$/
const ID = /^rq_[0-9a-z]{1,64}$/
const WAIT = 60
const TRIES = 3
const DAY = 24 * 60 * 60 * 1000

/** Reads with the `switchboard` command, which holds the address and the key of the core. */
export const readWith =
  (command: string) =>
  async (id: string, wait: number): Promise<View> => {
    const params = JSON.stringify({ request_id: id, wait_seconds: wait })
    const stdout = await new Promise<string>((done, fail) => {
      execFile(
        command,
        ["api", "lease.get", params],
        { timeout: (wait + 15) * 1000 },
        (err, out) => (err ? fail(err) : done(String(out))),
      )
    })
    const r = JSON.parse(stdout) as { ok?: boolean; result?: View }
    if (!r.ok || typeof r.result?.state !== "string") throw new Error("refused")
    return r.result
  }

const answered = (
  result: unknown,
): { id: string; state: string } | undefined => {
  const r = result as { structured?: unknown; content?: unknown }
  const parts = Array.isArray(r?.content) ? r.content : []
  for (const c of [
    r?.structured,
    ...parts.map((p) => (p as { text?: string })?.text),
  ]) {
    try {
      const v = (typeof c === "string" ? JSON.parse(c) : c) as {
        request_id?: unknown
        state?: unknown
      }
      if (typeof v?.request_id === "string" && ID.test(v.request_id))
        return { id: v.request_id, state: String(v.state) }
    } catch {
      // not the answer
    }
  }
  return undefined
}

const clean = (s: unknown) =>
  String(s ?? "")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .slice(0, 200)

const outcome = (v: View) =>
  v.state === "active"
    ? "approved"
    : v.state !== "denied"
      ? "ended"
      : v.reason === "approval_timeout"
        ? "expired"
        : v.reason === "approval_declined"
          ? "refused"
          : "not granted"

const MARK: Record<string, string> = {
  approved: "✅ Approved",
  refused: "⛔ Refused",
  expired: "⌛ Expired",
  "not granted": "⛔ Not granted",
  ended: "⌛ Ended",
}

export function approvalLines(d: LineDeps) {
  const pause =
    d.pause ?? (() => new Promise((r) => setTimeout(r, 5000).unref()))
  const open = new Map<string, Entry>()
  let stopped = false

  let saved: Promise<unknown> = Promise.resolve()
  const save = () => {
    const { file } = d
    if (!file) return saved
    const text = JSON.stringify([...open])
    return (saved = saved
      .then(() => writeFile(file, text, { mode: 0o600 }))
      .catch(() => d.log("approval_line_not_saved")))
  }
  const drop = async (id: string) => {
    open.delete(id)
    await save()
  }
  const say = async (session: string, data: Record<string, unknown>) => {
    try {
      await d.line(session, data)
    } catch {
      d.log("approval_line_failed")
    }
  }

  async function follow(id: string, e: Entry) {
    const began = Date.now()
    let failed = 0
    let what = ""
    let v: View | undefined
    while (!stopped) {
      try {
        v = await d.read(id, e.posted ? WAIT : 0)
        failed = 0
      } catch {
        v = undefined
        // an id Switchboard never answered for is not a request of this session
        if ((!e.posted && ++failed >= TRIES) || Date.now() - began > DAY)
          return drop(id)
      }
      if (stopped) return
      if (v && v.state !== "pending") break
      if (v && !e.posted) {
        what = `${clean(v.class)} on ${clean(v.target)}, level ${clean(v.level)}`
        await say(e.session, {
          id,
          text: `⏳ Waiting for approval: ${what}`,
          ...(v.url ? { link: v.url } : {}),
        })
        e.posted = true
        await save()
      }
      await pause()
    }
    if (!v || stopped) return
    const word = outcome(v)
    // decided before the line went out: there is nothing to edit
    if (e.posted)
      await say(e.session, {
        id: `${id}_done`,
        replaces: id,
        text: what ? `${MARK[word]}: ${what}` : `${MARK[word]}: request ${id}`,
      })
    // a turn still running may read the decision itself
    while (!stopped && !e.known && d.busy(e.session)) await pause()
    if (stopped) return
    await drop(id) // before the wake: a restart must not wake twice
    if (e.known) return
    try {
      await d.wake(
        e.session,
        `Switchboard: request ${id} is ${word}. ` +
          (word === "approved"
            ? "Continue the work that waited for it."
            : "Say so, and do not ask for it again by yourself."),
      )
    } catch {
      d.log("approval_wake_failed")
    }
  }

  return {
    async seen(tool: string, session: string, result: unknown) {
      const a = TOOL.test(tool) ? answered(result) : undefined
      if (!a) return
      const e = open.get(a.id)
      if (e) {
        if (a.state !== "pending" && e.session === session) e.known = true
      } else if (a.state === "pending") {
        const next = { session }
        open.set(a.id, next)
        await save()
        void follow(a.id, next)
      }
    },
    async resume() {
      let kept: Array<[string, Entry]> = []
      try {
        if (d.file) kept = JSON.parse(await readFile(d.file, "utf8"))
      } catch {
        return
      }
      for (const [id, e] of kept) {
        open.set(id, e)
        void follow(id, e)
      }
    },
    stop() {
      stopped = true
    },
  }
}
