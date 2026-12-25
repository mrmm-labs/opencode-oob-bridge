/** The agent tool `oob_send_file`: which files may leave, and how they are sent. Never reads or logs contents here. */
import {
  constants,
  lstat,
  open,
  realpath,
  type FileHandle,
} from "node:fs/promises"
import { homedir } from "node:os"
import { basename, extname, resolve, sep } from "node:path"

import { findSecretWithin, type Finding } from "./filescan.ts"
import type { Scrub } from "./scrub.ts"

export const TOOL_NAME = "oob_send_file"
/** The Bot API cap for an uploaded file. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024
/** The Bot API cap for a photo. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024
export const CAPTION_MAX = 1024
/** The most of a file that is scanned: what the scrubber takes in one request. */
export const MAX_SCAN_BYTES = 4 * 1024 * 1024

const IMAGES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
}

export type FileKind = "photo" | "document"

/** A file checked and ready: `read` loads it only when a connector has a place to send it. */
export type FileJob = {
  name: string
  kind: FileKind
  type: string
  size: number
  read(): Promise<Uint8Array>
}

export type FileOutcome =
  | { ok: true; message: string }
  | { ok: false; error: string }
export type Prepared =
  | { ok: true; file: FileJob }
  | { ok: false; error: string }

const mb = (n: number) => (n / (1024 * 1024)).toFixed(1) + " MB"

// A UTF-16 text is full of NUL bytes, so it is told by its mark.
function decode(data: Uint8Array): string | undefined {
  const be = data[0] === 0xfe && data[1] === 0xff
  const le = data[0] === 0xff && data[1] === 0xfe
  // the same two bytes and two zeros open UTF-32, which is not read
  if (le && data[2] === 0 && data[3] === 0) return undefined
  if (be || le) {
    const copy = Buffer.from(data.subarray(2, data.length - (data.length % 2)))
    return (be ? copy.swap16() : copy).toString("utf16le")
  }
  return data.includes(0) ? undefined : Buffer.from(data).toString("utf8")
}

/** The line, from 1, of the first difference between two texts. */
function changedLine(a: string, b: string): number {
  const other = b.split("\n")
  return a.split("\n").findIndex((line, i) => line !== other[i]) + 1
}

/**
 * Whether the contents of the file `name` may leave. A file is refused or sent
 * as it is, never altered; `note` says that it was not read.
 */
export async function scanContents(
  data: Uint8Array,
  scrub: Scrub | undefined,
  name: string,
  timeoutMs?: number,
): Promise<{ error?: string; note?: string }> {
  if (data.length > MAX_SCAN_BYTES)
    return { note: "Not scanned for secrets: over 4 MB." }
  const text = decode(data)
  if (text === undefined)
    return { note: "Not scanned for secrets: binary file." }
  const found = ({ pattern, line }: Finding) => ({
    error: `contains what looks like a secret (${pattern}, line ${line}), so not sent`,
  })
  let finding: Finding | undefined
  try {
    finding = await findSecretWithin(text, name, timeoutMs)
  } catch {
    return { error: "could not be scanned for secrets in time, so not sent" }
  }
  if (finding) return found(finding)
  if (!scrub) return {}
  try {
    const clean = await scrub(text)
    return clean === text
      ? {}
      : found({ pattern: "scrubber", line: changedLine(text, clean) })
  } catch {
    return {
      error:
        "could not be scanned, the secret scrubber is unavailable: not sent",
    }
  }
}

/** Checks a path and the `as` choice. A symlink must stay inside the home directory; anything but a regular file is refused. */
export async function prepareFile(o: {
  path: unknown
  as?: unknown
  cwd?: string
  home?: string
  /** The secret-file rule an absolute path falls under. */
  secret?: (path: string) => string | undefined | Promise<string | undefined>
}): Promise<Prepared> {
  const as = o.as ?? "auto"
  if (as !== "auto" && as !== "photo" && as !== "document")
    return { ok: false, error: "as must be photo, document or auto" }
  if (typeof o.path !== "string" || o.path.trim() === "")
    return { ok: false, error: "path is required" }
  const home = o.home ?? homedir()
  const raw = o.path.trim()
  const path = resolve(
    o.cwd ?? process.cwd(),
    raw === "~" || raw.startsWith("~/") ? home + raw.slice(1) : raw,
  )
  const secret = (rule: string) =>
    ({
      ok: false,
      error: `${basename(path)} is on the secret-file list (${rule}), so not sent`,
    }) as const
  let handle: FileHandle | undefined
  try {
    const link = (await lstat(path)).isSymbolicLink()
    const given = await o.secret?.(path)
    if (given) return secret(given)
    // checked, measured and read through one handle, so a swap changes nothing
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    const s = await handle.stat()
    // every link followed, those of the parent folders too
    const real = await realpath(path)
    if (link) {
      const root = await realpath(home).catch(() => home)
      if (real !== root && !real.startsWith(root + sep))
        return {
          ok: false,
          error: "a symlink pointing outside your home is refused",
        }
    }
    const found = await o.secret?.(real)
    if (found) return secret(found)
    const now = await lstat(real)
    if (now.ino !== s.ino || now.dev !== s.dev)
      return { ok: false, error: "that file changed while it was checked" }
    if (s.isDirectory()) return { ok: false, error: "that is a directory" }
    if (!s.isFile()) return { ok: false, error: "that is not a regular file" }
    if (s.size > MAX_FILE_BYTES)
      return {
        ok: false,
        error: `file is ${mb(s.size)}, over the ${mb(MAX_FILE_BYTES)} limit`,
      }
    const image = IMAGES[extname(path).toLowerCase()]
    if (as === "photo" && !image)
      return { ok: false, error: "only png, jpg and webp can go as a photo" }
    if (as === "photo" && s.size >= MAX_PHOTO_BYTES)
      return {
        ok: false,
        error: "a photo must be under 10 MB; use as: document",
      }
    const kind: FileKind =
      as === "photo" || (as === "auto" && image && s.size < MAX_PHOTO_BYTES)
        ? "photo"
        : "document"
    const data = await handle.readFile()
    if (data.length > MAX_FILE_BYTES)
      return { ok: false, error: "file grew past the limit" }
    const size = data.length
    return {
      ok: true,
      file: {
        name: basename(path),
        kind,
        type: image ?? "application/octet-stream",
        size,
        read: async () => data,
      },
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return {
      ok: false,
      error: code === "ENOENT" ? "file not found" : "cannot read that file",
    }
  } finally {
    await handle?.close()
  }
}

export const TOOL_DESCRIPTION =
  "Send a local file to the Telegram topic of this session (images under 10 MB as a photo, everything else as a document; up to 50 MB). A text file with a secret in it is refused. Fails when the session has no topic."

/** The tool the host registers: `send` is given the calling session and the raw input. */
export const fileTool = (
  send: (
    sessionID: string,
    input: Record<string, unknown>,
  ) => Promise<FileOutcome>,
) => ({
  name: TOOL_NAME,
  description: TOOL_DESCRIPTION,
  input: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path of the file to send" },
      caption: {
        type: "string",
        description: "Optional caption (1024 characters at most)",
      },
      as: {
        type: "string",
        enum: ["photo", "document", "auto"],
        description:
          "auto (default): images under 10 MB as a photo, the rest as a document",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  execute: async (input: Record<string, unknown>, c: { sessionID: string }) => {
    const r = await send(c.sessionID, input ?? {})
    return r.ok
      ? { content: r.message }
      : { content: "Error: " + r.error, metadata: { error: true } }
  },
})
