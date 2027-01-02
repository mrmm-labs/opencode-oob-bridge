/**
 * Lines about the bridge itself that no channel has taken yet, kept on disk so a restart does not lose them. Each change
 * rewrites the file (0600, renamed into place). At-least-once: a line is said again when the process was killed between the
 * send and the save, or when its send took longer than a stop waits.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"

import { log } from "./logger.ts"

const MAX_LINES = 50

export class UnsaidStore {
  private readonly file?: string
  private readonly lines = new Set<string>()
  private chain: Promise<void> = Promise.resolve()
  private closed = false

  constructor(file?: string) {
    this.file = file
  }

  async load(): Promise<void> {
    if (!this.file) return
    try {
      const all: unknown = JSON.parse(await readFile(this.file, "utf8"))
      if (!Array.isArray(all)) throw new Error("not a list")
      for (const v of all) if (typeof v === "string") this.lines.add(v)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        log("notice_store_error", { reason: "unreadable" })
    }
  }

  /** Oldest first. */
  list(): string[] {
    return [...this.lines]
  }

  /** The same text is kept once, at its last place. */
  add(text: string): void {
    this.lines.delete(text)
    this.lines.add(text)
    for (const old of this.lines) {
      if (this.lines.size <= MAX_LINES) break
      this.lines.delete(old)
      log("notice_dropped", { reason: "too many" })
    }
    this.save()
  }

  delete(text: string): void {
    if (this.lines.delete(text)) this.save()
  }

  /** Resolves when the lines are on disk. */
  flush(): Promise<void> {
    return this.chain
  }

  /** As flush; later changes are not written, as the file then belongs to the next run. */
  close(): Promise<void> {
    this.closed = true
    return this.chain
  }

  private save(): void {
    const file = this.file
    if (!file || this.closed) return
    this.chain = this.chain.then(async () => {
      try {
        await mkdir(dirname(file), { recursive: true })
        await writeFile(`${file}.tmp`, JSON.stringify([...this.lines]), {
          mode: 0o600,
        })
        await rename(`${file}.tmp`, file)
      } catch {
        log("notice_store_error", { reason: "unwritable" })
      }
    })
  }
}
