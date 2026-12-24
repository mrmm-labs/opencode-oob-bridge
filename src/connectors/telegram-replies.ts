/**
 * The final replies still waiting for a retry, kept on disk so a restart does not lose them. Each change rewrites the
 * file (0600, renamed into place). At-least-once: a process killed during an attempt sends the parts of that attempt
 * again.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"

import { log } from "../logger.ts"

const MAX_REPLIES = 50
const MAX_BYTES = 1024 * 1024
const MAX_AGE_MS = 24 * 3600_000

export type PendingReply = {
  session: { id: string; name: string }
  text: string
  attempt: number
  shown: Array<{ id: number; html: string }>
  ids: number[]
  /** When the first try started. */
  since: number
  /** The first try was refused because the operator is present: such a reply is never held. */
  mutedFirst?: boolean
  /** Waiting for the operator to be away; sent with the others, oldest first. */
  held?: boolean
  /** It already says that it is delayed. */
  marked?: boolean
}

const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v))

export class ReplyStore {
  private readonly file: string | undefined
  private readonly open = new Map<string, PendingReply>()
  private chain: Promise<void> = Promise.resolve()

  constructor(file?: string) {
    this.file = file
  }

  get(key: string): PendingReply | undefined {
    return this.open.get(key)
  }

  /** The held replies, oldest first. */
  held(): Array<[string, PendingReply]> {
    return [...this.open]
      .filter(([, v]) => v.held)
      .sort(([, a], [, b]) => a.since - b.since)
  }

  /** Gives up what is too old. */
  async expire(now: number): Promise<void> {
    let gone = false
    for (const [k, v] of this.open)
      if (now - v.since > MAX_AGE_MS) {
        this.drop(k, v, "expired")
        gone = true
      }
    if (gone) await this.save()
  }

  /** What a previous run left, oldest first; what is too old is given up. */
  async load(now: number): Promise<Array<[string, PendingReply]>> {
    if (!this.file) return []
    try {
      const all = JSON.parse(await readFile(this.file, "utf8")) as Array<
        [string, PendingReply]
      >
      for (const [k, v] of all) this.open.set(k, v)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        log("reply_store_error", { reason: "unreadable" })
      return []
    }
    await this.expire(now)
    return [...this.open].sort(([, a], [, b]) => a.since - b.since)
  }

  /** False when the reply is too large to keep: it is then retried by this process only, and never held. */
  async set(key: string, reply: PendingReply): Promise<boolean> {
    if (size([[key, reply]]) > MAX_BYTES) {
      log("reply_unsaved", { session: reply.session.id, reason: "too large" })
      this.open.delete(key)
      await this.save()
      return false
    }
    this.open.set(key, reply)
    for (const [k, v] of this.open) {
      if (this.open.size <= MAX_REPLIES && size([...this.open]) <= MAX_BYTES)
        break
      this.drop(k, v, "too many waiting")
    }
    await this.save()
    return true
  }

  delete(key: string): Promise<void> {
    return this.open.delete(key) ? this.save() : this.chain
  }

  private drop(key: string, reply: PendingReply, reason: string): void {
    this.open.delete(key)
    log("reply_dropped", { session: reply.session.id, reason })
  }

  private save(): Promise<void> {
    const file = this.file
    if (!file) return this.chain
    return (this.chain = this.chain.then(async () => {
      try {
        await mkdir(dirname(file), { recursive: true })
        await writeFile(`${file}.tmp`, JSON.stringify([...this.open]), {
          mode: 0o600,
        })
        await rename(`${file}.tmp`, file)
      } catch {
        log("reply_store_error", { reason: "unwritable" })
      }
    }))
  }
}
