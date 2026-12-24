import assert from "node:assert/strict"
import test from "node:test"
import { problems } from "./audit-check.mjs"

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
