// The twelve-factor table (twelve-factor.yaml): the scans it names, and proof that the check refuses what it should.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { promisify } from "node:util"

import {
  addresses,
  logs,
  parse,
  programs,
  services,
  shipped,
  type Source,
} from "./twelve-factor-scan.test-util.ts"
import {
  differences,
  passedChecks,
  problems,
  readTable,
  ROOT,
  TABLE,
} from "./twelve-factor.test-util.ts"

const sources = await shipped()
const table = readTable(await readFile(join(ROOT, TABLE), "utf8"))

const expected = (factor: number, found: string[]) =>
  assert.deepEqual(
    differences(
      found,
      table.exceptions
        .filter((e) => e.factor === factor)
        .flatMap((e) => e.covers ?? []),
    ),
    [],
  )

describe("scan", () => {
  it("factor 2: every program is declared in the README, and its failure is reported", async () => {
    expected(
      2,
      programs(sources, await readFile(join(ROOT, "README.md"), "utf8")),
    )
  })
  it("factor 3: no user path, host or token in code", () => {
    expected(3, addresses(sources))
  })
  it("factor 4: every service address can be replaced", () => {
    expected(4, services(sources))
  })
  it("factor 11: every log line goes through the logger, to stdout, with the shared fields", () => {
    expected(11, logs(sources))
  })
})

const logger = (body: string) => `export function log(event) { ${body} }`

describe("the scans", () => {
  it("read the plugin, the relay and the Mini App, and no test", () => {
    const paths = sources.map((s) => s.path)
    for (const p of [
      "tui.tsx",
      "src/bridge.ts",
      "src/connectors/telegram.ts",
      "relay/src/main.ts",
      "miniapp/app.js",
      "miniapp/index.html",
    ])
      assert.ok(paths.includes(p), p)
    assert.ok(!paths.some((p) => /\.test|node_modules|(^|\/)dist\//.test(p)))
  })

  const cp = 'import { execFile, spawn } from "node:child_process"\n'
  const declared = (s: Source[]) => programs(s, "needs `git`")
  const token = "12345678:" + "a".repeat(35)
  const line = "JSON.stringify({ ts: 1, level: 1, svc: 1, event })"
  const cases: Array<
    [string, (s: Source[]) => string[], string, string[], string]
  > = [
    [
      "an undeclared program",
      declared,
      cp + 'execFile("jq", [], (err) => reject(err))',
      ["runs jq"],
      cp + 'execFile("git", [], (err) => reject(err))',
    ],
    [
      "a program a variable names",
      declared,
      cp + 'execFile(cmd, [], (err) => log("x", { message: err.message }))',
      ["runs cmd"],
      cp + 'execFile("git", [], (err) => log("x", { message: err.message }))',
    ],
    [
      "an error read as an answer",
      declared,
      cp + 'execFile("git", [], (err, out) => resolve(err ? "" : out))',
      ["drops the error of git"],
      cp +
        'execFile("git", [], (err, out) => err ? reject(err) : resolve(out))',
    ],
    [
      "an error only tested",
      declared,
      cp + 'execFile("git", [], (err) => { if (err) return resolve([]) })',
      ["drops the error of git"],
      cp + 'execFile("git", [], (err) => { if (err) throw err })',
    ],
    [
      "a child without an error listener",
      declared,
      cp + 'const c = spawn("git")',
      ["drops the error of git"],
      cp + 'const c = spawn("git"); c.on("error", fail)',
    ],
    [
      "a promisified start whose rejection is swallowed",
      declared,
      cp +
        'const run = promisify(execFile)\nasync () => { try { await run("git") } catch {} }',
      ["drops the error of git"],
      cp + 'const run = promisify(execFile)\nasync () => { await run("git") }',
    ],
    [
      "a rejection caught without being read",
      declared,
      cp +
        'const run = promisify(execFile)\nrun("git").then(use).catch(() => "")',
      ["drops the error of git"],
      cp +
        'const run = promisify(execFile)\nrun("git").catch((e) => log("x", { e }))',
    ],
    [
      "a namespace import",
      declared,
      'import * as cp from "child_process"\ncp.execFileSync("jq")',
      ["runs jq"],
      'import * as cp from "child_process"\ncp.execFileSync("git")',
    ],
    [
      "a starter that is handed on",
      declared,
      cp + "start(execFile)",
      ["hands on execFile"],
      cp,
    ],
    [
      "a module loaded at run time",
      declared,
      'await import("node:child_process")',
      ["loads node:child_process at run time"],
      'await import("node:path")',
    ],
    [
      "a user path",
      addresses,
      'const p = "/home/dev/x"',
      ["/home/dev/x"],
      'const p = "home"',
    ],
    [
      "an IP address",
      addresses,
      "const p = `at ${x} 192.0.2.1`",
      ["192.0.2.1"],
      'const p = "127.0.0.1"',
    ],
    [
      "a local host name",
      addresses,
      'const p = "box.internal"',
      ["box.internal"],
      'const p = "internal"',
    ],
    [
      "a default host",
      addresses,
      'const u = cfg.url ?? "https://example.com/a"',
      ["https://example.com/a"],
      "const u = cfg.url",
    ],
    [
      "a token",
      addresses,
      `const t = "${token}"`,
      ["a token"],
      'const t = "12345678:short"',
    ],
    [
      "a service without a setting",
      services,
      "fetch(`https://example.com/${id}`)",
      ["https://example.com/"],
      "fetch(`${cfg.url}/${id}`)",
    ],
    [
      "a service address in a constant",
      services,
      'const u = "https://example.com"',
      ["https://example.com"],
      'const u = cfg.url || "https://example.com"',
    ],
    [
      "a base that is a real host",
      services,
      'new URL(path, "https://example.com")',
      ["https://example.com"],
      'new URL(req.url, "http://placeholder")',
    ],
    [
      "console",
      logs,
      'console.error("x")',
      ["logs with console.error"],
      'log("x")',
    ],
    [
      "stderr outside the logger",
      logs,
      'process.stderr.write("x")',
      ["logs with process.stderr.write"],
      "process.stdout.columns",
    ],
    [
      "a log file",
      logs,
      logger(`appendFile(path, ${line})`),
      ["logs to a file with appendFile"],
      logger(`process.stdout.write(${line})`),
    ],
    [
      "a log line without the shared fields",
      logs,
      logger("process.stdout.write(JSON.stringify({ level: 1, event }))"),
      ["log lines have no ts, svc"],
      logger(`process.stdout.write(${line})`),
    ],
  ]
  for (const [name, scan, bad, want, good] of cases)
    it(`find ${name}`, () => {
      const path = "src/new.ts"
      assert.deepEqual(
        scan([parse(path, bad)]),
        want.map((w) => `${path}: ${w}`),
      )
      assert.deepEqual(scan([parse(path, good)]), [])
    })

  it("find an address in a page", () => {
    const page = '<script src="https://example.com/x.js"></script>'
    assert.deepEqual(services([parse("miniapp/new.html", page)]), [
      "miniapp/new.html: https://example.com/x.js",
    ])
  })
})

const check = (c: string) => `  12: { name: n, checks: ["${c}"] }`

describe("the table", () => {
  const SCAN = "src/ci/twelve-factor.test.ts scan > a"
  const issue = "https://github.com/acme/app/issues/1"
  const gap = `reason: r, issue: ${issue}, until: 2026-01-31`
  const full = (last: string, exceptions = "") =>
    "factors:\n" +
    Array.from(
      { length: 11 },
      (_, i) => `  ${i + 1}: { name: n, checks: ["${SCAN}"] }\n`,
    ).join("") +
    `${last}\nexceptions:\n${exceptions}`
  const none = "  12: { name: n }"
  const passed = new Set([SCAN, "job image"])
  const cases: Array<[string, string, string | undefined, string?]> = [
    ["accepts a full one", full(check(SCAN)), undefined],
    ["accepts a job that succeeded", full(check("job image")), undefined],
    [
      "accepts a gap on its last day",
      full(none, `  - { factor: 12, ${gap} }`),
      undefined,
      "2026-01-31",
    ],
    [
      "accepts a factor that does not fit",
      full(none, "  - { factor: 12, reason: r }"),
      undefined,
    ],
    ["refuses a missing factor", full(""), "factor 12: is missing"],
    [
      "refuses a factor without a check",
      full(none),
      "factor 12: has neither a check nor an exception",
    ],
    [
      "refuses a check that did not run",
      full(check("src/x.test.ts gone")),
      'factor 12: the check "src/x.test.ts gone" did not run and pass',
    ],
    [
      "refuses an expired exception",
      full(none, `  - { factor: 12, ${gap} }`),
      `factor 12: the exception ended on 2026-01-31: fix ${issue}`,
      "2026-02-01",
    ],
    [
      "refuses a gap without an end date",
      full(none, `  - { factor: 12, reason: r, issue: ${issue} }`),
      'factor 12: a gap needs an end date as YYYY-MM-DD, not ""',
    ],
    [
      "refuses a date that does not exist",
      full(
        none,
        `  - { factor: 12, reason: r, issue: ${issue}, until: 2026-02-30 }`,
      ),
      'factor 12: a gap needs an end date as YYYY-MM-DD, not "2026-02-30"',
    ],
    [
      "refuses a gap without an issue",
      full(none, "  - { factor: 12, reason: r, until: 2026-01-31 }"),
      'factor 12: a gap needs an issue link, not ""',
    ],
    [
      "refuses issue number 0",
      full(
        none,
        `  - { factor: 12, reason: r, issue: ${issue.replace("/1", "/0")}, until: 2026-01-31 }`,
      ),
      'factor 12: a gap needs an issue link, not "https://github.com/acme/app/issues/0"',
    ],
    [
      "refuses an exception without a reason",
      full(none, "  - { factor: 12 }"),
      "factor 12: an exception has no reason",
    ],
    [
      "refuses an exception for a whole factor that has a check",
      full(check(SCAN), "  - { factor: 12, reason: r }"),
      "factor 12: an exception covers the whole factor, but it has a check: remove one of them",
    ],
    [
      "refuses a covered violation no scan reads",
      full(check("job image"), "  - { factor: 12, reason: r, covers: [x] }"),
      "factor 12: an exception covers x, but no scan of this factor reads it",
    ],
    [
      "refuses a factor that does not exist",
      full(`${check(SCAN)}\n  13: { name: n, checks: ["${SCAN}"] }`),
      "factor 13: there is no such factor",
    ],
  ]
  for (const [name, text, want, today = "2026-01-01"] of cases)
    it(name, () => {
      assert.deepEqual(
        problems(readTable(text), passed, today),
        want ? [want] : [],
      )
    })

  it("is read across lines, with comments and quotes, and refuses what it does not know", () => {
    const t = readTable(
      '# c\nfactors:\n  1:\n    {\n      name: "A, b", # c\n      checks: [job a, "b: c"],\n    }\nexceptions:\n',
    )
    assert.deepEqual(t.factors.get(1), {
      name: "A, b",
      checks: ["job a", "b: c"],
    })
    for (const bad of [
      "factors:\n  1: { nam: x }",
      "factors:\n  1: { name: x, name: y }",
      "factors:\n  1: { name: x }\n  1: { name: x }",
      "factors:\n  1: { name: x, checks: y }",
      "factors:\n  1: { name: x",
      "other:\n",
      "exceptions:\n  - { factor: one, reason: r }",
    ])
      assert.throws(() => readTable(bad), /twelve-factor\.yaml/, bad)
  })

  it("pairs each violation with one exception, both ways", () => {
    assert.deepEqual(differences(["a", "a", "b"], ["a", "c"]), [
      "no exception covers a",
      "no exception covers b",
      "remove the exception, it is fixed: c",
    ])
  })
})

describe("what counts as run", () => {
  it("is a test that passed in a real run: not skipped, todo, red, hollow or only written", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-factors-"))
    const file = join(dir, "x.test.mjs")
    const out = join(dir, "out.jsonl")
    await writeFile(
      file,
      `import { describe, it } from "node:test"
describe("group", () => {
  it("green", () => {})
  it("skipped", { skip: true }, () => {})
  it("todo", { todo: true }, () => {})
  it("red", () => { throw new Error("x") })
  it("twice", () => {})
  it("twice", { skip: "why" }, () => {})
  it("parent", async (t) => { await t.test("child", { skip: true }, () => {}) })
})
describe("empty", () => {})
// it("written", () => {})
`,
    )
    const { NODE_TEST_CONTEXT: _, ...env } = process.env
    await promisify(execFile)(
      process.execPath,
      [
        `--test-reporter=${join(import.meta.dirname, "results.test-util.ts")}`,
        `--test-reporter-destination=${out}`,
        "--test",
        "--test-force-exit",
        file,
      ],
      { env },
    ).catch(() => {})
    const passed = passedChecks([await readFile(out, "utf8")], {})
    assert.deepEqual(
      [...passed].map((c) => c.replace(/^\S+/, "x")),
      ["x group > green"],
    )
  })

  it("is a job of this run that succeeded: not skipped, failed or cancelled", () => {
    const needs = Object.fromEntries(
      ["success", "skipped", "failure", "cancelled"].map((result) => [
        result,
        { result },
      ]),
    )
    assert.deepEqual([...passedChecks([], needs)], ["job success"])
  })
})
