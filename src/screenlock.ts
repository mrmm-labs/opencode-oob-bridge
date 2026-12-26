/** Whether the screen is locked, asked of the OS: only used when `away.lock` is on. */
import { execFile } from "node:child_process"

import { failureLog } from "./program.ts"

const POLL_MS = 10_000

/** macOS: the session dictionary of the I/O registry says `CGSSessionScreenIsLocked`. */
export const parseLocked = (ioreg: string): boolean =>
  /"CGSSessionScreenIsLocked"\s*=\s*(Yes|1|true)/i.test(ioreg) ||
  /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(ioreg)

/**
 * Polls the OS now and then, never through a shell. The answer is the last one read; undefined where
 * unknown: before the first answer, on another OS, or when the program failed. Each cause is logged once.
 */
export function watchLock(): { locked(): boolean | undefined; stop(): void } {
  let locked: boolean | undefined
  const noIoreg = failureLog("ioreg")
  const noLoginctl = failureLog("loginctl")
  const poll = () => {
    if (process.platform === "darwin")
      execFile(
        "ioreg",
        ["-n", "Root", "-d1", "-a"],
        { timeout: 3000 },
        (err, out) => {
          if (err) locked = noIoreg(err)
          // An open screen has no lock key, so the list that would hold it must be there.
          else if (!out.includes("IOConsoleUsers")) locked = noIoreg()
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
          if (err) locked = noLoginctl(err)
          else if (!hint) locked = noLoginctl()
          else locked = hint === "yes"
        },
      )
  }
  poll()
  const t = setInterval(poll, POLL_MS)
  t.unref?.()
  return { locked: () => locked, stop: () => clearInterval(t) }
}
