import assert from "node:assert/strict"
import test from "node:test"
import { check, matching, problems, range } from "./audit-check.mjs"

const report = (severity) => ({
  metadata: {},
  advisories: {
    1: { severity, module_name: "x", github_advisory_id: "GHSA-a" },
  },
})
const excuse = { ghsa: "GHSA-a", reason: "r", expires: "2030-01-02" }

test("high and critical fail, moderate passes", () => {
  assert.equal(problems(report("high"), [], "2030-01-01").length, 1)
  assert.equal(problems(report("critical"), [], "2030-01-01").length, 1)
  assert.equal(problems(report("moderate"), [], "2030-01-01").length, 0)
})

test("an exception holds until its date, then fails", () => {
  assert.equal(problems(report("high"), [excuse], "2030-01-02").length, 0)
  assert.equal(problems(report("high"), [excuse], "2030-01-03").length, 2)
})

test("an exception without a reason or a date does not count", () => {
  const bare = { ghsa: "GHSA-a" }
  assert.equal(problems(report("high"), [bare], "2030-01-01").length, 2)
})

test("no report is a failure", () => {
  assert.equal(problems({ error: {} }, [], "2030-01-01").length, 1)
})

test("a free-text range reads as intervals", () => {
  assert.equal(range("< 5.2.9, >= 6.0.0 < 6.2.8"), "<5.2.9||>=6.0.0 <6.2.8")
  assert.equal(range(">= 8.0.0, < 8.23.4"), ">=8.0.0 <8.23.4")
  assert.equal(range("all of them"), undefined)
})

test("a range we cannot read counts as covering the version", () => {
  const vulnerabilities = [
    { package: { name: "x" }, vulnerable_version_range: "all of them" },
  ]
  assert.equal(matching("x", "1.0.0", [{ vulnerabilities }]).length, 1)
  assert.equal(matching("y", "1.0.0", [{ vulnerabilities }]).length, 0)
})

// Live on purpose. ws 8.23.0 has advisories on its repository that no database listed.
test("the check goes red on a lockfile with ws 8.23.0", async () => {
  const found = await check(
    ["scripts/__fixtures__/ws-8.23.0"],
    [],
    "2030-01-01",
  )
  for (const id of [
    "GHSA-8862-65x6-997w",
    "GHSA-25qv-j4h4-x525",
    "GHSA-w7p6-25gg-jppr",
    "GHSA-rx28-c24h-x234",
  ])
    assert.ok(
      found.some((line) => line.includes(id)),
      id,
    )
})
