/** One exclusion and one scrubber for every place that shows file content. */
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { parseConfig, type Config } from "./config.ts"
import { Views } from "./core/views.ts"
import { buildPatch, DEFAULT_EXCLUDE, type DiffFile } from "./diffimage.ts"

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

const views = (scrub?: string, exclude?: string[]) => {
  const row = { id: "s", prompts: [], chat: true }
  return new Views({
    control: {
      snapshot: () => ({ sessions: [row], stuck: [] }),
    } as never,
    bridge: { known: () => [], openPromptList: () => [] } as never,
    host: {
      session: async () => ({ id: "s", directory: "/w" }),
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
      diff: [["server", async () => files]],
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
