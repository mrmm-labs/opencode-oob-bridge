import type { ExecFileException } from "node:child_process"

import { log } from "./logger.ts"

/** Why a program gave no answer. Never the error's message: it holds the command, its paths and its output. */
const failure = (err: ExecFileException): string =>
  err.code === "ENOENT"
    ? "not found"
    : typeof err.code === "number"
      ? `exit ${err.code}`
      : (err.code ?? (err.killed ? "timed out" : (err.signal ?? "failed")))

/** Logs each cause once: the error of `program`, or no error when its answer could not be read. */
export function failureLog(
  program: string,
): (err?: ExecFileException) => undefined {
  const logged = new Set<string>()
  return (err) => {
    const reason = err ? failure(err) : "unreadable answer"
    if (logged.has(reason)) return
    logged.add(reason)
    log("probe_failed", { program, reason })
  }
}
