/**
 * What must outlive a restart: the questions and permissions asked in chat and not answered yet, and the topics shown.
 * Private to the user, bounded in number, size and age; a failure is logged by code, never with what it holds.
 */
import { readFile, rename, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { Open } from "./sb.ts"

const COUNT = 200
const BYTES = 256 * 1024
const AGE_MS = 24 * 3_600_000

type Entry<T> = { root: string; at: number; open: T }

function isEntry<T>(v: unknown): v is [string, Entry<T>] {
  if (!Array.isArray(v) || typeof v[0] !== "string") return false
  const e = v[1] as Partial<Entry<T>> | null | undefined
  return (
    typeof e?.root === "string" &&
    typeof e.at === "number" &&
    typeof e.open === "object" &&
    e.open !== null
  )
}

export async function openStore<T = Open>(
  file: string | undefined,
  now: () => number,
  log: (event: string) => void,
  age = AGE_MS,
) {
  const kept = new Map<string, Entry<T>>()
  if (file) {
    try {
      const read = JSON.parse(await readFile(file, "utf8")) as unknown[]
      const good = read.filter(isEntry<T>)
      if (good.length < read.length) log("sb_open_unread")
      // the clock may have gone back since; a date in the future would never expire
      for (const [id, e] of good)
        kept.set(id, { ...e, at: Math.min(e.at, now()) })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") log("sb_open_unread")
    }
  }
  const fresh = (e: Entry<T> | undefined) =>
    e !== undefined && now() - e.at <= age
  const trim = () => {
    for (const [id, e] of kept) if (!fresh(e)) kept.delete(id)
    while (kept.size > COUNT) kept.delete(kept.keys().next().value as string)
    let body = JSON.stringify([...kept])
    while (Buffer.byteLength(body) > BYTES) {
      kept.delete(kept.keys().next().value as string)
      body = JSON.stringify([...kept])
    }
    return body
  }
  let last: Promise<unknown> = Promise.resolve()
  const save = () => {
    const body = trim()
    if (!file) return Promise.resolve()
    const next = last.then(async () => {
      try {
        await writeFile(`${file}.tmp`, body, { mode: 0o600 })
        await rename(`${file}.tmp`, file)
      } catch {
        log("sb_open_unwritten")
      }
    })
    last = next
    return next
  }
  trim()
  return {
    get(id: string): T | undefined {
      const e = kept.get(id)
      return fresh(e) ? e!.open : undefined
    },
    has: (id: string) => fresh(kept.get(id)),
    /** What a root's chat was asked, oldest first. */
    of: (root: string) =>
      [...kept]
        .filter(([, e]) => e.root === root && fresh(e))
        .map(([id, e]) => [id, e.open] as const),
    entries: () => [...kept].map(([id, e]) => [id, e.open] as const),
    /** The sessions whose readers an answer would come through. */
    roots: () => [...new Set([...kept.values()].map((e) => e.root))],
    set(id: string, root: string, open: T) {
      kept.delete(id)
      kept.set(id, { root, at: now(), open })
      return save()
    },
    delete(id: string) {
      return kept.delete(id) ? save() : Promise.resolve()
    },
  }
}

/**
 * The open topics of the sessions in the topics file that `channel` kept when the bridge ran its own Telegram channel, so that they are
 * marked and closed too. Only read. Nothing without the file, or when it was last written before `since`.
 */
export async function topicsBefore(
  dir: string | undefined,
  channel: string,
  since: number,
) {
  const out: { id: string; name: string; marked: boolean }[] = []
  if (!dir) return out
  try {
    const file = join(dir, `${channel}-topics.json`)
    if ((await stat(file)).mtimeMs < since) return out
    const topics = JSON.parse(await readFile(file, "utf8")) as Record<
      string,
      { name?: unknown; marked?: unknown; closed?: unknown } | null
    >
    for (const [key, t] of Object.entries(topics)) {
      const id = key.slice(key.indexOf(":") + 1)
      if (!id.startsWith("ses_") || t?.closed) continue
      if (typeof t?.name === "string" && t.name)
        out.push({ id, name: t.name, marked: t.marked === true })
    }
  } catch {
    // absent or broken: those topics stay as they are
  }
  return out
}
