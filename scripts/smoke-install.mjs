// Installs the bridge the way the README says, in an empty home folder, and asks OpenCode whether it
// loaded it. There is no config file, so the bridge opens no connection.
//
//   node scripts/smoke-install.mjs            the published release
//   node scripts/smoke-install.mjs <archive>  a packed archive
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const OPENCODE = "@opencode/cli@2.6.6"
const PORT = 47913
const PASSWORD = "smoke"

const work = mkdtempSync(join(tmpdir(), "smoke-install-"))
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")

function swap(text, from, to) {
  assert.match(text, from, `the README no longer contains ${from}`)
  return text.replace(from, () => to)
}

let download = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)]
  .map((m) => m[1])
  .find((b) => b.startsWith("VERSION="))
assert.ok(download, "the README has no install commands")

const archive = process.argv[2]
if (archive) {
  const name = basename(archive)
  const version = /^opencode-oob-bridge-(.+)\.tgz$/.exec(name)?.[1]
  assert.ok(version, `unexpected archive name ${name}`)
  const served = join(work, "release")
  mkdirSync(served)
  copyFileSync(resolve(archive), join(served, name))
  const sum = createHash("sha256").update(readFileSync(archive)).digest("hex")
  writeFileSync(join(served, `${name}.sha256`), `${sum}  ${name}\n`)
  download = swap(download, /^VERSION=.*$/m, `VERSION=${version}`)
  download = swap(download, /^URL=.*$/m, `URL="file://${served}"`)
}

function newHome(name) {
  const home = join(work, name)
  mkdirSync(join(home, ".config/opencode"), { recursive: true })
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
  }
  return {
    home,
    env,
    dir: join(
      home,
      ".local/share/opencode-plugins/node_modules/opencode-oob-bridge",
    ),
  }
}

function refusesDamagedArchive() {
  const { env, dir } = newHome("damaged")
  const damaged = swap(
    download,
    /shasum -a 256/,
    'printf x >> "$NAME" &&\n  shasum -a 256',
  )
  assert.notEqual(
    spawnSync("bash", ["-c", damaged], { env }).status,
    0,
    "a damaged archive was accepted",
  )
  assert.equal(existsSync(dir), false)
}

async function loads() {
  const { home, env, dir } = newHome("home")
  execFileSync("bash", ["-c", download], { env, stdio: "inherit" })
  if (!archive)
    execFileSync("node", [join(dir, "dist/verify-install.js")], {
      env,
      stdio: "inherit",
    })
  writeFileSync(
    join(home, ".config/opencode/opencode.json"),
    JSON.stringify({ plugins: [dir] }),
  )

  const cli = join(work, "cli")
  execFileSync("npm", ["install", "--prefix", cli, "--no-audit", OPENCODE], {
    stdio: "inherit",
  })
  const server = spawn(
    join(cli, "node_modules/.bin/opencode"),
    [
      "serve",
      "--print-logs",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(PORT),
    ],
    {
      env: { ...env, OPENCODE_PASSWORD: PASSWORD },
      cwd: home,
      stdio: "inherit",
    },
  )
  const authorization = `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString("base64")}`
  let last = "no answer"
  try {
    const end = Date.now() + 60_000
    while (Date.now() < end) {
      await sleep(1000)
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/api/plugin`, {
          headers: { authorization },
          signal: AbortSignal.timeout(20_000),
        })
        last = await res.text()
        const plugin = JSON.parse(last).data.find((p) => p.id === "oob-bridge")
        if (plugin?.state.status === "active") {
          assert.equal(plugin.features.tui, true, "the TUI half is missing")
          console.log(`ok: ${OPENCODE} loaded the bridge`)
          return
        }
      } catch (error) {
        if (error instanceof assert.AssertionError) throw error
        last = String(error)
      }
    }
  } finally {
    server.kill()
  }
  assert.fail(`${OPENCODE} did not load the bridge: ${last.slice(0, 2000)}`)
}

try {
  refusesDamagedArchive()
  await loads()
} finally {
  rmSync(work, { recursive: true, force: true })
}
