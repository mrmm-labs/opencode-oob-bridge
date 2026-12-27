import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

const ROOT = new URL("../../", import.meta.url).pathname
const SELF = "src/ci/excuses.test.ts"

// A comment that excuses a shortcut, or switches a linter off without naming the rule. The limit belongs in an issue.
const EXCUSE =
  /(?:^|[\s{;])(?:\/\/+|\/?\*+|#+|<!--)\s*(?:(?:shortcut|sleep-ok)\s*:|(?:nolint|noqa|(?:eslint|oxlint)-disable(?:-next-line|-line)?)\s*(?:--|\*\/|$))/i

const excuses = (text: string) =>
  text.split("\n").flatMap((line, i) => (EXCUSE.test(line) ? [i + 1] : []))

describe("excuse comments", () => {
  it("finds each kind, and leaves a named rule alone", () => {
    const bad = [
      "// shortcut: no retry",
      "x() // sleep-ok: slow",
      "# noqa",
      "/* eslint-disable */",
      "// oxlint-disable-next-line",
    ]
    for (const line of bad) assert.deepEqual(excuses("ok\n" + line), [2], line)
    const more = [
      "// eslint-disable-next-line -- too long",
      "{/* eslint-disable */}",
      "<!-- eslint-disable -->",
      "x();// noqa",
    ]
    for (const line of more) assert.deepEqual(excuses(line), [1], line)
    const good = [
      "// eslint-disable-next-line no-control-regex",
      "const shortcut: string = key",
      "// a shortcut key",
    ]
    for (const line of good) assert.deepEqual(excuses(line), [], line)
  })

  it("the repository has none", () => {
    const files = execFileSync("git", ["-C", ROOT, "ls-files", "-z"], {
      encoding: "utf8",
    })
      .split("\0")
      .filter(
        (f) => f !== SELF && /\.(?:[cm]?[jt]sx?|sh|ya?ml|css|html)$/.test(f),
      )
    assert.ok(files.length > 0)
    const found = files.flatMap((f) =>
      excuses(readFileSync(ROOT + f, "utf8")).map((n) => `${f}:${n}`),
    )
    assert.deepEqual(found, [], "put the limit in an issue instead")
  })
})
