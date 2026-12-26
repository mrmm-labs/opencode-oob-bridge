// Reads twelve-factor.yaml, runs every check it names, and says what is wrong: `pnpm run test:factors`.
// In CI, NEEDS holds the results of the jobs the table names.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

export const ROOT = join(import.meta.dirname, "../..")
export const TABLE = "twelve-factor.yaml"
const SCAN = "src/ci/twelve-factor.test.ts scan > "

type Factor = { name: string; checks?: string[] }
type Exception = {
  factor: number
  covers?: string[]
  reason?: string
  issue?: string
  until?: string
}
export type Table = { factors: Map<number, Factor>; exceptions: Exception[] }

const TOKEN =
  /\s+|#.*|("(?:[^"\\\n]|\\.)*")|([{}[\],]|:(?=\s|$)|-(?=\s))|((?:[^\s{}[\],"'#:]|:(?=\S))(?:[^\n{}[\],:#]|:(?=\S)|(?<=\S)#)*)/y

/** Reads the one YAML shape the table has, and refuses the rest: no YAML library is installed. */
export function readTable(text: string): Table {
  const tokens: Array<{ mark?: string; value?: string; line: number }> = []
  const fail = (line: number | undefined, why: string): never => {
    throw new Error(`${TABLE}:${line ?? "end"}: ${why}`)
  }
  for (let at = 0; at < text.length; at = TOKEN.lastIndex) {
    const line = text.slice(0, at).split("\n").length
    TOKEN.lastIndex = at
    const m = TOKEN.exec(text) ?? fail(line, "cannot be read")
    if (m[1]) tokens.push({ value: JSON.parse(m[1]), line })
    else if (m[2]) tokens.push({ mark: m[2], line })
    else if (m[3]) tokens.push({ value: m[3].trimEnd(), line })
  }
  let i = 0
  const peek = (mark: string) => tokens[i]?.mark === mark
  const eat = (mark: string) => {
    if (!peek(mark)) fail(tokens[i]?.line, `expected ${mark}`)
    i++
  }
  const scalar = (): string =>
    tokens[i]?.value === undefined
      ? fail(tokens[i]?.line, "expected a value")
      : tokens[i++].value!
  const list = (): string[] => {
    const out: string[] = []
    for (eat("["); !peek("]"); ) {
      out.push(scalar())
      if (!peek("]")) eat(",")
    }
    eat("]")
    return out
  }
  const map = (known: string[]): Record<string, string | string[]> => {
    const out: Record<string, string | string[]> = {}
    for (eat("{"); !peek("}"); ) {
      const line = tokens[i]?.line
      const key = scalar()
      if (!known.includes(key) || key in out)
        fail(line, `${key} is unknown or there twice`)
      eat(":")
      out[key] = key === "checks" || key === "covers" ? list() : scalar()
      if (!peek("}")) eat(",")
    }
    eat("}")
    return out
  }
  const integer = (s: unknown): number =>
    /^\d+$/.test(String(s))
      ? Number(s)
      : fail(tokens[i - 1]?.line, `${s} is not a factor`)

  const table: Table = { factors: new Map(), exceptions: [] }
  const seen = new Set<string>()
  while (i < tokens.length) {
    const line = tokens[i].line
    const section = scalar()
    if (!["factors", "exceptions"].includes(section) || seen.has(section))
      fail(line, `${section} is unknown or there twice`)
    seen.add(section)
    eat(":")
    if (section === "exceptions")
      while (peek("-")) {
        i++
        const e = map(["factor", "covers", "reason", "issue", "until"])
        table.exceptions.push({ ...e, factor: integer(e.factor) })
      }
    else
      while (/^\d+$/.test(tokens[i]?.value ?? "")) {
        const n = integer(scalar())
        if (table.factors.has(n))
          fail(tokens[i - 1].line, `${n} is there twice`)
        eat(":")
        table.factors.set(n, map(["name", "checks"]) as Factor)
      }
  }
  return table
}

const ISSUE = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*$/

const isDay = (s: string): boolean =>
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  !Number.isNaN(Date.parse(s)) &&
  new Date(s).toISOString().startsWith(s)

const known = (factor: number) => factor >= 1 && factor <= 12

/** What is wrong with the table on this day (YYYY-MM-DD), when these checks passed. */
export function problems(
  table: Table,
  passed: Set<string>,
  today: string,
): string[] {
  const out: string[] = []
  const excepted = new Set<number>()
  for (const e of table.exceptions) {
    const add = (what: string) => out.push(`factor ${e.factor}: ${what}`)
    const checks = table.factors.get(e.factor)?.checks ?? []
    if (!known(e.factor)) add("there is no such factor")
    if (!e.reason?.trim()) add("an exception has no reason")
    if (!e.covers?.length) {
      excepted.add(e.factor)
      if (checks.length)
        add(
          "an exception covers the whole factor, but it has a check: remove one of them",
        )
    } else if (!checks.some((c) => c.startsWith(SCAN)))
      add(
        `an exception covers ${e.covers.join(", ")}, but no scan of this factor reads it`,
      )
    // Neither an issue nor a date: the factor does not fit here. A gap has both.
    if (e.issue === undefined && e.until === undefined) continue
    if (!ISSUE.test(e.issue ?? ""))
      add(`a gap needs an issue link, not "${e.issue ?? ""}"`)
    if (!isDay(e.until ?? ""))
      add(`a gap needs an end date as YYYY-MM-DD, not "${e.until ?? ""}"`)
    else if (e.until! < today)
      add(`the exception ended on ${e.until}: fix ${e.issue}`)
  }
  for (const n of table.factors.keys())
    if (!known(n)) out.push(`factor ${n}: there is no such factor`)
  for (let n = 1; n <= 12; n++) {
    const f = table.factors.get(n)
    if (!f) out.push(`factor ${n}: is missing`)
    else if (!f.checks?.length && !excepted.has(n))
      out.push(`factor ${n}: has neither a check nor an exception`)
    for (const c of f?.checks ?? [])
      if (!passed.has(c))
        out.push(`factor ${n}: the check "${c}" did not run and pass`)
  }
  return out
}

/** Pairs violations and exceptions one to one, and says what is left on either side. */
export function differences(found: string[], covered: string[]): string[] {
  const left = [...covered]
  const out: string[] = []
  for (const f of found) {
    const i = left.indexOf(f)
    if (i < 0) out.push(`no exception covers ${f}`)
    else left.splice(i, 1)
  }
  return [...out, ...left.map((x) => `remove the exception, it is fixed: ${x}`)]
}

/** The checks that ran and passed: "<file> <group> > <test>" from the reporter, "job <id>" from the jobs. */
export function passedChecks(
  results: string[],
  needs: Record<string, { result: string }>,
): Set<string> {
  const good = new Set<string>()
  const bad = new Set<string>()
  for (const line of results.join("\n").split("\n").filter(Boolean)) {
    const { file, name, ok } = JSON.parse(line)
    ;(ok ? good : bad).add(`${relative(ROOT, file)} ${name}`)
  }
  for (const [job, { result }] of Object.entries(needs))
    if (result === "success") good.add(`job ${job}`)
  return good.difference(bad)
}

export function main(): void {
  const table = readTable(readFileSync(join(ROOT, TABLE), "utf8"))
  const checks = [...table.factors.values()].flatMap((f) => f.checks ?? [])
  const files = checks
    .filter((c) => !c.startsWith("job "))
    .map((c) => c.split(" ")[0])
  const dir = mkdtempSync(join(tmpdir(), "oobb-factors-"))
  const out = join(dir, "results.jsonl")
  const { error } = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-force-exit",
      "--test-timeout=60000",
      "--test-reporter=dot",
      "--test-reporter-destination=stdout",
      `--test-reporter=${join(import.meta.dirname, "results.test-util.ts")}`,
      `--test-reporter-destination=${out}`,
      ...new Set(files),
    ],
    { cwd: ROOT, stdio: "inherit" },
  )
  if (error) throw error
  const passed = passedChecks(
    [readFileSync(out, "utf8")],
    JSON.parse(process.env.NEEDS || "{}"),
  )
  rmSync(dir, { recursive: true })
  const wrong = problems(table, passed, new Date().toISOString().slice(0, 10))
  for (const p of wrong) console.error(p)
  console.log(`${passed.size} checks passed, ${wrong.length} problems`)
  process.exitCode = wrong.length ? 1 : 0
}
