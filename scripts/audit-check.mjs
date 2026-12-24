// Fails on a high or critical advisory in what we ship (production dependencies).
// An exception lives in audit-exceptions.json, is reviewed like code and expires.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const DIRS = [".", "relay"]

export function problems(report, exceptions, today) {
  if (!report?.metadata || !report.advisories)
    return ["no audit report: the registry did not answer"]
  const out = []
  const excused = new Set()
  for (const e of exceptions) {
    if (!e.ghsa || !e.reason || !/^\d{4}-\d{2}-\d{2}$/.test(e.expires ?? ""))
      out.push(`exception needs ghsa, reason and expires: ${JSON.stringify(e)}`)
    else if (e.expires < today)
      out.push(`exception expired on ${e.expires}: ${e.ghsa}`)
    else excused.add(e.ghsa)
  }
  for (const a of Object.values(report.advisories)) {
    if (a.severity !== "high" && a.severity !== "critical") continue
    if (excused.has(a.github_advisory_id)) continue
    out.push(
      `${a.severity} ${a.module_name} ${a.github_advisory_id}: ${a.title} (patched ${a.patched_versions})`,
    )
  }
  return out
}

function audit(dir) {
  const args = ["--dir", dir, "audit", "--prod", "--json"]
  try {
    return JSON.parse(execFileSync("pnpm", args, { encoding: "utf8" }))
  } catch (err) {
    // pnpm audit exits 1 when it has something to report.
    return JSON.parse(err.stdout)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("..", import.meta.url)
  const exceptions = JSON.parse(
    readFileSync(new URL("audit-exceptions.json", root), "utf8"),
  )
  const today = new Date().toISOString().slice(0, 10)
  process.chdir(fileURLToPath(root))
  const found = DIRS.flatMap((dir) =>
    problems(audit(dir), exceptions, today).map((p) => `${dir}: ${p}`),
  )
  for (const line of found) console.error(line)
  if (found.length) process.exit(1)
  console.log("no unexcused high or critical advisory")
}
