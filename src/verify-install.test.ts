import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises"
import { stripTypeScriptTypes } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, it, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"

import { verify, type Get } from "./verify-install.ts"

/** Runs node with a time limit, and kills it after that. */
const start = (...args: string[]) =>
  spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 20_000,
    killSignal: "SIGKILL",
  })

const LONG = "dist/" + "d".repeat(80) + "/" + "f".repeat(60) + ".js"
const FILES: Record<string, string> = {
  "package.json": '{"name":"opencode-oob-bridge","version":"1.2.3"}',
  "index.js": "index",
  "dist/a.js": "a",
  [LONG]: "long",
}
const BASE =
  "https://github.com/mrmm-labs/opencode-oob-bridge/releases/download/v1.2.3/opencode-oob-bridge-1.2.3.tgz"
const ASSETS = "https://release-assets.githubusercontent.com/x"

type Entry = [name: string, body: string, type?: string]

/** An archive as `npm pack` writes it: ustar, a long path split over name and prefix. */
function tgz(entries: Entry[]): Buffer {
  const blocks = entries.flatMap(([path, body, type = "0"]) => {
    const h = Buffer.alloc(512)
    const cut = path.length > 100 ? path.lastIndexOf("/") : -1
    h.write(path.slice(cut + 1), 0)
    if (cut > 0) h.write(path.slice(0, cut), 345)
    const data = Buffer.from(body)
    h.write(data.length.toString(8).padStart(11, "0"), 124)
    h.write(type, 156)
    h.write("ustar\u000000", 257)
    return [h, data, Buffer.alloc((512 - (data.length % 512)) % 512)]
  })
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

const packed = (files = FILES): Entry[] =>
  Object.entries(files).map(([p, b]) => ["package/" + p, b])

/** The release as GitHub serves it: each asset behind one redirect. */
function release(archive: Buffer, over: { sum?: string; to?: string } = {}) {
  const asked: string[] = []
  const sum = over.sum ?? createHash("sha256").update(archive).digest("hex")
  const get: Get = async (url) => {
    asked.push(url)
    if (url === BASE || url === BASE + ".sha256")
      return new Response(null, {
        status: 302,
        headers: {
          location: (over.to ?? ASSETS) + url.slice(BASE.length),
        },
      })
    return url.endsWith(".sha256")
      ? new Response(`${sum}  opencode-oob-bridge-1.2.3.tgz\n`)
      : new Response(new Uint8Array(archive))
  }
  return { get, asked }
}

async function install(t: TestContext, files = FILES): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "oobb-verify-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [p, b] of Object.entries(files)) {
    await mkdir(dirname(join(dir, p)), { recursive: true })
    await writeFile(join(dir, p), b)
  }
  return dir
}

const never: Get = async (url) => assert.fail("asked for " + url)

describe("verify-install", () => {
  it("says same, and names what it did not compare", async (t) => {
    const dir = await install(t, {
      ...FILES,
      "node_modules/x/index.js": "x",
      "package-lock.json": "{}",
    })
    const { get, asked } = release(tgz(packed()))
    const r = await verify(dir, get)
    assert.equal(r.code, 0, r.text)
    assert.match(r.text, /^same as release v1\.2\.3: 4 files\n/)
    assert.match(r.text, /not compared: node_modules, package-lock\.json/)
    assert.deepEqual(asked, [
      BASE + ".sha256",
      ASSETS + ".sha256",
      BASE,
      ASSETS,
    ])
  })

  it("says differs, with each changed, missing and extra file", async (t) => {
    const dir = await install(t, {
      ...FILES,
      "dist/a.js": "b",
      "dist/node_modules/x.js": "x",
      "dist/new\u001b[2J.js": "x",
    })
    await unlink(join(dir, LONG))
    const r = await verify(dir, release(tgz(packed())).get)
    assert.equal(r.code, 1)
    assert.deepEqual(r.text.split("\n"), [
      "differs from release v1.2.3",
      "changed: dist/a.js",
      "missing: " + LONG,
      "extra: dist/new?[2J.js",
      "extra: dist/node_modules/x.js",
    ])
  })

  it("does not follow a symlink inside the install", async (t) => {
    const other = await install(t)
    const dir = await install(t)
    await unlink(join(dir, "index.js"))
    await symlink(join(other, "index.js"), join(dir, "index.js"))
    await rm(join(dir, "dist"), { recursive: true })
    await symlink(join(other, "dist"), join(dir, "dist"))
    const r = await verify(dir, release(tgz(packed())).get)
    assert.equal(r.code, 1)
    assert.deepEqual(r.text.split("\n").slice(1), [
      "changed: index.js",
      "missing: dist/a.js",
      "missing: " + LONG,
      "extra: dist",
    ])
  })

  const cannot = async (dir: string, get: Get, why: RegExp) => {
    const r = await verify(dir, get)
    assert.equal(r.code, 2, r.text)
    assert.match(r.text, /^cannot tell: /)
    assert.match(r.text, why)
  }

  for (const [name, entry] of [
    ["leaves the directory", ["package/../../evil.js", "x"]],
    ["is absolute", ["/etc/evil.js", "x"]],
    ["is outside package/", ["other/evil.js", "x"]],
    ["has a backslash", ["package/..\\evil.js", "x"]],
    ["is a symlink", ["package/evil.js", "", "2"]],
    ["is there twice", ["package/index.js", "x"]],
  ] as Array<[string, Entry]>)
    it(`cannot tell when a path of the archive ${name}`, async (t) => {
      const archive = tgz([...packed(), entry])
      await cannot(await install(t), release(archive).get, /archive/)
    })

  it("cannot tell when the archive does not match its sha256", async (t) => {
    const { get } = release(tgz(packed()), { sum: "0".repeat(64) })
    await cannot(await install(t), get, /does not match its sha256/)
  })

  it("cannot tell when the archive is cut short", async (t) => {
    const whole = tgz([["package/index.js", "x".repeat(2000)]])
    const { gunzipSync } = await import("node:zlib")
    const cut = gzipSync(gunzipSync(whole).subarray(0, 1024))
    await cannot(await install(t), release(cut).get, /archive/)
  })

  it("cannot tell when a download is too large", async (t) => {
    const { get } = release(tgz(packed()), { sum: "0".repeat(5000) })
    await cannot(await install(t), get, /larger than/)
  })

  it("cannot tell when the archive unpacks to too much", async (t) => {
    const big = tgz([["package/big", "0".repeat(101 * 1024 * 1024)]])
    await cannot(await install(t), release(big).get, /unpack/)
  })

  for (const to of [
    "http://release-assets.githubusercontent.com/x",
    "https://example.com/x",
    "https://github.com/someone/else.tgz",
  ])
    it("cannot tell when GitHub redirects to " + to, async (t) => {
      const { get, asked } = release(tgz(packed()), { to })
      await cannot(await install(t), get, /redirect/)
      assert.equal(asked.length, 1)
    })

  it("cannot tell without a network, or without such a release", async (t) => {
    const dir = await install(t)
    const down: Get = async () => {
      throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } })
    }
    await cannot(dir, down, /ENOTFOUND/)
    const none: Get = async () => new Response("", { status: 404 })
    await cannot(dir, none, /no release v1\.2\.3/)
  })

  it("cannot tell, and asks nobody, for a folder that is no install", async (t) => {
    await cannot(await install(t, {}), never, /package\.json/)
    for (const version of ["1.2.3/../../x", "", 1]) {
      const text = JSON.stringify({ name: "opencode-oob-bridge", version })
      await cannot(await install(t, { "package.json": text }), never, /version/)
    }
    const other = '{"name":"x","version":"1.2.3"}'
    await cannot(await install(t, { "package.json": other }), never, /name/)
  })

  it("exits 2 for a git checkout, also when started through a symlink", async (t) => {
    const dir = await install(t, { ...FILES, ".git": "gitdir: elsewhere" })
    const link = join(await install(t, {}), "src")
    await symlink(fileURLToPath(new URL(".", import.meta.url)), link)
    const r = start(
      "--experimental-strip-types",
      join(link, "verify-install.ts"),
      dir,
    )
    assert.equal(r.status, 2, r.stderr)
    assert.match(r.stdout, /^cannot tell: .*git checkout/)
  })

  /** An install that holds the command as JavaScript. Its .git gives an answer without a network. */
  async function built(t: TestContext) {
    const source = await readFile(
      new URL("./verify-install.ts", import.meta.url),
      "utf8",
    )
    const dir = await install(t, {
      "package.json": '{"type":"module"}',
      ".git": "gitdir: elsewhere",
      "dist/verify-install.js": stripTypeScriptTypes(source),
    })
    return join(dir, "dist/verify-install.js")
  }

  for (const [how, args] of [
    [
      "through a symlink whose name Node keeps",
      async (file, t) => {
        const link = join(await install(t, {}), "link.js")
        await symlink(file, link)
        return ["--preserve-symlinks-main", link]
      },
    ],
    ["without the .js ending", async (file) => [file.replace(/\.js$/, "")]],
  ] as Array<[string, (file: string, t: TestContext) => Promise<string[]>]>)
    it(`answers for its own install when started ${how}`, async (t) => {
      const r = start(...(await args(await built(t), t)))
      assert.match(r.stdout, /^cannot tell: .*git checkout/, `exit ${r.status}`)
      assert.equal(r.status, 2, r.stderr)
    })

  it("does not run when it is imported, also by a script that has its path as argument", async (t) => {
    const r = start("-e", "import(process.argv[1])", await built(t))
    assert.deepEqual([r.status, r.stdout], [0, ""], r.stderr)
  })
})
