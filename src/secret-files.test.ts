/** One exclusion and one scrubber for every place that shows file content. */
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { parseConfig, type Config } from "./config.ts"
import { Views } from "./core/views.ts"
import {
  buildPatch,
  DEFAULT_EXCLUDE,
  secretCheck,
  type DiffFile,
} from "./diffimage.ts"
import { prepareFile } from "./sendfile.ts"

const SECRET_FILES = [
  ".env",
  "app/.npmrc",
  ".netrc",
  "gcp/credentials.json",
  "tls/store.p12",
  "tls/a.pem",
  "tls/a.key",
  "kubeconfig",
  "ci/prod.kubeconfig",
  "home/.kube/config",
  "db/.pgpass",
  ".git-credentials",
  "infra/terraform.tfstate",
  "infra/terraform.tfstate.backup",
  "infra/prod.tfstate.1700000000.backup",
]

const change = (file: string, line: string, head = ""): DiffFile => ({
  file,
  status: "modified",
  additions: 1,
  deletions: 0,
  patch: `diff --git a/${file} b/${file}\n${head}@@ -0,0 +1 @@\n+${line}`,
})

const files = [
  ...SECRET_FILES.map((f, i) => change(f, `value-${i}-zz`)),
  change(
    "renamed.txt",
    "value-old-zz",
    "rename from .netrc\nrename to renamed.txt\n",
  ),
  change("src/a.ts", "const host = 'hunter2'"),
]

const views = (
  scrub?: string,
  exclude?: string[],
  changed = files,
  directory = "/w",
) => {
  const row = { id: "s", prompts: [], chat: true }
  return new Views({
    control: {
      snapshot: () => ({ sessions: [row], stuck: [] }),
    } as never,
    bridge: { known: () => [], openPromptList: () => [] } as never,
    host: {
      session: async () => ({ id: "s", directory }),
    } as never,
    cfg: parseConfig({
      channels: {
        ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
      },
      scrub: scrub ? { socket: scrub } : undefined,
      diff: exclude ? { exclude } : undefined,
    }) as Config,
    sources: {
      tail: [],
      todos: [],
      diff: [["server", async () => changed]],
    } as never,
  })
}

const shown = async (v: Views) => {
  const d = (await v.diff("s")) as { value: DiffFile[] }
  return JSON.stringify(d)
}

describe("secret files", () => {
  it("are left out of the patch, under their old name too", () => {
    const patch = buildPatch(files, { exclude: DEFAULT_EXCLUDE, theme: "dark" })
    assert.doesNotMatch(patch, /value-/)
    assert.match(patch, /hunter2/)
  })

  it("are left out of what the app is served", async () => {
    const out = await shown(views())
    assert.doesNotMatch(out, /value-/)
    assert.match(out, /hunter2/)
  })

  it("a custom list adds to the built-in one, never replaces it", async () => {
    const exclude = ["**/a.ts"]
    const patch = buildPatch(files, { exclude, theme: "dark" })
    assert.doesNotMatch(patch, /value-|hunter2/)
    assert.doesNotMatch(
      await shown(views(undefined, exclude)),
      /value-|hunter2/,
    )
  })

  it("and what the scrubber masks does not reach the app", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-sf-"))
    const socket = join(dir, "s.sock")
    const server = createServer((c) => {
      let buf = ""
      c.setEncoding("utf8")
      c.on("data", (chunk) => {
        buf += chunk
        if (!buf.includes("\n")) return
        const { id, text } = JSON.parse(buf.slice(0, buf.indexOf("\n")))
        const clean = text.replaceAll("hunter2", "***")
        c.end(JSON.stringify({ v: 1, id, ok: true, text: clean }) + "\n")
      })
    })
    await new Promise<void>((ok) => server.listen(socket, ok))
    try {
      const out = await shown(views(socket))
      assert.doesNotMatch(out, /hunter2|value-/)
      assert.match(out, /const host/)
    } finally {
      server.close()
      await rm(dir, { recursive: true })
    }
  })

  it("serves the app nothing when the configured scrubber cannot answer", async () => {
    const d = await views("/nonexistent/scrub.sock").diff("s")
    assert.match((d as { unavailable: string }).unavailable, /scrubber/)
  })
})

/** A home with a kube config and a folder of secrets in it. */
async function home() {
  const dir = await mkdtemp(join(tmpdir(), "oobb-home-"))
  await mkdir(join(dir, ".kube", "sub"), { recursive: true })
  await mkdir(join(dir, "my-secrets"))
  await writeFile(join(dir, ".kube", "config"), "value-kube-zz")
  await writeFile(join(dir, "my-secrets", "a.txt"), "value-dir-zz")
  await writeFile(join(dir, "note.txt"), "plain")
  return dir
}

const secret = secretCheck(DEFAULT_EXCLUDE, tmpdir()).path

const refused = async (dir: string, path: string, cwd = dir) => {
  const got = await prepareFile({ path, cwd, home: dir, secret })
  assert.ok(!got.ok && /secret/.test(got.error), path)
}

describe("oob_send_file and secret folders", () => {
  it("refuses through a linked parent folder", async () => {
    const dir = await home()
    await symlink(join(dir, ".kube"), join(dir, "k"))
    await refused(dir, "k/config")
    await rm(dir, { recursive: true })
  })

  it("refuses through a link to a secret folder", async () => {
    const dir = await home()
    await symlink(join(dir, "my-secrets"), join(dir, "s"))
    await refused(dir, "s/a.txt")
    await rm(dir, { recursive: true })
  })

  it("refuses from inside the secret folder", async () => {
    const dir = await home()
    await refused(dir, "config", join(dir, ".kube"))
    await refused(dir, "a.txt", join(dir, "my-secrets"))
    await rm(dir, { recursive: true })
  })

  it("sends the bytes it checked when the file is swapped afterwards", async () => {
    const dir = await home()
    const got = await prepareFile({
      path: "note.txt",
      cwd: dir,
      home: dir,
      secret,
    })
    assert.ok(got.ok)
    await rm(join(dir, "note.txt"))
    await symlink(join(dir, ".kube", "config"), join(dir, "note.txt"))
    assert.equal(Buffer.from(await got.file.read()).toString(), "plain")
    await rm(dir, { recursive: true })
  })

  it("refuses a file swapped while it is being checked", async () => {
    const dir = await home()
    await symlink(join(dir, ".kube", "config"), join(dir, "trap"))
    const { renameSync } = await import("node:fs")
    let swapped = false
    const got = await prepareFile({
      path: "note.txt",
      cwd: dir,
      home: dir,
      secret: async (name) => {
        const no = await secret(name)
        if (!swapped) renameSync(join(dir, "trap"), join(dir, "note.txt"))
        swapped = true
        return no
      },
    })
    assert.ok(!got.ok && /secret/.test(got.error), JSON.stringify(got))
    await rm(dir, { recursive: true })
  })
})

describe("secret files as a file to send", () => {
  it("are refused", async () => {
    const dir = await home()
    for (const path of [
      ".pgpass",
      ".git-credentials",
      "terraform.tfstate",
      "terraform.tfstate.backup",
    ]) {
      await writeFile(join(dir, path), "x")
      const got = await prepareFile({
        path,
        cwd: dir,
        home: dir,
        secret: secretCheck(DEFAULT_EXCLUDE, dir, dir).path,
      })
      assert.ok(!got.ok && /secret/.test(got.error), path)
    }
    await rm(dir, { recursive: true })
  })
})

describe("secret files in a diff", () => {
  for (const name of [".env.", "id_"])
    it(`are left out after a rename from a quoted ${name} name`, async () => {
      const moved = change(
        "notes.txt",
        "value-oct-zz",
        `rename from "${name}\\303\\251"\nrename to notes.txt\n`,
      )
      const opts = { exclude: DEFAULT_EXCLUDE, theme: "dark" as const }
      assert.doesNotMatch(buildPatch([moved], opts), /value-/)
      assert.doesNotMatch(
        await shown(views(undefined, undefined, [moved])),
        /value-/,
      )
    })

  it("are not shown when the session's folder is unknown", async () => {
    const changed = [change("config", "value-kube-zz")]
    const v = views(undefined, undefined, changed, "")
    assert.doesNotMatch(await shown(v), /value-/)
  })

  it("say in the app which rule left them out", async () => {
    const changed = [change(".env", "value-env-zz")]
    const v = views(undefined, undefined, changed)
    assert.ok((await shown(v)).includes("content of .env left out: **/.env*"))
  })

  it("are found by the folder the repository is in", async () => {
    const dir = await home()
    await mkdir(join(dir, ".kube", ".git"))
    const changed = [change("config", "value-kube-zz")]
    for (const at of [".kube", ".kube/sub"]) {
      const v = views(undefined, undefined, changed, join(dir, at))
      assert.doesNotMatch(await shown(v), /value-/, at)
    }
    await symlink(join(dir, ".kube"), join(dir, "k"))
    const v = views(undefined, undefined, changed, join(dir, "k"))
    assert.doesNotMatch(await shown(v), /value-/)
    await rm(dir, { recursive: true })
  })
})
