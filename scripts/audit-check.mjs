// Fails on a high or critical advisory in what we ship (production dependencies).
// An exception lives in audit-exceptions.json, is reviewed like code and expires.
// Two sources: `pnpm audit` (the reviewed advisory database) and the advisories each
// shipped package publishes on its own repository, which can take weeks to reach a database.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import semver from "semver"

const DIRS = [".", "relay"]
const root = new URL("..", import.meta.url)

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

function pnpm(dir, args) {
  const all = ["--dir", dir, ...args, "--prod", "--json"]
  try {
    return JSON.parse(execFileSync("pnpm", all, { encoding: "utf8" }))
  } catch (err) {
    // pnpm audit exits 1 when it has something to report.
    return JSON.parse(err.stdout)
  }
}

// A repository advisory's range is free text: "< 5.2.9, >= 6.0.0 < 6.2.8" or ">= 1.0, < 2.0".
// Each lower bound, and whatever follows an upper one, starts a new interval.
export function range(text) {
  const comparator = /(>=|<=|>|<|=)?\s*v?(\d+(?:\.\d+)*(?:-[\w.]+)?)/g
  if (!text || text.replace(comparator, "").replace(/[\s,|&]/g, "") !== "")
    return undefined
  const intervals = []
  let closed = true
  for (const [, op = "", version] of text.matchAll(comparator)) {
    if (closed || !op.startsWith("<")) intervals.push([])
    intervals.at(-1).push(op + version)
    closed = !op.startsWith(">")
  }
  return semver.validRange(intervals.map((i) => i.join(" ")).join(" || "))
}

// The advisories that cover this version. A range we cannot read counts as covering it.
export function matching(name, version, advisories) {
  return advisories.flatMap((a) => {
    const hit = (a.vulnerabilities ?? []).find((v) => {
      if (v.package?.name !== name) return false
      const r = range(v.vulnerable_version_range)
      return !r || semver.satisfies(version, r)
    })
    if (!hit) return []
    return [
      {
        severity: a.severity ?? "high",
        module_name: `${name}@${version}`,
        github_advisory_id: a.ghsa_id,
        title: a.summary,
        patched_versions: hit.patched_versions,
      },
    ]
  })
}

function shipped(dir) {
  const found = new Map()
  const walk = (node) => {
    for (const deps of [node.dependencies, node.optionalDependencies])
      for (const [name, d] of Object.entries(deps ?? {})) {
        found.set(`${d.from ?? name}@${d.version}`, [d.from ?? name, d.version])
        walk(d)
      }
  }
  pnpm(dir, ["list", "--depth", "Infinity", "--lockfile-only"]).forEach(walk)
  return [...found.values()]
}

async function get(url, headers) {
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error(`${res.status} from ${url}`)
  return res.json()
}

async function published(name, version) {
  const meta = await get(`https://registry.npmjs.org/${name}/${version}`)
  const repo = /github\.com[/:]([^/]+\/[^/#]+?)(?:\.git)?(?:#.*)?$/.exec(
    meta.repository?.url ?? "",
  )?.[1]
  if (!repo) {
    console.warn(`${name}: no GitHub repository, only pnpm audit covers it`)
    return []
  }
  const token = process.env.GITHUB_TOKEN
  return get(
    `https://api.github.com/repos/${repo}/security-advisories?per_page=100`,
    token ? { authorization: `Bearer ${token}` } : {},
  )
}

export async function check(dirs, exceptions, today) {
  const found = []
  for (const dir of dirs) {
    const path = fileURLToPath(new URL(dir, root))
    const report = pnpm(path, ["audit"])
    const known = new Set(
      Object.values(report.advisories ?? {}).map((a) => a.github_advisory_id),
    )
    const extra = []
    for (const [name, version] of shipped(path))
      for (const a of matching(name, version, await published(name, version)))
        if (!known.has(a.github_advisory_id)) extra.push(a)
    const all = report.advisories && {
      ...report,
      advisories: [...Object.values(report.advisories), ...extra],
    }
    found.push(...problems(all, exceptions, today).map((p) => `${dir}: ${p}`))
  }
  return found
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const exceptions = JSON.parse(
    readFileSync(new URL("audit-exceptions.json", root), "utf8"),
  )
  const today = new Date().toISOString().slice(0, 10)
  const args = process.argv.slice(2)
  const found = await check(args.length ? args : DIRS, exceptions, today)
  for (const line of found) console.error(line)
  if (found.length) process.exit(1)
  console.log("no unexcused high or critical advisory")
}
