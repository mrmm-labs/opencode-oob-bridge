/**
 * The secret check of a file to send. It is the one of messages, except that
 * where a value follows a name, a variable, a call or a placeholder is let
 * through: source code is full of them.
 */
import { parentPort, Worker, workerData } from "node:worker_threads"

import { knownSecretAt, PATTERNS } from "./filter.ts"

export type Finding = { pattern: string; line: number }

/** A scan that takes longer refuses the file. */
export const SCAN_TIMEOUT_MS = 10_000

// Where an unquoted value is the text itself. A name with no extension counts.
const CONFIG =
  /(?:\.env[^/]*|\.(?:ya?ml|ini|cfg|conf|properties|toml|sh|bash|zsh|envrc)|(?:^|\/)\.?[^./]+)$/i

// a shell or template variable
const VARIABLE = /^(?:\$(?:\{.*|\(.*|[A-Za-z_]\w*$)|\{|%|<)/
const PLACEHOLDER =
  /^(?:x{3,}|\*{3,}|\.{3,}|…|change[-_]?me|redacted|\[redacted\]?|placeholder|example|dummy|none|null|undefined|bearer|basic|token|your[-_][\w-]+|\w+[-_]here)$/i
const ENV = /^(?:process\.env|os\.environ|os\.Getenv|import\.meta\.env)\b/
const CALL = /^[&*!]*[A-Za-z_][\w.?!:>-]*[([]/
// a slice conversion of a variable; of a quoted text the value ends at the "("
const CONVERSION = /^[&*!]*(?:\[\])+[A-Za-z_][\w.]*\([^)]/
// a type, as `[]byte` or `[32]*pkg.Key`
const TYPE =
  /^[&*]*(?:\[\d*\]|map\[[A-Za-z_][\w.]*\])+\*?[A-Za-z_][\w.]*(?:\{\})?[)\]}.:]*$/
// no digits: a generated secret nearly always has some
const NAME = /^[&*!]*[A-Za-z_]+(?:(?:\?\.|\.|::|->)[A-Za-z_]+)*[!?)\]}.:]*$/

function isReference(value: string, quoted: boolean, file: string): boolean {
  const bare = value.startsWith("\x60") ? value.slice(1) : value
  if (VARIABLE.test(bare)) return true
  if (PLACEHOLDER.test(bare.replace(/(?<![.,;:)}\]\x60])[.,;:)}\]\x60]+$/, "")))
    return true
  if (quoted || CONFIG.test(file)) return false
  return [ENV, CALL, CONVERSION, TYPE, NAME].some((re) => re.test(bare))
}

/** The first secret in the text of the file named \`file\`: the pattern and its line, never the value. */
export function findSecret(text: string, file: string): Finding | undefined {
  const at = (pattern: string, index: number) => ({
    pattern,
    line: text.slice(0, index).split("\n").length,
  })
  const registered = knownSecretAt(text)
  if (registered >= 0) return at("registered-secret", registered)
  for (const { name, re, to, value } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      // some shapes are only a secret when their own replacement says so
      if (typeof to === "function" && to(...(m as string[])) === m[0]) continue
      if (value) {
        const given = value === "second" ? m[2] : m[0].slice(m[1].length)
        const quoted =
          value === "after" &&
          (/["'\x60]$/.test(m[1]) || given.startsWith("\x60"))
        if (isReference(given, quoted, file)) continue
      }
      return at(name, m.index)
    }
  }
  return undefined
}

/**
 * \`findSecret\` on another thread, the only way to stop a regular expression
 * that runs too long. Rejects when there is no answer within \`ms\`.
 */
export async function findSecretWithin(
  text: string,
  file: string,
  ms = SCAN_TIMEOUT_MS,
): Promise<Finding | undefined> {
  // registered values are known to this thread only
  const registered = knownSecretAt(text)
  if (registered >= 0)
    return {
      pattern: "registered-secret",
      line: text.slice(0, registered).split("\n").length,
    }
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { secretScan: { text, file } },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise((done, fail) => {
      timer = setTimeout(() => fail(new Error("timeout")), ms)
      worker.once("message", (found) => done(found ?? undefined))
      worker.once("error", fail)
      worker.once("exit", () => fail(new Error("exit")))
    })
  } finally {
    clearTimeout(timer)
    void worker.terminate()
  }
}

const job = (
  workerData as { secretScan?: { text: string; file: string } } | null
)?.secretScan
if (job) parentPort?.postMessage(findSecret(job.text, job.file) ?? null)
