/**
 * What must outlive a restart: the questions and permissions asked in chat and not answered yet, and the topics shown.
 * Private to the user, bounded in number, size and age; a failure is logged by code, never with what it holds.
 */
import { readFile, rename, writeFile } from "node:fs/promises"

import type { Open } from "./sb.ts"

const COUNT = 200
const BYTES = 256 * 1024
const AGE_MS = 24 * 3_600_000

type Entry<T> = { root: string; at: number; open: T }

export async function openStore<T = Open>(
  file: string | undefined,
  now: () => number,
  log: (event: string) => void,
  age = AGE_MS,
) {
  let kept = new Map<string, Entry<T>>()
  if (file) {
    try {
      kept = new Map(JSON.parse(await readFile(file, "utf8")))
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
