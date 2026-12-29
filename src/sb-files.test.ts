import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { after, describe, it } from "node:test"

import { Bridge, type Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import type { DiffFile } from "./diffimage.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { startSb, type SbModule } from "./sb.ts"
import { MAX_FILE_BYTES, MAX_PHOTO_BYTES } from "./sendfile.ts"

const SECRET = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"
const SB = { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" }

const home0 = process.env.HOME
const roots: string[] = []
after(async () => {
  process.env.HOME = home0
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })))
})

type Sent = {
  session: string
  id: string
  text: string
  files: Array<{
    ref: string
    name: string
    mime: string
    size: number
    sha256: string
    as: string
  }>
}

async function rig(
  o: {
    noDir?: boolean
    refuse?: boolean
    diff?: DiffFile[]
    scrub?: string
    exclude?: string[]
    deny?: unknown[]
    /** The session's directory, under home. */
    sub?: string
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "sbf-"))
  roots.push(root)
  const home = join(root, "home")
  const spool = join(root, "spool")
  await mkdir(home)
  process.env.HOME = home
  delete process.env.XDG_CONFIG_HOME
  const cfg = parseConfig({
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
    },
    transport: "sb",
    chat: o.deny ? { deny: o.deny } : undefined,
    scrub: o.scrub ? { socket: o.scrub } : undefined,
    diff: o.exclude ? { exclude: o.exclude } : undefined,
    sb: o.noDir ? SB : { ...SB, filesDir: spool },
  }) as Config
  const diff = [
    {
      file: "a.ts",
      status: "modified" as const,
      additions: 1,
      deletions: 0,
      patch: "diff --git a/a.ts b/a.ts\n@@ -0,0 +1 @@\n+const t = " + SECRET,
    },
    {
      file: ".env.local",
      status: "modified" as const,
      additions: 1,
      deletions: 0,
      patch: "diff --git a/.env.local b/.env.local\n@@ -0,0 +1 @@\n+HIDDEN=1",
    },
  ]
  /** `looks`: the agents the next checks see, before `agent`. */
  const state = { agent: "build", looks: [] as string[] }
  const info = (id: string, agent: string) => ({
    id,
    agent,
    directory: join(home, o.sub ?? ""),
    title: "Fix",
  })
  const host: Host = {
    session: async (id) => info(id, state.agent),
    peek: (id) => info(id, state.looks.shift() ?? state.agent),
    root: (id) => id,
    replyForm: async () => {},
    prompt: async () => {},
    interrupt: async () => true,
    busy: () => false,
    diff: async () => o.diff ?? diff,
  }
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  router.set("root", true)
  const bridge = new Bridge(cfg, host, [], new PendingStore(), router)
  const sent: Sent[] = []
  const notices: {
    session: string
    id: string
    text: string
    silent?: boolean
  }[] = []
  const logs: unknown[] = []
  const mod = {
    socketCore: () => ({}),
    startBridgeClient: () => ({
      publish: async (type: string, data: Sent) => {
        if (type === "local.opencode.session.notice") {
          notices.push(data as never)
          return
        }
        if (o.refuse) throw new Error("bad_data " + JSON.stringify(data))
        if (type === "local.opencode.file.send") sent.push(data)
      },
      answered: async () => {},
      view: async () => [],
      stop: async () => {},
    }),
    BridgeReader: class {
      async stop() {}
    },
  } as unknown as SbModule
  const sb = (await startSb({
    cfg,
    actions: bridge.actions,
    log: (event, fields) => logs.push([event, fields]),
    load: async () => mod,
  }))!
  bridge.onFiles(sb.files)
  bridge.start()
  await bridge.setChat("root", true)
  const spooled = () => readdir(join(spool, "out")).catch(() => [])
  const stop = async () => {
    await bridge.stop()
    await sb.stop()
  }
  return {
    bridge,
    state,
    home,
    spool,
    root,
    sent,
    notices,
    logs,
    spooled,
    stop,
  }
}

describe("sb transport: files out", () => {
  it("writes the spool and publishes file.send", async () => {
    const r = await rig()
    const data = Buffer.from("hello")
    await writeFile(join(r.home, "note.txt"), data)
    const res = await r.bridge.sendFile("root", {
      path: "~/note.txt",
      caption: "key " + SECRET,
    })
    assert.ok(res.ok, JSON.stringify(res))
    assert.equal(r.sent.length, 1)
    const [m] = r.sent
    assert.equal(m.session, "root")
    assert.ok(m.id)
    assert.ok(!m.text.includes(SECRET))
    const [f] = m.files
    assert.match(f.ref, /^file\/out\/[A-Za-z0-9_-]{8,64}\/note\.txt$/)
    assert.deepEqual(
      { ...f, ref: "" },
      {
        ref: "",
        name: "note.txt",
        mime: "application/octet-stream",
        size: 5,
        sha256: createHash("sha256").update(data).digest("hex"),
        as: "document",
      },
    )
    const path = join(r.spool, f.ref.slice("file/".length))
    assert.deepEqual(await readFile(path), data)
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    assert.equal((await stat(join(path, ".."))).mode & 0o777, 0o700)
    await r.stop()
  })

  it("keeps a long or odd name within the contract", async () => {
    const r = await rig()
    const name = "a\\b" + "é".repeat(100) + ".png"
    await writeFile(join(r.home, name), "p")
    assert.ok((await r.bridge.sendFile("root", { path: name })).ok)
    const [f] = r.sent[0].files
    assert.ok(Buffer.byteLength(f.name) <= 128)
    assert.ok(f.name.startsWith("a_b") && f.name.endsWith(".png"), f.name)
    assert.equal(f.as, "photo")
    assert.match(f.ref, /^file\/out\/[A-Za-z0-9_-]{8,64}\/[^/\\]+$/)
    await r.stop()
  })

  it("keeps refused paths refused and leaves nothing behind", async () => {
    const r = await rig()
    await writeFile(join(r.root, "outside.txt"), "x")
    await symlink(join(r.root, "outside.txt"), join(r.home, "link.txt"))
    await writeFile(join(r.home, "big.bin"), "")
    await truncate(join(r.home, "big.bin"), MAX_FILE_BYTES + 1)
    await writeFile(join(r.home, "big.png"), "")
    await truncate(join(r.home, "big.png"), MAX_PHOTO_BYTES)
    await writeFile(join(r.home, "empty.txt"), "")
    for (const input of [
      { path: "link.txt" },
      { path: "big.bin" },
      { path: "big.png", as: "photo" },
      { path: "empty.txt" },
      { path: "." },
    ])
      assert.equal(
        (await r.bridge.sendFile("root", input)).ok,
        false,
        input.path,
      )
    assert.deepEqual(r.sent, [])
    assert.deepEqual(await r.spooled(), [])
    await r.stop()
  })

  it("sends neither the file nor a word of it once the session is denied meanwhile", async () => {
    const r = await rig({ deny: [{ agent: "^ops$" }] })
    await writeFile(join(r.home, "note.txt"), "x")
    assert.ok((await r.bridge.sendFile("root", { path: "note.txt" })).ok)
    r.state.agent = "ops"
    const told = r.notices.length
    for (const path of ["note.txt", "none.txt"]) {
      // allowed at the first check, denied after the file was read
      r.state.looks = ["build"]
      const res = await r.bridge.sendFile("root", { path })
      assert.match(res.ok ? "" : res.error, /chat\.deny/)
      assert.deepEqual(r.state.looks, [])
    }
    assert.equal(r.sent.length, 1)
    assert.equal(r.notices.length, told)
    await r.stop()
  })

  it("refuses without sb.filesDir", async () => {
    const r = await rig({ noDir: true })
    await writeFile(join(r.home, "note.txt"), "x")
    const res = await r.bridge.sendFile("root", { path: "note.txt" })
    assert.ok(!res.ok && /sb\.filesDir/.test(res.error), JSON.stringify(res))
    assert.equal((await r.bridge.sendDiff("root")).ok, false)
    assert.deepEqual(r.sent, [])
    await r.stop()
  })

  it("removes the spooled file when the event is refused, and logs no name", async () => {
    const r = await rig({ refuse: true })
    await writeFile(join(r.home, "payroll-march.txt"), "topbytes")
    const res = await r.bridge.sendFile("root", { path: "payroll-march.txt" })
    assert.equal(res.ok, false)
    assert.deepEqual(await r.spooled(), [])
    assert.ok(r.logs.length > 0)
    assert.doesNotMatch(JSON.stringify([r.logs, res]), /payroll|topbytes/)
    await r.stop()
  })

  it("sends the diff as images and changes.patch, hidden files and secrets out", async () => {
    const r = await rig()
    const res = await r.bridge.sendDiff("root")
    assert.ok(res.ok, JSON.stringify(res))
    const files = r.sent.flatMap((m) => m.files)
    assert.deepEqual(
      files.map((f) => [f.name, f.mime, f.as]),
      [
        ["diff-1.png", "image/png", "photo"],
        ["changes.patch", "text/x-diff", "document"],
      ],
    )
    const patch = await readFile(
      join(r.spool, files[1].ref.slice("file/".length)),
      "utf8",
    )
    assert.match(patch, /a\/a\.ts/)
    assert.doesNotMatch(patch, /HIDDEN/)
    assert.ok(!patch.includes(SECRET))
    await r.stop()
  })

  for (const [how, send] of [
    ["", async (b: Bridge) => assert.ok((await b.sendDiff("root")).ok)],
    [
      " from a card's Diff button",
      (b: Bridge) => b.cardCommand("root", "diff"),
    ],
  ] as const)
    it(
      "sends no content or value of a changed or renamed secret file" + how,
      async () => {
        const hunk = (from: string, to: string, ...lines: string[]) => ({
          file: to,
          status: "modified" as const,
          additions: 1,
          deletions: 1,
          patch: `--- a/${from}\n+++ b/${to}\n@@ -1 +1 @@\n${lines.join("\n")}`,
        })
        const r = await rig({
          diff: [
            hunk(".env", ".env", "-TOKEN=oldValue1xq", "+TOKEN=newValue2xq"),
            hunk("id_ed25519", "id_ed25519", "+keyBytesValue3xq"),
            hunk(".env", "plain.txt", "+TOKEN=newValue2xq"),
            hunk("notes.txt", "cert.pem", "-certValue4xq", "+certValue4xq"),
            hunk("a.ts", "a.ts", '+use("newValue2xq")'),
          ],
        })
        await send(r.bridge)
        assert.ok(r.sent.length > 0)
        for (const f of r.sent.flatMap((m) => m.files)) {
          const body = await readFile(
            join(r.spool, f.ref.slice("file/".length)),
          )
          assert.doesNotMatch(body.toString("latin1"), /Value\dxq/, f.name)
        }
        assert.doesNotMatch(JSON.stringify(r.sent), /Value\dxq/)
        await r.stop()
      },
    )

  it("refuses to send a secret file, behind a link too", async () => {
    const r = await rig()
    await mkdir(join(r.home, ".kube"))
    const names = [
      ".env",
      ".netrc",
      "credentials.json",
      "a.p12",
      ".kube/config",
    ]
    for (const n of names) await writeFile(join(r.home, n), "x")
    await symlink(join(r.home, ".netrc"), join(r.home, "notes.txt"))
    for (const path of [...names, "notes.txt", join(r.home, ".netrc")]) {
      const res = await r.bridge.sendFile("root", { path })
      assert.ok(!res.ok, path)
      assert.match(res.error, /secret/, path)
    }
    assert.equal(r.sent.length, 0)
    await r.stop()
  })

  it("keeps the built-in secret files out under a custom list", async () => {
    const hunk = (file: string, line: string): DiffFile => ({
      file,
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: `diff --git a/${file} b/${file}\n@@ -0,0 +1 @@\n+${line}`,
    })
    const r = await rig({
      exclude: ["**/*.tfvars"],
      diff: [
        hunk(".env", "Value1xq"),
        hunk("tls/a.key", "Value2xq"),
        hunk("prod.tfvars", "Value3xq"),
        hunk("a.ts", "const t = 1"),
      ],
    })
    assert.ok((await r.bridge.sendDiff("root")).ok)
    const patch = r.sent
      .flatMap((m) => m.files)
      .find((f) => f.name === "changes.patch")
    const body = await readFile(
      join(r.spool, patch!.ref.slice("file/".length)),
      "utf8",
    )
    assert.match(body, /const t/)
    assert.doesNotMatch(body, /Value\dxq/)
    for (const name of [".env", "a.key", "prod.tfvars"]) {
      await writeFile(join(r.home, name), "x")
      const res = await r.bridge.sendFile("root", { path: name })
      assert.ok(!res.ok && /secret/.test(res.error), name)
    }
    await r.stop()
  })

  it("leaves a kube config out of the diff of a repository in .kube", async () => {
    const r = await rig({
      sub: ".kube",
      diff: [
        {
          file: "config",
          status: "modified",
          additions: 1,
          deletions: 0,
          patch: "diff --git a/config b/config\n@@ -0,0 +1 @@\n+Value4xq",
        },
      ],
    })
    await r.bridge.sendDiff("root")
    assert.ok(r.sent.length > 0)
    for (const f of r.sent.flatMap((m) => m.files)) {
      const body = await readFile(join(r.spool, f.ref.slice("file/".length)))
      assert.doesNotMatch(body.toString("latin1"), /Value4xq/, f.name)
    }
    await r.stop()
  })

  const hunk = (file: string, line: string): DiffFile => ({
    file,
    status: "modified",
    additions: 1,
    deletions: 0,
    patch: `diff --git a/${file} b/${file}\n@@ -0,0 +1 @@\n+${line}`,
  })
  const put = async (home: string, ...files: string[]) => {
    for (const f of files) {
      await mkdir(dirname(join(home, f)), { recursive: true })
      await writeFile(join(home, f), "x")
    }
  }
  type Rig = Awaited<ReturnType<typeof rig>>
  const sends = async (r: Rig, path: string) =>
    assert.ok((await r.bridge.sendFile("root", { path })).ok, path)
  const refuses = async (r: Rig, path: string, rule: string) => {
    const res = await r.bridge.sendFile("root", { path })
    const name = path.split("/").at(-1)!
    assert.ok(!res.ok && res.error.includes(name), path)
    assert.ok(res.error.includes(rule), res.error)
  }

  it("shows a repository in a secret-named folder, and names what it hides", async () => {
    const r = await rig({
      sub: "code/secret-tool",
      diff: [hunk(".env", "Value5xq"), hunk("a.ts", "const t = 5")],
    })
    await put(r.home, "code/secret-tool/.git/HEAD")
    await put(r.home, "code/secret-tool/.env", "code/secret-tool/a.ts")
    assert.ok((await r.bridge.sendDiff("root")).ok)
    const patch = r.sent
      .flatMap((m) => m.files)
      .find((f) => f.name === "changes.patch")
    const body = await readFile(
      join(r.spool, patch!.ref.slice("file/".length)),
      "utf8",
    )
    assert.match(body, /const t = 5/)
    assert.doesNotMatch(body, /Value5xq/)
    assert.ok(body.includes("content of .env left out: **/.env*"), body)
    await sends(r, "a.ts")
    await refuses(r, ".env", "**/.env*")
    await r.stop()
  })

  it("refuses everything under a known secret folder, by its real path too", async () => {
    const r = await rig()
    for (const dir of [".ssh", ".gnupg", ".aws", ".config/gh", ".kube"]) {
      await put(r.home, `${dir}/tool/.git/HEAD`, `${dir}/tool/a.txt`)
      await refuses(r, `${dir}/tool/a.txt`, `folder ${dir}`)
    }
    await symlink(join(r.home, ".aws/tool"), join(r.home, "k"))
    await refuses(r, "k/a.txt", "folder .aws")
    await r.stop()
  })

  it("checks every folder under home where there is no repository", async () => {
    const r = await rig()
    await put(r.home, "secret-things/sub/a.txt", "work/a.txt")
    await refuses(r, "secret-things/sub/a.txt", "**/*secret*")
    await sends(r, "work/a.txt")
    await r.stop()
  })

  for (const [sub, repo] of [
    ["code/app", true],
    ["plain", false],
  ] as const)
    it(`refuses custom globs without **/ in ${sub}`, async () => {
      const exclude = ["private/**", "config/prod.yaml", "*.sqlite"]
      const r = await rig({ sub, exclude })
      if (repo) await put(r.home, `${sub}/.git/HEAD`)
      for (const [path, rule] of [
        ["private/a.txt", "private/**"],
        ["config/prod.yaml", "config/prod.yaml"],
        ["db.sqlite", "*.sqlite"],
      ]) {
        await put(r.home, `${sub}/${path}`)
        await refuses(r, path, rule)
      }
      await r.stop()
    })

  for (const [what, outer] of [
    ["a repository", true],
    ["a folder with no repository", false],
  ] as const)
    for (const git of ["secrets/.git/HEAD", "secrets/.git"])
      it(`ignores ${git} below a session in ${what}`, async () => {
        const r = await rig({ sub: "project" })
        if (outer) await put(r.home, "project/.git/HEAD")
        await put(r.home, `project/${git}`, "project/secrets/prod.yaml")
        await symlink(
          join(r.home, "project/secrets"),
          join(r.home, "project/k"),
        )
        await symlink(join(r.home, "project/secrets"), join(r.home, "other"))
        for (const path of [
          "secrets/prod.yaml",
          "k/prod.yaml",
          "../other/prod.yaml",
          join(r.home, "PROJECT/secrets/prod.yaml"),
        ]) {
          // a file system that tells cases apart has no such file
          const res = await r.bridge.sendFile("root", { path })
          assert.ok(!res.ok, path)
          if (!path.includes("PROJECT"))
            assert.ok(res.error.includes("**/*secret*"), res.error)
        }
        await r.stop()
      })

  it("matches a custom glob from the repository root in a session below it", async () => {
    const r = await rig({ sub: "app/config", exclude: ["config/prod.yaml"] })
    await put(r.home, "app/.git/HEAD", "app/config/prod.yaml")
    await refuses(r, "prod.yaml", "config/prod.yaml")
    await r.stop()
  })

  it("sends no diff at all when the configured scrubber cannot answer", async () => {
    const r = await rig({ scrub: "/nonexistent/scrub.sock" })
    const out = await r.bridge.sendDiff("root")
    assert.ok(!out.ok)
    assert.match(out.text, /scrubber/)
    assert.equal(r.sent.length, 0)
    await r.stop()
  })

  it("says each refused file once in the topic, and no path", async () => {
    const r = await rig()
    await writeFile(join(r.root, "outside.txt"), "x")
    await symlink(join(r.root, "outside.txt"), join(r.home, "link.txt"))
    await writeFile(join(r.home, "big.bin"), "")
    await truncate(join(r.home, "big.bin"), MAX_FILE_BYTES + 1)
    await writeFile(join(r.home, "empty.txt"), "")
    for (const path of ["link.txt", "big.bin", "empty.txt"]) {
      r.notices.length = 0
      const res = await r.bridge.sendFile("root", { path })
      assert.ok(!res.ok)
      assert.deepEqual(
        r.notices.map((n) => [n.session, n.text]),
        [["root", "A file from this session was not sent: " + res.error]],
      )
      // direct mode sends no message for this, so there is none to copy
      assert.ok(!("silent" in r.notices[0]))
      assert.doesNotMatch(
        r.notices[0].text,
        /link\.txt|big\.bin|empty\.txt|sbf-/,
      )
    }
    // a spool that cannot be written, for the tool and for the diff
    await writeFile(r.spool, "not a directory")
    await writeFile(join(r.home, "note.txt"), "x")
    for (const send of [
      () => r.bridge.sendFile("root", { path: "note.txt" }),
      () => r.bridge.sendDiff("root"),
    ]) {
      r.notices.length = 0
      assert.equal((await send()).ok, false)
      assert.equal(r.notices.length, 1, JSON.stringify(r.notices))
    }
    await r.stop()
  })

  it("takes only an absolute sb.filesDir", () => {
    const c = parseConfig({
      transport: "sb",
      sb: { ...SB, filesDir: "spool" },
    }) as { error: string }
    assert.match(c.error, /sb\.filesDir/)
  })
})

describe("oob_send_file: contents", () => {
  const send = async (
    data: string | Buffer,
    o: { scrub?: string; caption?: string } = {},
  ) => {
    const r = await rig({ scrub: o.scrub })
    await writeFile(join(r.home, "f.txt"), data)
    const res = await r.bridge.sendFile("root", {
      path: "f.txt",
      caption: o.caption,
    })
    const spooled = await r.spooled()
    await r.stop()
    return { ...r, res, spooled }
  }
  /** A scrubber that masks `hunter`. */
  const scrubber = async () => {
    const dir = await mkdtemp(join(tmpdir(), "scan-"))
    roots.push(dir)
    const path = join(dir, "s")
    const server = createServer((c) => {
      let buf = ""
      c.on("error", () => {})
      c.on("data", (d) => {
        buf += d
        if (!buf.includes("\n")) return
        const q = JSON.parse(buf)
        const text = q.text.replaceAll("hunter", "[x]")
        c.end(JSON.stringify({ v: 1, id: q.id, ok: true, text }) + "\n")
      })
    })
    await new Promise<void>((done) => server.listen(path, done))
    server.unref()
    return path
  }

  it("refuses a text file with a secret in it, says why and sends nothing", async () => {
    const x = await send("line one\ntoken " + SECRET + "\n")
    assert.ok(!x.res.ok)
    assert.match(x.res.error, /f\.txt contains what looks like a secret/)
    assert.deepEqual([x.sent, x.spooled], [[], []])
    assert.equal(x.notices.length, 1)
    assert.ok(!JSON.stringify([x.res, x.notices, x.logs]).includes(SECRET))
  })

  it("refuses what only the configured scrubber finds", async () => {
    const x = await send("the word is hunter", { scrub: await scrubber() })
    assert.ok(!x.res.ok && /secret/.test(x.res.error), JSON.stringify(x.res))
    assert.equal(x.sent.length, 0)
  })

  it("sends a clean file as it is", async () => {
    const x = await send("nothing here\n", { scrub: await scrubber() })
    assert.ok(x.res.ok, JSON.stringify(x.res))
    assert.equal(x.sent[0].files[0].size, 13)
    assert.doesNotMatch(x.sent[0].text, /scanned/)
  })

  it("refuses when the configured scrubber cannot answer", async () => {
    const x = await send("nothing here", { scrub: "/nonexistent/scrub.sock" })
    assert.ok(!x.res.ok && /could not be scanned/.test(x.res.error))
    assert.equal(x.sent.length, 0)
  })

  it("says in the caption that a binary file was not scanned, whole even after a long caption", async () => {
    const x = await send(Buffer.from([1, 0, 2]), { caption: "c".repeat(2000) })
    assert.ok(x.res.ok, JSON.stringify(x.res))
    assert.match(x.sent[0].text, /Not scanned for secrets: binary file\.$/)
    assert.ok(x.sent[0].text.length <= 1024)
  })

  it("says in the caption that a file too large to scan was not scanned", async () => {
    const x = await send("a\n".repeat(2 * 1024 * 1024 + 1))
    assert.ok(x.res.ok, JSON.stringify(x.res))
    assert.match(x.sent[0].text, /Not scanned for secrets: over 4 MB\.$/)
  })
})
