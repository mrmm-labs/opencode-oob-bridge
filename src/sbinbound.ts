import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { constants, mkdir, open, rm, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { promisify } from "node:util"

import {
  BOT_API_MAX,
  DEFAULT_MEDIA,
  MediaRejected,
  sizeText,
  takenInline,
  verify,
} from "./connectors/telegram-media.ts"
import type { InboundFile } from "./connectors/types.ts"

/** A file of a `message.in`, already under `sb.filesDir`: the core's plugin checked nothing about its content. */
export type SbFileRef = {
  ref: string
  name: string
  mime?: string
  size?: number
  sha256?: string
}

export type SbInbound = {
  /** `sb.filesDir`; unset when the bridge has no spool. */
  dir?: string
  /** `sb.transcribe`: a program given an audio file, printing its text; unset keeps audio as a file. */
  transcribe?: string
  /** Says one line to the operator, in the session's topic. */
  tell(session: string, text: string): Promise<void>
}

// The size limit is the channel plugin's; this is only what a Bot API file can ever be.
const CFG = { ...DEFAULT_MEDIA, maxBytes: BOT_API_MAX }
const run = promisify(execFile)
const REF = /^file\/in\/([^/\\]+)\/([^/\\]+)$/

/** The bytes a ref names, only when they are a plain file of the spool's inbound tree with the announced size and hash. */
async function read(dir: string, f: SbFileRef) {
  const m = REF.exec(f.ref)
  if (!m || [m[1], m[2]].some((p) => p === "." || p === ".."))
    throw new MediaRejected("Its reference is not valid.")
  const path = join(dir, "in", m[1], m[2])
  const h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const st = await h.stat()
    if (!st.isFile() || st.size > CFG.maxBytes)
      throw new MediaRejected("It is not a file of an accepted size.")
    const data = await h.readFile()
    if (
      (f.size !== undefined && data.length !== f.size) ||
      (f.sha256 !== undefined &&
        createHash("sha256").update(data).digest("hex") !== f.sha256)
    )
      throw new MediaRejected("It arrived damaged.")
    return { path, data }
  } finally {
    await h.close()
  }
}

async function transcript(program: string, path: string) {
  const { stdout } = await run(program, [path], { timeout: 120_000 }).catch(
    (err: { code?: number | string; signal?: string }) => {
      throw new MediaRejected(
        `Its transcription failed (${err.code ?? err.signal}).`,
      )
    },
  )
  const text = stdout.trim()
  if (!text) throw new MediaRejected("No words were heard in it.")
  return text
}

/**
 * The files of one message as one prompt: what the model takes inline is attached, any other type is kept 0600 in
 * `inbox/<session>/` with its path told to the agent. A file that cannot be used is said to the operator and to the
 * agent, never dropped silently. `done` removes the spool copies, once the prompt is in.
 */
export async function takeFiles(
  o: SbInbound,
  session: string,
  refs: SbFileRef[],
): Promise<{
  files: InboundFile[]
  notes: string[]
  done(): Promise<void>
}> {
  const files: InboundFile[] = []
  const notes: string[] = []
  const used: string[] = []
  for (const f of refs) {
    try {
      if (!o.dir) throw new MediaRejected("This bridge has no sb.filesDir.")
      const { path, data } = await read(o.dir, f)
      const mime = f.mime?.split(";")[0].trim().toLowerCase()
      const ref = { kind: "document", fileId: "", mime } as const
      if (
        o.transcribe &&
        (mime?.startsWith("audio/") || mime === "application/ogg")
      ) {
        const text = await transcript(o.transcribe, path)
        notes.push(`Voice note, transcribed: ${text}`)
        await o.tell(session, `Heard: ${text}`)
      } else if (takenInline(ref, CFG)) {
        files.push({
          name: f.name,
          mime: verify(ref, data, CFG),
          data: data.toString("base64"),
        })
      } else {
        const inbox = join(
          o.dir,
          "inbox",
          session.replace(/[^A-Za-z0-9_-]/g, "_"),
        )
        await mkdir(inbox, { recursive: true, mode: 0o700 })
        const kept = join(inbox, basename(path))
        // a second delivery of the same message writes it again
        await rm(kept, { force: true })
        await writeFile(kept, data, { mode: 0o600, flag: "wx" })
        notes.push(
          `File received: ${f.name} (${mime ?? "unknown type"}, ${sizeText(data.length)}) saved at ${kept}`,
        )
      }
      used.push(path)
    } catch (err) {
      const why =
        err instanceof MediaRejected
          ? err.message
          : "It did not reach this machine."
      notes.push(`File not received: ${f.name}. ${why}`)
      await o.tell(session, `A file you sent was not taken. ${why}`)
    }
  }
  return {
    files,
    notes,
    async done() {
      for (const p of used) await rm(p, { force: true })
    },
  }
}
