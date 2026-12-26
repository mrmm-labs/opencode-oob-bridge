/** Whether the screen is locked, asked of the OS: only used when `away.lock` is on. */
import { execFile, type ExecFileException } from "node:child_process"

import { log } from "./logger.ts"

const POLL_MS = 10_000

/** macOS: the session dictionary of the I/O registry says `CGSSessionScreenIsLocked`. */
export const parseLocked = (ioreg: string): boolean =>
  /"CGSSessionScreenIsLocked"\s*=\s*(Yes|1|true)/i.test(ioreg) ||
  /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(ioreg)

/** Why a program gave no answer. Never the error's message: it holds the command and its output. */
const failure = (err: ExecFileException): string =>
  err.code === "ENOENT"
    ? "not found"
    : typeof err.code === "number"
      ? `exit ${err.code}`
      : (err.code ?? (err.killed ? "timed out" : (err.signal ?? "failed")))

/**
 * Polls the OS now and then, never through a shell. The answer is the last one read; undefined where
 * unknown: before the first answer, on another OS, or when the program failed. Each cause is logged once.
 */
export function watchLock(): { locked(): boolean | undefined; stop(): void } {
  let locked: boolean | undefined
  const logged = new Set<string>()
  const unknown = (program: string, reason: string): undefined => {
    if (logged.has(reason)) return
    logged.add(reason)
    log("probe_failed", { program, reason })
  }
  const poll = () => {
    if (process.platform === "darwin")
      execFile(
        "ioreg",
        ["-n", "Root", "-d1", "-a"],
        { timeout: 3000 },
        (err, out) => {
          if (err) locked = unknown("ioreg", failure(err))
          // An open screen has no lock key, so the list that would hold it must be there.
          else if (!out.includes("IOConsoleUsers"))
            locked = unknown("ioreg", "unreadable answer")
          else locked = parseLocked(out)
        },
      )
    else if (process.platform === "linux")
      execFile(
        "loginctl",
        ["show-session", "self", "-p", "LockedHint"],
        { timeout: 3000 },
        (err, out) => {
          const hint = /LockedHint=(yes|no)/.exec(out)?.[1]
          if (err) locked = unknown("loginctl", failure(err))
          else if (!hint) locked = unknown("loginctl", "unreadable answer")
          else locked = hint === "yes"
        },
      )
  }
  poll()
  const t = setInterval(poll, POLL_MS)
  t.unref?.()
  return { locked: () => locked, stop: () => clearInterval(t) }
}
