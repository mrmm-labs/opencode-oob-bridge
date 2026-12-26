/**
 * Compares the files of an install with the archive of its release on GitHub.
 * A command the user runs: `node dist/verify-install.js [install directory]`.
 * It only reads, and exits 0 (same), 1 (differs) or 2 (cannot tell).
 *
 * It imports nothing of the plugin, so that it also runs in a damaged install.
 */
import { createHash } from "node:crypto"
import { constants, lstat, readdir, readFile, realpath } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { gunzip } from "node:zlib"

const NAME = "opencode-oob-bridge"
const RELEASES =
  "https://github.com/mrmm-labs/opencode-oob-bridge/releases/download/"
/** Where GitHub sends a download of a release asset. */
const ASSET_HOSTS = [
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]
const MB = 1024 * 1024
const MAX_ARCHIVE = 20 * MB
const MAX_UNPACKED = 100 * MB
const MAX_SUM = 1024
const TIMEOUT_MS = 60_000

/** What installing the dependencies adds next to the files of the release. */
const ADDED = [
  "node_modules",
  "package-lock.json",
  "pnpm-lock.yaml",
  "bun.lock",
]

export type Get = (url: string, init: RequestInit) => Promise<Response>
export type Verdict = { code: 0 | 1 | 2; text: string }

class CannotTell extends Error {}

const codeOf = (err: unknown) => (err as { code?: unknown } | undefined)?.code

/** Names come from an archive or a disk: no control character reaches the terminal. */
const shown = (text: string) => text.replace(/\p{C}/gu, "?")

/** Refuses a symlink, so that nothing outside the install is read. */
const read = (path: string) =>
  readFile(path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW })

async function versionIn(dir: string): Promise<string> {
  let pkg: { name?: unknown; version?: unknown } | null
  try {
    pkg = JSON.parse((await read(join(dir, "package.json"))).toString("utf8"))
  } catch {
    throw new CannotTell("the folder has no readable package.json")
  }
  if (pkg?.name !== NAME)
    throw new CannotTell(`the name in package.json is not ${NAME}`)
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+$/.test(pkg.version))
    throw new CannotTell("package.json has no version of a release")
  return pkg.version
}

async function isCheckout(dir: string): Promise<boolean> {
  try {
    await lstat(join(dir, ".git"))
    return true
  } catch (err) {
    if (codeOf(err) === "ENOENT") return false
    throw err
  }
}

/** One asset of the release, over the one redirect GitHub answers with. */
async function download(
  get: Get,
  version: string,
  file: string,
  max: number,
): Promise<Buffer> {
  const init: RequestInit = {
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }
  try {
    let res = await get(`${RELEASES}v${version}/${file}`, init)
    if (res.status === 302) {
      const to = URL.parse(res.headers.get("location") ?? "")
      if (to?.protocol !== "https:" || !ASSET_HOSTS.includes(to.host))
        throw new CannotTell("GitHub sent a redirect to an unknown host")
      res = await get(to.href, init)
    }
    if (res.status === 404)
      throw new CannotTell(`there is no release v${version} with ${file}`)
    if (res.status !== 200 || !res.body)
      throw new CannotTell(`GitHub answered HTTP ${res.status} for ${file}`)
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > max)
        throw new CannotTell(`${file} is larger than ${max} bytes`)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  } catch (err) {
    if (err instanceof CannotTell) throw err
    const { name, cause } = err as Error
    throw new CannotTell(
      `the download from GitHub failed (${codeOf(cause) ?? name})`,
    )
  }
}

/** The files of an archive of `npm pack`. Anything but a plain file inside package/ refuses the whole archive. */
async function unpack(archive: Buffer): Promise<Map<string, Buffer>> {
  let tar: Buffer
  try {
    tar = await promisify(gunzip)(archive, { maxOutputLength: MAX_UNPACKED })
  } catch {
    throw new CannotTell("the archive of the release does not unpack")
  }
  const files = new Map<string, Buffer>()
  for (let at = 0; tar[at]; ) {
    const text = (from: number, length: number) =>
      tar.toString("utf8", at + from, at + from + length).split("\0")[0]
    const prefix = text(345, 155)
    const full = (prefix && prefix + "/") + text(0, 100)
    const size = text(124, 12).trim()
    const start = at + 512
    const end = start + parseInt(size, 8)
    const path = full.replace(/^package\//, "")
    if (
      path === full ||
      path.includes("\\") ||
      path.split("/").some((p) => p === "" || p === "." || p === "..") ||
      files.has(path) ||
      !/^0?$/.test(text(156, 1)) ||
      !/^[0-7]+$/.test(size) ||
      end > tar.length
    )
      throw new CannotTell(
        `the archive of the release has an entry that is not safe to read: ${full}`,
      )
    files.set(path, tar.subarray(start, end))
    at = start + Math.ceil((end - start) / 512) * 512
  }
  if (!files.size) throw new CannotTell("the archive of the release is empty")
  return files
}

/** Every path below `dir` that is not a directory, with whether it is a plain file. No symlink is followed. */
async function filesOf(
  dir: string,
  skip: string[],
  below = "",
): Promise<Map<string, boolean>> {
  const found = new Map<string, boolean>()
  for (const e of await readdir(join(dir, below), { withFileTypes: true })) {
    const path = below + e.name
    if (skip.includes(path)) continue
    if (!e.isDirectory()) found.set(path, e.isFile())
    else
      for (const [p, plain] of await filesOf(dir, skip, path + "/"))
        found.set(p, plain)
  }
  return found
}

async function compare(given: string, get: Get): Promise<Verdict> {
  const dir = await realpath(given)
  if (await isCheckout(dir))
    throw new CannotTell("this is a git checkout, ask git status instead")
  const version = await versionIn(dir)
  const file = `${NAME}-${version}.tgz`

  const sum = await download(get, version, file + ".sha256", MAX_SUM)
  const archive = await download(get, version, file, MAX_ARCHIVE)
  const hash = createHash("sha256").update(archive).digest("hex")
  if (sum.toString("utf8").trimEnd() !== `${hash}  ${file}`)
    throw new CannotTell("the archive of the release does not match its sha256")

  const wanted = await unpack(archive)
  const top = await readdir(dir)
  const skipped = ADDED.filter((n) => top.includes(n) && !wanted.has(n))
  const found = await filesOf(dir, skipped)
  const changed: string[] = []
  const missing: string[] = []
  for (const [path, data] of wanted) {
    const plain = found.get(path)
    if (plain === undefined) missing.push(path)
    else if (!plain || !data.equals(await read(join(dir, path))))
      changed.push(path)
  }
  const extra = [...found.keys()].filter((p) => !wanted.has(p))

  const lines = Object.entries({ changed, missing, extra }).flatMap(
    ([what, paths]) => paths.sort().map((p) => `${what}: ${p}`),
  )
  const code = lines.length ? 1 : 0
  lines.unshift(
    code
      ? `differs from release v${version}`
      : `same as release v${version}: ${wanted.size} files`,
  )
  if (skipped.length) lines.push("not compared: " + skipped.join(", "))
  return { code, text: lines.map(shown).join("\n") }
}

export async function verify(dir: string, get: Get = fetch): Promise<Verdict> {
  try {
    return await compare(dir, get)
  } catch (err) {
    return { code: 2, text: shown("cannot tell: " + (err as Error).message) }
  }
}

// Only Node knows whether it started this file: process.argv[1] can be another spelling of its path.
// A Node too old to say (before 24.2) runs it: silence would exit 0, which means "same".
if (import.meta.main !== false) {
  const self = fileURLToPath(import.meta.url)
  const { code, text } = await verify(
    process.argv[2] ?? join(await realpath(self).catch(() => self), "..", ".."),
  )
  process.stdout.write(text + "\n")
  process.exitCode = code
}
