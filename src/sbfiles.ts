/** Files out under transport `sb`: written to the spool the core's plugin uploads from, then announced as `file.send`. */
import { createHash, randomUUID } from "node:crypto"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { extname, join } from "node:path"

import type { Outlet } from "./bridge.ts"
import { filterSecrets } from "./filter.ts"
import { CAPTION_MAX } from "./sendfile.ts"

/** The contract allows 128 characters; a bound in bytes also fits the file system's. */
const NAME_MAX = 128

type Part = {
  name: string
  mime: string
  as: "photo" | "document"
  data: Uint8Array
}

type Deps = {
  dir: string | undefined
  publish(type: string, data: unknown): Promise<unknown>
  /** True when a notice whose caller does not say makes no sound now. */
  quiet?: () => boolean
  log(event: string, fields?: Record<string, unknown>): void
}

/** A name that is one path segment, within the bound, its extension kept. */
function safeName(raw: string): string {
  const clean = raw.replace(/[/\\\p{Cc}]/gu, "_")
  if (clean === "" || clean === "." || clean === "..") return "file"
  let ext = extname(clean)
  if (Buffer.byteLength(ext) > 32) ext = ""
  const stem = Array.from(clean.slice(0, clean.length - ext.length))
  while (Buffer.byteLength(stem.join("") + ext) > NAME_MAX) stem.pop()
  return stem.join("") + ext
}

export function sbFiles(d: Deps): Omit<Outlet, "alert"> {
  /** Never throws and never logs a name or an error text: a file system error carries the path. */
  const send = async (session: string, parts: Part[], caption: string) => {
    if (!d.dir || parts.some((p) => p.data.length === 0)) return false
    const dirs: string[] = []
    try {
      const files = []
      for (const p of parts) {
        const id = randomUUID()
        const name = safeName(p.name)
        const dir = join(d.dir, "out", id)
        await mkdir(dir, { recursive: true, mode: 0o700 })
        dirs.push(dir)
        await writeFile(join(dir, name), p.data, { mode: 0o600, flag: "wx" })
        files.push({
          ref: `file/out/${id}/${name}`,
          name,
          mime: p.mime,
          size: p.data.length,
          sha256: createHash("sha256").update(p.data).digest("hex"),
          as: p.as,
        })
      }
      await d.publish("local.opencode.file.send", {
        session,
        id: randomUUID(),
        text: caption.slice(0, CAPTION_MAX),
        files,
      })
      return true
    } catch {
      d.log("sb_file_failed", { session, files: parts.length })
      await Promise.all(
        dirs.map((p) =>
          rm(p, { recursive: true, force: true }).catch(() => {}),
        ),
      )
      return false
    }
  }

  return {
    id: "sb",
    async notice(session, text, silent = d.quiet?.()) {
      try {
        await d.publish("local.opencode.session.notice", {
          session,
          id: randomUUID(),
          // masked before the cut: half a secret matches no pattern
          text: filterSecrets(text).slice(0, 1000),
          ...(silent ? { silent } : {}),
        })
        return true
      } catch {
        d.log("sb_notice_failed", { session })
        return false
      }
    },
    async digest(text) {
      try {
        await d.publish("local.opencode.command.reply", {
          id: randomUUID(),
          command: "digest",
          ok: true,
          text: filterSecrets(text).slice(0, 4000),
          place: "general",
        })
        return true
      } catch {
        d.log("sb_digest_failed")
        return false
      }
    },
    async file(session, f, caption) {
      if (!d.dir) return { ok: false, error: "sending files needs sb.filesDir" }
      if (f.size === 0) return { ok: false, error: "that file is empty" }
      let data: Uint8Array
      try {
        data = await f.read()
      } catch {
        return { ok: false, error: "cannot read that file" }
      }
      const part = { name: f.name, mime: f.type, as: f.kind, data }
      return (await send(session.id, [part], caption))
        ? { ok: true }
        : { ok: false, error: "could not send the file" }
    },
    photos: (session, images, caption) =>
      send(
        session.id,
        images.map((data, i) => ({
          name: `diff-${i + 1}.png`,
          mime: "image/png",
          as: "photo",
          data,
        })),
        caption,
      ),
    document: (session, name, text, caption) =>
      send(
        session.id,
        [
          {
            name,
            mime: name.endsWith(".patch") ? "text/x-diff" : "text/plain",
            as: "document",
            data: Buffer.from(text),
          },
        ],
        caption,
      ),
  }
}
