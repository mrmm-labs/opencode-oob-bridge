import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import {
  mkdir,
  mkdtemp,
  readdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"

import { type BridgeEvent, type Host } from "./bridge.ts"
import { Actions } from "./core/actions.ts"
import { sniff } from "./connectors/telegram-media.ts"
import { parseConfig, type Config } from "./config.ts"
import { fakeServer, noService } from "./fake-server.test-util.ts"
import { instanceLines } from "./menu.ts"
import { sidebarRows, type SidebarState } from "./sidebar.ts"
import { startServer } from "./server.ts"
import { mapEvent, sbHost, startSb, type Open, type SbModule } from "./sb.ts"
import type { Snapshot } from "./rpc.ts"
import { appliedLog } from "./sbapplied.ts"
import { openStore } from "./sbopen.ts"

const SB = { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" }
const CH = { server: "https://ntfy.example/", topics: { out: "o", in: "i" } }
const err = (c: unknown) => (c as { error: string }).error

describe("transport setting", () => {
  it("is direct when absent", () => {
    const c = parseConfig(CH) as Config
    assert.equal(c.transport, "direct")
    assert.equal(c.sb, undefined)
  })

  it("takes sb with an absolute module path and socket directory", () => {
    const c = parseConfig({ ...CH, transport: "sb", sb: SB }) as Config
    assert.equal(c.transport, "sb")
    assert.deepEqual(c.sb, SB)
  })

  it("refuses sb without them, and any other name, instead of falling back", () => {
    assert.match(err(parseConfig({ ...CH, transport: "sb" })), /sb\.module/)
    assert.match(
      err(
        parseConfig({
          transport: "sb",
          sb: { module: "m.ts", socketDir: "/s" },
        }),
      ),
      /sb\.module/,
    )
    assert.match(
      err(
        parseConfig({
          transport: "sb",
          sb: { module: "/m.ts", socketDir: "s" },
        }),
      ),
      /sb\.socketDir/,
    )
    assert.match(err(parseConfig({ ...CH, transport: "nats" })), /transport/)
  })
})

const form = (id = "f1"): BridgeEvent => ({
  type: "form.created",
  data: {
    form: {
      id,
      sessionID: "root",
      metadata: { kind: "question" },
      fields: [
        { key: "q", type: "string", title: "Pick", options: ["red", "blue"] },
      ],
    },
  },
})

describe("events to the core", () => {
  it("maps a question to question.asked under the form id", () => {
    const m = mapEvent(form(), "off")!
    assert.equal(m.type, "local.opencode.question.asked")
    assert.deepEqual(m.data, {
      session: "root",
      id: "f1",
      text: "Pick\n1. red\n2. blue\n\n⚠ Answer at the Mac: this chat cannot prove it shows all of the request.",
      multiple: false,
      free_text: false,
    })
    assert.equal(m.open?.kind, "question")
  })

  it("maps a permission, offering only reject", () => {
    const e: BridgeEvent = {
      type: "permission.asked",
      data: { id: "p1", sessionID: "root", action: "bash", resources: ["ls"] },
    }
    for (const remote of ["off", "once", "all"] as const)
      assert.deepEqual(mapEvent(e, remote)!.data, {
        session: "root",
        id: "p1",
        action: "bash",
        resources: [
          "ls",
          "⚠ Answer at the Mac: this chat cannot prove it shows all of the request.",
        ],
        choices: ["reject"],
      })
  })

  it("ignores a form that is not a question and events it does not map", () => {
    const f = form()
    ;(f.data as { form: { metadata: unknown } }).form.metadata = {
      kind: "other",
    }
    assert.equal(mapEvent(f, "off"), undefined)
    assert.equal(
      mapEvent(
        { type: "session.renamed", data: { sessionID: "root", title: "x" } },
        "off",
      ),
      undefined,
    )
  })
})

function fakeHost() {
  const calls: unknown[][] = []
  const rec =
    (name: string, ret?: unknown) =>
    async (...a: unknown[]) => (calls.push([name, ...a]), ret)
  const host = {
    prompt: rec("prompt"),
    replyForm: rec("replyForm"),
    replyPermission: rec("replyPermission"),
    interrupt: rec("interrupt", true),
    compact: rec("compact"),
    rename: rec("rename"),
    switchAgent: rec("switchAgent"),
    switchModel: rec("switchModel"),
    resume: rec("resume"),
    undo: rec("undo", true),
    session: async () => ({}),
    busy: () => false,
    agents: async () => [{ id: "build", label: "Build" }],
    models: async () => [{ ref: "prov/m", name: "M", variants: ["high"] }],
  } as unknown as Host
  const actions = new Actions({
    cfg: parseConfig(CH) as Config,
    host,
    now: Date.now,
    denial: () => undefined,
    setChat: async () => ({ ok: false, text: "" }),
    setWatch: async () => ({ ok: false, text: "" }),
    resume: async () => ({ ok: false, text: "" }),
    answer: async () => ({ ok: false, text: "" }),
  })
  return { host, actions, calls }
}

const by = "operator:telegram:1"

describe("the host the core commands run against", () => {
  it("sends a message as a prompt", async () => {
    const { actions, calls } = fakeHost()
    const h = sbHost(actions, "off", new Map())
    await h.message({
      session: "root",
      text: "hi",
      by,
      files: [],
      mode: "steer",
    })
    assert.deepEqual(calls, [["prompt", "root", "hi", "steer", undefined]])
  })

  // What chat-upstream leaves under sb.filesDir: file/in/DIR/NAME.
  const spool = async (files: Record<string, string | Buffer>) => {
    const dir = await mkdtemp(join(tmpdir(), "sb-in-"))
    await mkdir(join(dir, "in", "mac_root"), { recursive: true })
    const refs = []
    for (const [name, body] of Object.entries(files)) {
      const data = Buffer.from(body)
      await writeFile(join(dir, "in", "mac_root", name), data, { mode: 0o600 })
      refs.push({
        ref: `file/in/mac_root/${name}`,
        name,
        mime:
          sniff(data) ??
          (data.includes(0) ? "application/zip" : "text/plain; charset=utf-8"),
        size: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      })
    }
    return { dir, refs }
  }

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])

  it("sb files become one prompt", async () => {
    const { actions, calls } = fakeHost()
    const told: string[] = []
    const { dir, refs } = await spool({
      "1-shot.png": png,
      "2-log.txt": "boom",
      "3-dump.zip": Buffer.from([0x50, 0x4b, 3, 4, 0]),
    })
    const h = sbHost(actions, "off", new Map(), {
      dir,
      tell: async (_, text) => void told.push(text),
    })
    await h.message({
      session: "root",
      text: "look",
      by,
      files: refs,
      mode: "queue",
    })
    assert.equal(calls.length, 1)
    const [, , text, , files] = calls[0] as [
      string,
      string,
      string,
      string,
      Array<{ name: string; mime: string; data: string }>,
    ]
    assert.deepEqual(
      files.map((f) => [f.name, f.mime]),
      [
        ["1-shot.png", "image/png"],
        ["2-log.txt", "text/plain"],
      ],
    )
    assert.equal(files[0].data, png.toString("base64"))
    const kept = join(dir, "inbox", "root", "3-dump.zip")
    assert.ok(text.startsWith("look\n\n") && text.includes(kept), text)
    assert.equal((await stat(kept)).mode & 0o777, 0o600)
    // what the prompt holds is not left in the spool
    assert.deepEqual(await readdir(join(dir, "in", "mac_root")), [])
    assert.deepEqual(told, [])
  })

  it("leaves out a file that is missing, changed, not what it says or outside the spool, and says so", async () => {
    const { actions, calls } = fakeHost()
    const told: string[] = []
    const { dir, refs } = await spool({ "1-a.txt": "one", "2-b.txt": "two" })
    await writeFile(join(dir, "secret"), "secret")
    await symlink(join(dir, "secret"), join(dir, "in", "mac_root", "3-link"))
    const h = sbHost(actions, "off", new Map(), {
      dir,
      tell: async (_, text) => void told.push(text),
    })
    const bad = [
      { ref: "file/in/mac_root/9-gone.txt", name: "gone" },
      { ...refs[0], sha256: "0".repeat(64) },
      { ...refs[1], mime: "application/pdf" },
      { ref: "file/in/../secret", name: "up" },
      { ref: "file/in/mac_root/3-link", name: "link" },
    ]
    await h.message({
      session: "root",
      text: "hi",
      by,
      files: bad,
      mode: "queue",
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0][4], undefined)
    assert.ok(!String(calls[0][2]).includes("secret"))
    assert.equal(told.length, bad.length)
  })

  it("refuses a question's answer and says gone for an id it does not hold", async () => {
    const { actions, calls } = fakeHost()
    const open = new Map<string, Open>([["f1", mapEvent(form(), "off")!.open!]])
    const h = sbHost(actions, "off", open)
    await assert.rejects(
      h.answer({ session: "root", id: "f1", choice: "blue", by }),
    )
    assert.deepEqual(calls, [])
    assert.equal(
      await h.answer({ session: "root", id: "nope", choice: "blue", by }),
      "gone",
    )
  })

  it("answers a permission only with reject, and only as permissions.remote allows", async () => {
    const { actions, calls } = fakeHost()
    const open = new Map<string, Open>([
      ["p1", { kind: "permission", session: "root" }],
    ])
    for (const [remote, choice] of [
      ["off", "reject"],
      ["once", "once"],
      ["all", "always"],
    ] as const)
      await assert.rejects(
        sbHost(actions, remote, open).answer({
          session: "root",
          id: "p1",
          choice,
          by,
        }),
      )
    assert.equal(
      await sbHost(actions, "once", open).answer({
        session: "root",
        id: "p1",
        choice: "reject",
        by,
      }),
      "ok",
    )
    assert.deepEqual(calls, [["replyPermission", "root", "p1", "reject"]])
  })
})

type Fake = {
  published: unknown[][]
  answered: unknown[][]
  readers: Array<Record<string, any>>
  cores: unknown[]
  stopped: number
}

function fakeModule(): { mod: SbModule; f: Fake } {
  const f: Fake = {
    published: [],
    answered: [],
    readers: [],
    cores: [],
    stopped: 0,
  }
  const mod = {
    socketCore: (e: unknown) => (f.cores.push(e), { e }),
    startBridgeClient: (
      s: { transport?: unknown },
      d: { core: () => unknown },
    ) => {
      if (s.transport !== "sb") return undefined
      d.core()
      return {
        publish: async (t: string, data: unknown) =>
          void f.published.push([t, data]),
        answered: async (...a: unknown[]) => void f.answered.push(a),
        view: async () => ["bridge: ok", "away: no"],
        stop: async () => void f.stopped++,
      }
    },
    BridgeReader: class {
      constructor(c: Record<string, any>) {
        f.readers.push(c)
      }
      stop = async () => void f.stopped++
    },
  } as unknown as SbModule
  return { mod, f }
}

const cfgOf = () => parseConfig({ ...CH, transport: "sb", sb: SB }) as Config
const noop = () => {}

describe("startSb", () => {
  it("refuses an answer to a question asked before a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sb-open-"))
    const { actions, calls } = fakeHost()
    const start = async () => {
      const { mod, f } = fakeModule()
      const sb = (await startSb({
        cfg: cfgOf(),
        actions,
        log: noop,
        dir,
        chats: () => ["root"],
        load: async () => mod,
      }))!
      await sb.chat("root", true)
      return { sb, f }
    }
    const first = await start()
    await first.sb.onEvent(form(), "root")
    await first.sb.stop()
    const second = await start()
    await assert.rejects(
      second.f.readers[0].host.answer({
        session: "root",
        id: "f1",
        choice: "blue",
        by,
      }),
    )
    assert.deepEqual(calls, [])
    await second.sb.stop()
  })

  it("gives a reader a memory of applied events that survives a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sb-applied-"))
    const reader = async () => {
      const { mod, f } = fakeModule()
      const sb = (await startSb({
        cfg: cfgOf(),
        actions: fakeHost().actions,
        log: noop,
        dir,
        load: async () => mod,
      }))!
      await sb.chat("a", true)
      await sb.stop()
      return f.readers[0].applied
    }
    const first = await reader()
    assert.equal(first.has("e1"), false)
    await first.add("e1")
    const second = await reader()
    assert.equal(second.has("e1"), true)
    assert.equal(second.has("e2"), false)
  })

  it("tells a command cut short by a restart from one that ran", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "sb-applied-")), "f")
    const first = await appliedLog(file)
    await first.start("cut")
    await first.start("ran")
    await first.add("ran")
    const second = await appliedLog(file)
    assert.deepEqual(
      ["cut", "ran"].map((id) => [second.has(id), second.unfinished(id)]),
      [
        [true, true],
        [true, false],
      ],
    )
  })

  it("keeps open prompts private, bounded and for a day", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "sb-open-")), "f")
    let at = 1000
    const first = await openStore(file, () => at, noop)
    const prompt = { kind: "permission", session: "s" } as const
    for (let i = 0; i < 205; i++) await first.set(`p${i}`, "root", prompt)
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    const second = await openStore(file, () => at, noop)
    assert.deepEqual([second.has("p4"), second.has("p5")], [false, true])
    await second.delete("p5")
    const big = { ...prompt, questions: "x".repeat(200_000) } as never
    await second.set("big1", "root", big)
    await second.set("big2", "root", big)
    assert.ok((await stat(file)).size <= 256 * 1024)
    const third = await openStore(file, () => at, noop)
    assert.deepEqual(
      [third.has("p5"), third.has("big1"), third.has("big2")],
      [false, false, true],
    )
    at += 24 * 3_600_000 + 1
    assert.equal(third.has("big2"), false)
    assert.deepEqual((await openStore(file, () => at, noop)).roots(), [])
  })

  it("skips the damaged entries of its file, says so, and keeps the good ones", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "sb-open-")), "f")
    const good = { root: "root", at: 1_000, open: { title: "T" } }
    for (const bad of [
      null,
      ["x", null],
      ["x", { root: "root", at: 1_000 }],
      ["x", { ...good, open: null }],
      ["x", { ...good, at: "1000" }],
      ["x", { ...good, root: 1 }],
      [1, good],
    ]) {
      await writeFile(file, JSON.stringify([bad, ["ok", good]]))
      const logs: string[] = []
      const s = await openStore<object>(
        file,
        () => 2_000,
        (event) => void logs.push(event),
      )
      assert.deepEqual(
        [s.entries(), logs],
        [[["ok", good.open]], ["sb_open_unread"]],
        JSON.stringify(bad),
      )
    }
    let at = 2_000
    await writeFile(file, JSON.stringify([["ok", { ...good, at: 9e15 }]]))
    const s = await openStore(file, () => at, noop)
    assert.equal(s.has("ok"), true, "the clock went back")
    at += 24 * 3_600_000 + 1
    assert.equal(s.has("ok"), false, "a date in the future still expires")
  })

  it("starts the reader of a session that has an open prompt and chat off", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sb-open-"))
    const start = async () => {
      const { mod, f } = fakeModule()
      const sb = (await startSb({
        cfg: cfgOf(),
        actions: fakeHost().actions,
        log: noop,
        dir,
        load: async () => mod,
      }))!
      return { sb, f }
    }
    const first = await start()
    await first.sb.onEvent(form(), "root")
    await first.sb.stop()
    const second = await start()
    assert.deepEqual(
      second.f.readers.map((r) => r.session),
      ["root"],
    )
    await second.sb.stop()
  })

  it("keeps the newest applied events only", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "sb-applied-")), "f")
    await writeFile(
      file,
      Array.from({ length: 4000 }, (_, i) => i).join("\n") + "\n",
    )
    const log = await appliedLog(file)
    await log.add("last")
    assert.equal(log.has("last"), true)
    assert.equal(log.has("3999"), true)
    assert.equal(log.has("0"), false)
  })

  it("builds nothing and loads nothing for direct", async () => {
    let loaded = 0
    const sb = await startSb({
      cfg: parseConfig(CH) as Config,
      actions: fakeHost().actions,
      log: noop,
      load: async () => (loaded++, fakeModule().mod),
    })
    assert.equal(sb, undefined)
    assert.equal(loaded, 0)
  })

  it("publishes a question and gives the session one reader on the core under the bridge name", async () => {
    const { mod, f } = fakeModule()
    const sb = (await startSb({
      cfg: cfgOf(),
      actions: fakeHost().actions,
      log: noop,
      load: async () => mod,
    }))!
    await sb.onEvent(form(), "root")
    await sb.onEvent(form("f2"), "root")
    assert.equal(f.published.length, 2)
    assert.equal(f.published[0][0], "local.opencode.question.asked")
    assert.equal(f.readers.length, 1)
    assert.equal(f.readers[0].session, "root")
    assert.deepEqual(f.cores.at(-1), {
      dir: "/run/sb",
      label: "chat:root",
      client: "oob-bridge",
    })
    await sb.stop()
    assert.ok(f.stopped >= 2)
  })

  it("reads the chat of a session with chat on, before it ever asks, until the session is deleted", async () => {
    const { mod, f } = fakeModule()
    const sb = (await startSb({
      cfg: cfgOf(),
      actions: fakeHost().actions,
      log: noop,
      load: async () => mod,
      chats: () => ["a"],
    }))!
    await sb.chat("a", true)
    await sb.chat("b", false)
    assert.deepEqual(
      f.readers.map((r) => [r.session, r.endpoint.label]),
      [["a", "chat:a"]],
    )
    await sb.deleted("never-read")
    await sb.deleted("a")
    assert.equal(f.stopped, 1)
    await sb.republish()
    assert.equal(f.readers.length, 1)
    assert.deepEqual(
      f.published.filter(([t]) => t === "local.opencode.session.deleted"),
      [["local.opencode.session.deleted", { session: "a" }]],
    )
    await sb.stop()
  })

  it("reports an answer through client.answered: from a chat via onAnswered, from the TUI via the event", async () => {
    const { mod, f } = fakeModule()
    const sb = (await startSb({
      cfg: cfgOf(),
      actions: fakeHost().actions,
      log: noop,
      load: async () => mod,
    }))!
    await sb.onEvent(form("f1"), "root")
    await f.readers[0].onAnswered({ session: "root", id: "f1", by })
    assert.deepEqual(f.answered, [["root", "f1", by]])

    await sb.onEvent(form("f3"), "root")
    await sb.onEvent(
      { type: "form.replied", data: { id: "f3", sessionID: "root" } },
      "root",
    )
    assert.deepEqual(f.answered.at(-1), ["root", "f3", undefined])
    const n = f.answered.length
    await sb.onEvent(
      { type: "form.replied", data: { id: "f3", sessionID: "root" } },
      "root",
    )
    assert.equal(f.answered.length, n)

    await sb.onEvent(
      {
        type: "permission.asked",
        data: { id: "p1", sessionID: "root", action: "bash" },
      },
      "root",
    )
    await sb.onEvent(
      {
        type: "permission.replied",
        data: { requestID: "p1", sessionID: "root", reply: "once" },
      },
      "root",
    )
    assert.deepEqual(f.answered.at(-1), ["root", "p1", undefined])
  })

  it("publishes the chat flag of a session the operator turned on or off", async () => {
    const { mod, f } = fakeModule()
    const sb = (await startSb({
      cfg: cfgOf(),
      actions: fakeHost().actions,
      log: noop,
      load: async () => mod,
    }))!
    await sb.chat("root", true)
    await sb.chat("root", false)
    assert.deepEqual(f.published, [
      ["local.opencode.session.chat", { session: "root", on: true }],
      ["local.opencode.session.chat", { session: "root", on: false }],
    ])
  })

  it("republishes every chat-on session on a timer, so a core that lost its flags gets them back", async () => {
    const { mod, f } = fakeModule()
    let tick: (() => Promise<void>) | undefined
    let cancelled = 0
    const sb = (await startSb({
      cfg: cfgOf(),
      actions: fakeHost().actions,
      log: noop,
      load: async () => mod,
      chats: () => ["a", "b"],
      schedule: (fn) => {
        tick = fn
        return () => void cancelled++
      },
    }))!
    assert.equal(f.published.length, 0)
    await sb.republish()
    assert.deepEqual(
      f.published.map((p) => p[1]),
      [
        { session: "a", on: true },
        { session: "b", on: true },
      ],
    )
    await tick!()
    assert.equal(f.published.length, 4)
    await sb.stop()
    assert.equal(cancelled, 1)
  })

  it("a core that is down does not break the chat switch: the next republish carries the flag", async () => {
    const { mod, f } = fakeModule()
    const logs: string[] = []
    const down = mod.startBridgeClient
    mod.startBridgeClient = ((...a: Parameters<typeof down>) => ({
      ...down(...a)!,
      publish: async () => {
        throw new Error("core down")
      },
    })) as typeof down
    const sb = (await startSb({
      cfg: cfgOf(),
      actions: fakeHost().actions,
      log: (e) => void logs.push(e),
      load: async () => mod,
      chats: () => ["a"],
    }))!
    await sb.chat("a", true)
    await sb.republish()
    assert.deepEqual(logs, ["sb_chat_failed", "sb_chat_failed"])
    assert.equal(f.published.length, 0)
  })

  it("keeps the client.view lines for /oob status and the sidebar", async () => {
    const { mod } = fakeModule()
    const sb = (await startSb({
      cfg: cfgOf(),
      actions: fakeHost().actions,
      log: noop,
      load: async () => mod,
    }))!
    assert.deepEqual(sb.lines(), ["bridge: ok", "away: no"])
  })

  it("refuses to start when the module cannot be loaded, never falling back to direct", async () => {
    await assert.rejects(
      startSb({
        cfg: cfgOf(),
        actions: fakeHost().actions,
        log: noop,
        load: async () => {
          throw new Error("no module")
        },
      }),
    )
  })
})

describe("the views", () => {
  const sb = ["bridge: ok", "away: no", "telegram: on"]
  const state = {
    now: 0,
    mode: "auto",
    pending: [],
    delivery: "queue",
    chatCapable: false,
    channel: "all",
    bridge: { online: true, pid: 1, stuck: [], sb },
  } as unknown as SidebarState

  it("shows the transport lines in the sidebar", () => {
    const row = sidebarRows(state).find((r) => r.id === "transport")
    assert.equal(row?.value, "bridge: ok · away: no · telegram: on")
  })

  it("shows them in /oob status", () => {
    const lines = instanceLines({
      pilot: {
        instance: () => ({
          online: true,
          owner: { pid: 1, startedAt: Date.now(), version: "x" },
          sessions: [],
          stuck: [],
          sb,
        }),
      },
    } as never)
    assert.ok(lines.includes("Transport: bridge: ok"), lines.join("\n"))
    assert.ok(lines.includes("Transport: telegram: on"))
  })
})

const running: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of running.splice(0)) await stop().catch(() => {})
})

describe("the server under sb", () => {
  it("starts no connector, loads the module and publishes what a session asks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-sb-"))
    const mod = join(dir, "bridge.mjs")
    await writeFile(
      mod,
      `const g = (globalThis.__sbFake ??= { published: [], readers: [] })
export const socketCore = (e) => e
export const startBridgeClient = (s, d) => { d.core(); return { publish: async (t, x) => void g.published.push([t, x]), answered: async () => {}, view: async () => ["bridge: ok"], stop: async () => {} } }
export class BridgeReader { constructor(c) { g.readers.push(c) } stop = async () => {} }
`,
    )
    const cfg = join(dir, "c.jsonc")
    await writeFile(
      cfg,
      JSON.stringify({
        channels: {
          ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
        },
        transport: "sb",
        sb: { module: mod, socketDir: dir },
      }),
    )
    const server = fakeServer()
    const keys = ["OPENCODE_OOB_BRIDGE_CONFIG", "OPENCODE_OOB_BRIDGE_DATA"]
    const prev = keys.map((k) => process.env[k])
    process.env[keys[0]] = cfg
    process.env[keys[1]] = dir
    try {
      const stop = await startServer(server.ctx, { service: noService })
      running.push(stop!)
    } finally {
      keys.forEach((k, i) => {
        if (prev[i] === undefined) delete process.env[k]
        else process.env[k] = prev[i]
      })
    }
    const snap = (
      (await server.call({
        method: "status",
        input: { tui: "t", inputAt: Date.now() },
      })) as { output: Snapshot }
    ).output
    assert.deepEqual(snap.channels, [])
    assert.deepEqual(snap.sb, ["bridge: ok"])

    server.emit("form.created", form().data)
    const g = (
      globalThis as {
        __sbFake?: { published: unknown[][]; readers: unknown[] }
      }
    ).__sbFake!
    // the condition, not a number of turns: under load the publish takes more
    while (g.published.length === 0) await new Promise((r) => setImmediate(r))
    assert.equal(g.published[0]?.[0], "local.opencode.question.asked")
    // the session's own, and the one for commands that act on no session
    assert.deepEqual(
      (g.readers as Array<{ session: string }>).map((r) => r.session).sort(),
      ["link", "root"],
    )
  })

  it("is inactive for direct: the module is never loaded for chat on or off, or a deleted session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-sb-"))
    const mod = join(dir, "bridge.mjs")
    await writeFile(mod, "globalThis.__sbDirect = true\n")
    await writeFile(
      join(dir, "settings.json"),
      JSON.stringify({ sessions: { root: { chat: true } } }),
    )
    const cfg = join(dir, "c.jsonc")
    await writeFile(
      cfg,
      JSON.stringify({
        channels: {
          ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
        },
        transport: "direct",
        sb: { module: mod, socketDir: dir },
      }),
    )
    const server = fakeServer()
    const keys = ["OPENCODE_OOB_BRIDGE_CONFIG", "OPENCODE_OOB_BRIDGE_DATA"]
    const prev = keys.map((k) => process.env[k])
    process.env[keys[0]] = cfg
    process.env[keys[1]] = dir
    try {
      const stop = await startServer(server.ctx, { service: noService })
      running.push(stop!)
    } finally {
      keys.forEach((k, i) => {
        if (prev[i] === undefined) delete process.env[k]
        else process.env[k] = prev[i]
      })
    }
    server.emit("form.created", form().data)
    await server.call({
      method: "op",
      input: { op: "chat", args: { root: "root", on: false } },
    })
    server.emit("session.deleted", { sessionID: "root" })
    for (let i = 0; i < 100; i++) await new Promise((r) => setImmediate(r))
    assert.equal((globalThis as { __sbDirect?: boolean }).__sbDirect, undefined)
  })

  it("publishes the chat flag of a session restored with chat on at start", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-sb-"))
    const mod = join(dir, "bridge.mjs")
    await writeFile(
      mod,
      `const g = (globalThis.__sbChat = { published: [] })
export const socketCore = (e) => e
export const startBridgeClient = (s, d) => { d.core(); return { publish: async (t, x) => void g.published.push([t, x]), answered: async () => {}, view: async () => [], stop: async () => {} } }
export class BridgeReader { constructor(c) {} stop = async () => {} }
`,
    )
    await writeFile(
      join(dir, "settings.json"),
      JSON.stringify({ sessions: { root: { chat: true } } }),
    )
    const cfg = join(dir, "c.jsonc")
    await writeFile(
      cfg,
      JSON.stringify({
        channels: {
          ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
        },
        transport: "sb",
        sb: { module: mod, socketDir: dir },
      }),
    )
    const server = fakeServer()
    const keys = ["OPENCODE_OOB_BRIDGE_CONFIG", "OPENCODE_OOB_BRIDGE_DATA"]
    const prev = keys.map((k) => process.env[k])
    process.env[keys[0]] = cfg
    process.env[keys[1]] = dir
    try {
      const stop = await startServer(server.ctx, { service: noService })
      running.push(stop!)
    } finally {
      keys.forEach((k, i) => {
        if (prev[i] === undefined) delete process.env[k]
        else process.env[k] = prev[i]
      })
    }
    const g = (globalThis as { __sbChat?: { published: unknown[][] } })
      .__sbChat!
    assert.deepEqual(g.published, [
      ["local.opencode.session.chat", { session: "root", on: true }],
    ])
  })
})
