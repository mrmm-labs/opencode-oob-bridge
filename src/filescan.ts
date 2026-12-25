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

// Only here may an unquoted value be an env lookup, a call or a name.
const SOURCE =
  /\.(?:go|[cm]?[jt]sx?|py|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|scala|lua|svelte|vue|proto)$/i

// Complete references: `${{…}}`, a shell variable, a command, %NAME%, a verb, <name>.
const FORM =
  /\$?\{\{[^{}\n]*\}\}|\$\{[A-Za-z_][\w.]*\}|\$\([^()\n]*\)|\$(?:[A-Z_][A-Z0-9_]*|[A-Za-z_]+|\d)(?!\w)|%[A-Za-z_]\w*%|%[sdvq](?!\w)|<[A-Za-z][\w .:-]{0,60}>/y
// a shell variable with a default, which has to be a reference too
const DEFAULT = /\$\{[A-Za-z_]\w*:?[-=]((?:\$\{\w+\}|[^${}\n])*)\}/y
// the name in `${NAME:-…}` assigns nothing
const NAMED = /["'\x60]?\$\{\w+(?::?[-=?])?/y
// what may follow a reference: closing punctuation, or the next query parameter
const AFTER = /^(?:[.,;:)}\]`>]*$|&[\w.-]+=)/
const PLACEHOLDER =
  /^(?:x{3,}|\*{3,}|\.{3,}|…|change[-_]?me|redacted|\[redacted\]?|placeholder|example|dummy|none|null|undefined|bearer|basic|token|your[-_][\w-]+|\w+[-_]here)$/i
const BUILTIN = String.raw`(?:u?int(?:8|16|32|64)?|byte|rune|str|string|bytes|bool(?:ean)?|number|float(?:32|64)?|error|any|interface\{\}|struct\{\})`
// a type, as `[]byte`, `[32]*pkg.Key` or `Optional[str]`
const TYPE = new RegExp(
  String.raw`^[&*]*(?:(?:\[\d*\]|map\[\w+\])+\*?(?:${BUILTIN}|(?:[a-z]+\.)?[A-Z][A-Za-z]*)|(?:${BUILTIN}|Optional\[(?:str|bytes)\]|SecretStr)(?:\[\])?)(?:\{\})?[)\]}.:|=>]*$`,
)
const ENV = /^(?:process\.env|os\.environ|os\.Getenv|import\.meta\.env)\b/
const CALL = /^[&*!]*[A-Za-z_][\w.?!:>-]*[([]/
// a slice conversion of a variable; of a quoted text the value ends at the "("
const CONVERSION = /^[&*!]*(?:\[\])+[A-Za-z_][\w.]*\([^)]/
// no digits: a generated secret nearly always has some
const NAME = /^[&*!]*[A-Za-z_]+(?:(?:\?\.|\.|::|->)[A-Za-z_]+)*[!?)\]}.:]*$/
// in a template of the language, as a Python f-string
const FIELD = /^\{[a-z_]+(?:\.[a-z_]+)*\}[.,;:)}\]]*$/
// `= "text"`: after a type, the literal is what follows
const ASSIGNED =
  /(?<![=!<>])=\s*(?:\(\s*)?(?:[rbufRBUF]{1,2})?\\?(?:"""|'''|(["'`])(?!\\?\1))/g
// a type too short for the value of `generic-assignment`, so that never matches
const SHORT_TYPED = new RegExp(
  String.raw`(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?[ \t]*:[ \t]*(?:str|any)\s*` +
    ASSIGNED.source,
  "i",
)

/** Where the complete references starting at `at` end. */
function formsEnd(text: string, at: number): number {
  let end = at
  for (;;) {
    FORM.lastIndex = end
    if (FORM.test(text)) {
      end = FORM.lastIndex
      continue
    }
    DEFAULT.lastIndex = end
    const found = DEFAULT.exec(text)
    if (!found) return end
    // the check of the default moves both expressions
    const [{ length }, given] = found
    const next = end + length
    if (given && !PLACEHOLDER.test(given))
      if (formsEnd(given, 0) !== given.length) return end
    end = next
  }
}

function isReference(
  value: string,
  start: number,
  text: string,
  quoted: boolean,
  file: string,
): boolean {
  const tick = value.startsWith("\x60") ? 1 : 0
  const bare = value.slice(tick)
  const end = formsEnd(text, start + tick)
  if (end > start + tick && AFTER.test(bare.slice(end - start - tick)))
    return true
  if (PLACEHOLDER.test(bare.replace(/(?<![.,;:)}\]\x60])[.,;:)}\]\x60]+$/, "")))
    return true
  if (TYPE.test(bare)) return true
  if (!SOURCE.test(file)) return false
  if (FIELD.test(bare)) return true
  if (quoted || tick) return false
  return [ENV, CALL, CONVERSION, NAME].some((re) => re.test(bare))
}

/** Whether a quoted text is assigned between `from` and the end of its line. */
function assignments(text: string): (from: number) => boolean {
  let next = -1
  let end = -1
  return (from) => {
    if (next < from) {
      ASSIGNED.lastIndex = from
      next = ASSIGNED.exec(text)?.index ?? Infinity
    }
    if (end < from) {
      end = text.indexOf("\n", from)
      if (end < 0) end = text.length
    }
    return next < end
  }
}

/** The first secret in the text of the file named `file`: the pattern and its line, never the value. */
export function findSecret(text: string, file: string): Finding | undefined {
  const at = (pattern: string, index: number) => ({
    pattern,
    line: text.slice(0, index).split("\n").length,
  })
  const registered = knownSecretAt(text)
  if (registered >= 0) return at("registered-secret", registered)
  for (const { name, re, to, value } of PATTERNS) {
    const assigned = assignments(text)
    re.lastIndex = 0
    for (let m = re.exec(text); m; m = re.exec(text)) {
      // some shapes are only a secret when their own replacement says so
      if (typeof to === "function" && to(...(m as string[])) === m[0]) continue
      if (!value) return at(name, m.index)
      const given = value === "second" ? m[2] : m[0].slice(m[1].length)
      const start = m.index + m[0].length - given.length
      // the value, or the whole "Bearer …" text, stands in quotes
      const head = m[0].slice(0, m[0].length - given.length)
      const quoted =
        /[:=].*["'\x60]/.test(head) ||
        (/["'\x60]/.test(text[m.index - 1] ?? "") &&
          !/^[\w-]+\\?["']/.test(m[0]))
      if (assigned(start) || !isReference(given, start, text, quoted, file))
        return at(name, m.index)
      // an exempt value may hold the next name, as in a query string
      NAMED.lastIndex = start
      re.lastIndex = NAMED.test(text) ? NAMED.lastIndex : start
    }
  }
  const typed = SHORT_TYPED.exec(text)
  return typed ? at("generic-assignment", typed.index) : undefined
}

/**
 * `findSecret` on another thread, the only way to stop a regular expression
 * that runs too long. Rejects when there is no answer within `ms`.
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
