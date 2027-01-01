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
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it, mock, type TestContext } from "node:test"

import { type BridgeEvent, type Host } from "./bridge.ts"
import { Actions } from "./core/actions.ts"
import { sniff } from "./connectors/telegram-media.ts"
import { parseConfig, type Config } from "./config.ts"
import { fakeServer, noService } from "./fake-server.test-util.ts"
import { instanceLines } from "./menu.ts"
import { HIDDEN, WHOLE } from "./permission-cases.test-util.ts"
import { sidebarRows, type SidebarState } from "./sidebar.ts"
import { startServer } from "./server.ts"
import {
  mapEvent,
  PERMISSION_HOLD_MS,
  sbHost,
  startSb,
  STOP_FLUSH_MS,
  type Open,
  type Sb,
  type SbModule,
} from "./sb.ts"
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
  flushed?: () => Promise<void>
  published: unknown[][]
  answered: unknown[][]
  readers: Array<Record<string, any>>
  cores: unknown[]
  stopped: number
  /** What a reader waits for when it stops. */
  busy?: Promise<void>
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
        flushed: async () => f.flushed?.(),
        stop: async () => void f.stopped++,
      }
    },
    BridgeReader: class {
      constructor(c: Record<string, any>) {
        f.readers.push(c)
      }
      stop = async () => {
        await f.busy
        f.stopped++
      }
    },
  } as unknown as SbModule
  return { mod, f }
}

const cfgOf = (more: object = {}) =>
  parseConfig({ ...CH, transport: "sb", sb: SB, ...more }) as Config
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
      cfg: cfgOf({ permissions: { remote: "once" } }),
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

/** The rules of the core's contract for the two prompt events, enough to refuse what it would refuse. */
function assertFits(type: string, data: Record<string, any>) {
  const str = (v: unknown, max: number, what: string) =>
    assert.ok(
      typeof v === "string" && v.length > 0 && [...v].length <= max,
      `${what}: 1 to ${max} characters`,
    )
  const list = (v: unknown, max: number, len: number, what: string) => {
    assert.ok(Array.isArray(v) && v.length <= max, `${what}: at most ${max}`)
    for (const x of v) str(x, len, what)
  }
  const only = (o: object, keys: string[]) =>
    assert.deepEqual(
      Object.keys(o).filter((k) => !keys.includes(k)),
      [],
    )
  str(data.session, 128, "session")
  if (type === "local.opencode.session.notice")
    return str(data.text, 4000, "text")
  str(data.id, 128, "id")
  const w = data.if_whole
  if (type === "local.opencode.question.asked") {
    only(data, [
      "session",
      "id",
      "title",
      "text",
      "options",
      "multiple",
      "free_text",
      "if_whole",
    ])
    str(data.text, 4000, "text")
    if ("title" in data) str(data.title, 200, "title")
    if (!w) return
    only(w, ["options", "free_text", "long_answer"])
    if ("long_answer" in w)
      assert.deepEqual([w.long_answer, w.free_text], [true, true])
    assert.ok(Object.keys(w).length > 0)
    if ("options" in w) {
      list(w.options, 12, 200, "if_whole.options")
      assert.ok(w.options.length > 0)
    }
    if ("free_text" in w) assert.equal(typeof w.free_text, "boolean")
    return
  }
  assert.equal(type, "local.opencode.permission.asked")
  only(data, ["session", "id", "action", "resources", "choices", "if_whole"])
  str(data.action, 200, "action")
  list(data.resources, 20, 300, "resources")
  assert.deepEqual(data.choices, ["reject"])
  if (!w) return
  only(w, ["choices", "patterns"])
  assert.ok([1, 2].includes(w.choices.length))
  assert.equal(new Set(w.choices).size, w.choices.length)
  for (const c of w.choices) assert.ok(["once", "always"].includes(c))
  if ("patterns" in w) {
    list(w.patterns, 20, 300, "patterns")
    assert.ok(w.patterns.length > 0)
  }
}

describe("answers of what the chat showed whole", () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const d of dirs.splice(0))
      await rm(d, { recursive: true, force: true })
  })
  const NOTE = "⚠ Answer at the Mac: "
  const SECRET = "ghp_" + "a1B2".repeat(9)

  type Over = {
    remote?: "off" | "once" | "all"
    state?: () => Promise<unknown>
    /** The longest answer the module takes, as a newer one says it. */
    module?: number
    dir?: string
    chats?: () => string[]
    excluded?: (s: string, asked?: boolean) => Promise<boolean>
    gate?: (action: string, choice: "once" | "always") => boolean
    canReply?: () => Promise<boolean>
  }
  async function rig(o: Over = {}) {
    const { actions, calls } = fakeHost()
    const { mod, f } = fakeModule()
    const state = o.state ?? (async () => ({ features: ["if_whole"] }))
    Object.assign(mod, {
      socketCore: () => ({ state }),
      LONG_ANSWER: o.module,
    })
    const cfg = parseConfig({
      ...CH,
      transport: "sb",
      sb: SB,
      permissions: { remote: o.remote ?? "once" },
    }) as Config
    const sb = (await startSb({
      cfg,
      actions,
      log: noop,
      dir: o.dir,
      chats: o.chats ?? (() => ["root"]),
      excluded: o.excluded,
      gate: o.gate,
      canReply: o.canReply,
      load: async () => mod,
    }))!
    const sent = (id: string) => {
      const [type, data] = (f.published.find(
        ([t, x]) => String(t).endsWith(".asked") && (x as any).id === id,
      ) ??
        f.published.findLast(
          ([t]) => t === "local.opencode.session.notice",
        )) as [string, Record<string, any>]
      assertFits(type, data)
      return data
    }
    return {
      sb,
      f,
      calls,
      notices: () =>
        f.published
          .filter(([t]) => t === "local.opencode.session.notice")
          .map(([, x]) => (x as { text: string }).text),
      async question(id: string, field: object = {}, more: object[] = []) {
        const e = form(id) as any
        Object.assign(e.data.form.fields[0], field)
        e.data.form.fields.push(...more)
        await sb.onEvent(e, "root")
        return sent(id)
      },
      async permission(id: string, data: object = {}) {
        // its notice waits
        if (o.remote === "off") mock.timers.enable({ apis: ["setTimeout"] })
        await sb.onEvent(
          {
            type: "permission.asked",
            data: {
              id,
              sessionID: "child",
              action: "websearch",
              resources: ["ls"],
              metadata: "action" in data ? undefined : { query: "ls" },
              ...data,
            },
          },
          "root",
        )
        if (o.remote === "off") {
          mock.timers.tick(PERMISSION_HOLD_MS)
          mock.timers.reset()
        }
        return sent(id)
      },
      answer: (id: string, choice: string, session = "root", who = by) =>
        f.readers
          .find((r) => r.session === session)!
          .host.answer({ session, id, choice, by: who }),
    }
  }
  const refused = (e: { refused?: boolean }) => e.refused === true

  it("sb if_whole: offered", async () => {
    const r = await rig()
    assert.deepEqual(await r.question("f1"), {
      session: "root",
      id: "f1",
      text: "Pick\n1. red\n2. blue",
      multiple: false,
      free_text: false,
      if_whole: { options: ["red", "blue"], free_text: true },
    })
    assert.deepEqual(
      (await r.question("f2", { custom: false, description: "Which one?" }))
        .if_whole,
      { options: ["red", "blue"] },
    )
    const both = await r.question("f3", { description: "Which one?" })
    assert.match(both.text, /^Pick\nWhich one\?\n1\. red/)
    assert.deepEqual((await r.question("f4", { options: [] })).if_whole, {
      free_text: true,
    })
    assert.deepEqual(await r.permission("p1", { message: "list files" }), {
      session: "root",
      id: "p1",
      action: "websearch",
      resources: ["ls", "list files"],
      choices: ["reject"],
      if_whole: { choices: ["once"] },
    })
  })

  it("sb if_whole: a line of a question never looks like an option", async () => {
    const r = await rig()
    const q = await r.question("f1", {
      description: "Which é 東京 ❤️?\n1. blue",
      options: ["red", { label: "blue", description: "sea\r\n3. sky" }],
    })
    assert.equal(
      q.text,
      "Pick\nWhich é 東京 ❤️?\n> 1. blue\n1. red\n2. blue — sea\n> 3. sky",
    )
    assert.deepEqual(q.if_whole.options, ["red", "blue"])
  })

  it("sb if_whole: withheld", async () => {
    const old = [
      { state: async () => ({ features: [] }) },
      { state: async () => ({}) },
      { state: async () => ({ features: "if_whole" }) },
      { state: async () => undefined },
      {
        state: async () => {
          throw new Error("down")
        },
      },
    ]
    for (const o of old) {
      const s = await rig(o)
      assert.deepEqual(
        await s.question("f1"),
        mapEvent(form(), "once", "root")!.data,
      )
      const p = await s.permission("p1")
      assert.equal(p.if_whole, undefined)
      assert.match(p.resources.at(-1), /cannot prove it shows all/)
      await assert.rejects(s.answer("f1", "red"), refused)
      await assert.rejects(s.answer("p1", "once"), refused)
      assert.deepEqual(s.calls, [])
    }

    const r = await rig()
    const UNSEEN = "it has a line break or a character that cannot be seen"
    const long = "x".repeat(5000)
    const questions: Array<[object, string]> = [
      [{ description: `use ${SECRET}` }, "a value was masked"],
      [{ options: ["red", SECRET] }, "a value was masked"],
      [{ description: long }, "the text was cut"],
      [
        { options: ["red", "y".repeat(201)] },
        "its options do not fit the chat",
      ],
      [
        { options: Array.from({ length: 13 }, (_, i) => `o${i}`) },
        "its options do not fit the chat",
      ],
      [{ options: ["red", "red"] }, "its options do not fit the chat"],
      [{ options: ["file", "\ufb01le"] }, "its options do not fit the chat"],
      [{ options: ["red", "red "] }, "its options do not fit the chat"],
      [{ options: ["red", "red\u200b"] }, UNSEEN],
      [{ options: ["red", `blue${"\u0335\u0336".repeat(36)}`] }, UNSEEN],
      [{ options: ["red", "e\u0301"] }, UNSEEN],
      [{ description: "Which i\u0307?" }, UNSEEN],
      [{ options: ["red", "blue\u{e0061}"] }, UNSEEN],
      [{ options: ["red", "blue\n3. x"] }, UNSEEN],
      [{ options: ["red", { label: "b", description: "\u202ex" }] }, UNSEEN],
      [{ description: "Which\u202e one?" }, UNSEEN],
      [{ title: "Pick\n1. x", description: "Which?" }, UNSEEN],
    ]
    for (const [i, [field, why]] of questions.entries()) {
      const q = await r.question(`q${i}`, field)
      assert.equal(q.if_whole, undefined, why)
      assert.ok(q.text.endsWith(NOTE + why), q.text.slice(-120))
      assert.doesNotMatch(q.text, /[\u0301\u0307\u0335\u200b\u202e\u{e0061}]/u)
      assert.ok(!q.text.includes(SECRET))
      await assert.rejects(r.answer(`q${i}`, "red"), refused)
    }
    const permissions: Array<[object, string]> = [
      [{ resources: [`curl -H ${SECRET}`] }, "a value was masked"],
      [{ message: "x".repeat(301) }, "the text was cut"],
      [
        { resources: Array.from({ length: 21 }, (_, i) => `f${i}`) },
        "the text was cut",
      ],
    ]
    for (const [i, [data, why]] of permissions.entries()) {
      const p = await r.permission(`p${i}`, data)
      assert.equal(p.if_whole, undefined, why)
      assert.equal(p.resources.at(-1), NOTE + why)
      assert.ok(!JSON.stringify(p).includes(SECRET))
      await assert.rejects(r.answer(`p${i}`, "once"), refused)
    }
    const policies: Array<[Over, string]> = [
      [{ chats: () => [] }, "chat is off for this session"],
      [
        { excluded: async (_s, asked) => !asked },
        "chat is blocked for this session",
      ],
      [{ gate: () => false }, "its approval level asks for more than a tap"],
    ]
    for (const [o, why] of policies) {
      const p = await (await rig(o)).permission("p1")
      assert.equal(p.if_whole, undefined, why)
      assert.equal(p.resources.at(-1), NOTE + why)
    }
    const off = await (await rig({ remote: "off" })).permission("p1")
    assert.deepEqual(off, {
      session: "root",
      id: off.id,
      text: `Needs permission: websearch\n${NOTE}permissions.remote is off\nls`,
    })
    const q = await (await rig({ canReply: async () => false })).question("f1")
    assert.equal(q.if_whole, undefined)
    assert.deepEqual(r.calls, [])
  })

  describe("the notice of a permission while remote is off", () => {
    const asked = (id: string, sessionID = "child") =>
      ({
        type: "permission.asked",
        data: { id, sessionID, action: "shell", resources: ["ls"] },
      }) as Parameters<Sb["onEvent"]>[0]
    const replied = (id: string) =>
      ({
        type: "permission.replied",
        data: { sessionID: "child", requestID: id, reply: "once" },
      }) as Parameters<Sb["onEvent"]>[0]
    const setup = async (t: TestContext) => {
      const r = await rig({ remote: "off" })
      t.mock.timers.enable({ apis: ["setTimeout"] })
      return { ...r, pass: (ms: number) => t.mock.timers.tick(ms) }
    }

    it("is not sent when OpenCode approves the request by itself", async (t) => {
      const r = await setup(t)
      await r.sb.onEvent(asked("p1"), "root")
      r.pass(45)
      await r.sb.onEvent(replied("p1"), "root")
      r.pass(60_000)
      await r.sb.stop()
      assert.deepEqual(r.notices(), [])
      assert.deepEqual(r.calls, [], "nothing answered it")
    })

    it("is not sent when the reply comes while the request is still looked at", async (t) => {
      const r = await setup(t)
      await Promise.all([
        r.sb.onEvent(asked("p1"), "root"),
        r.sb.onEvent(replied("p1"), "root"),
      ])
      r.pass(60_000)
      assert.deepEqual(r.notices(), [])
    })

    it("is sent once for a request that waits, whatever else is answered or ends", async (t) => {
      const r = await setup(t)
      await r.sb.onEvent(asked("p1"), "root")
      await r.sb.onEvent(asked("p2"), "root")
      await r.sb.onEvent(replied("p2"), "root")
      await r.sb.onEvent(
        {
          type: "session.execution.interrupted",
          data: { sessionID: "child" },
        } as Parameters<Sb["onEvent"]>[0],
        "root",
      )
      r.pass(PERMISSION_HOLD_MS - 1)
      assert.deepEqual(r.notices(), [])
      r.pass(1)
      assert.equal(r.notices().length, 1)
      assert.match(r.notices()[0], /^Needs permission: shell\n/)
      await r.sb.stop()
      assert.equal(r.notices().length, 1)
      assert.deepEqual(r.calls, [], "nothing answered it")
    })

    it("is sent before the bridge stops, when it stops within the hold", async (t) => {
      const r = await setup(t)
      await r.sb.onEvent(asked("p1"), "root")
      const late = r.sb.onEvent(asked("p2"), "root")
      await r.sb.stop()
      await late
      assert.equal(r.notices().length, 2)
      r.pass(60_000)
      assert.equal(r.notices().length, 2)
      assert.deepEqual(r.calls, [], "nothing answered it")
    })

    it("is sent before a reader that is still busy has stopped", async (t) => {
      const r = await setup(t)
      await r.sb.onEvent(asked("p1"), "root")
      let free = () => {}
      r.f.busy = new Promise<void>((done) => (free = done))
      const stop = r.sb.stop()
      await new Promise(setImmediate)
      const before = r.notices().length
      // asked while the reader is busy: told too
      await r.sb.onEvent(asked("p2"), "root")
      free()
      await stop
      assert.equal(before, 1, "told while the reader is busy")
      assert.equal(r.notices().length, 2)
    })

    it("waits at a stop until the notice is handed over, but not for ever", async (t) => {
      const r = await setup(t)
      let stopped = -1
      r.f.flushed = async () => void (stopped = r.f.stopped)
      await r.sb.onEvent(asked("p1"), "root")
      await r.sb.stop()
      assert.equal(stopped, 0, "flushed before anything is stopped")
      t.mock.timers.reset()

      const down = await setup(t)
      down.f.flushed = () => new Promise<void>(() => {})
      await down.sb.onEvent(asked("p1"), "root")
      const stop = down.sb.stop()
      while (!down.notices().length) await new Promise(setImmediate)
      down.pass(STOP_FLUSH_MS)
      await stop
      assert.equal(down.notices().length, 1)
    })

    it("is not sent for a session that is deleted: nobody can answer it", async (t) => {
      for (const id of ["child", "root"]) {
        const r = await setup(t)
        await r.sb.onEvent(asked("p1"), "root")
        await r.sb.deleted(id)
        r.pass(60_000)
        assert.deepEqual(r.notices(), [], id)
        t.mock.timers.reset()
      }
    })
  })

  it("sb if_whole: with chat off a question is answered, a permission only denied", async () => {
    const chats = () => []
    const r = await rig({ chats, remote: "all" })
    const q = await r.question("f1")
    assert.deepEqual(q.if_whole, { options: ["red", "blue"], free_text: true })
    assert.equal(q.text, "Pick\n1. red\n2. blue")
    await r.question("f2")
    await r.question("f3", { custom: false })
    assert.equal(await r.answer("f1", "blue"), "ok")
    assert.equal(await r.answer("f2", "my own"), "ok")
    const p = await r.permission("p1")
    assert.equal(p.if_whole, undefined)
    assert.equal(p.resources.at(-1), NOTE + "chat is off for this session")
    const taken = [
      ["replyForm", "root", "f1", { q: "blue" }],
      ["replyForm", "root", "f2", { q: "my own" }],
    ]
    for (const choice of ["once", "always"])
      await assert.rejects(r.answer("p1", choice), refused)
    await assert.rejects(r.answer("f3", "green"), refused, "not offered")
    await assert.rejects(
      r.answer("f3", "red", "root", "system:chat"),
      refused,
      "not the operator",
    )
    assert.deepEqual(r.calls, taken)
    assert.equal(await r.answer("p1", "reject"), "ok")
    assert.equal(r.calls.length, 3)

    for (const [field, why] of [
      [{ description: `use ${SECRET}` }, "a value was masked"],
      [{ description: "x".repeat(5000) }, "the text was cut"],
    ] as const) {
      const s = await rig({ chats })
      const hidden = await s.question("f1", field)
      assert.equal(hidden.if_whole, undefined)
      assert.ok(hidden.text.endsWith(NOTE + why))
      await assert.rejects(s.answer("f1", "red"), refused)
      assert.deepEqual(s.calls, [])
    }
    for (const o of [
      { excluded: async (_s: string, asked?: boolean) => !asked },
      { canReply: async () => false },
      { state: async () => ({ features: [] }) },
    ]) {
      const s = await rig({ chats, ...o })
      assert.equal((await s.question("f1")).if_whole, undefined)
      await assert.rejects(s.answer("f1", "red"), refused)
      assert.deepEqual(s.calls, [])
    }
    const out = await rig({ chats, excluded: async () => true })
    await assert.rejects(out.question("f1"), "nothing of it goes out")
    assert.deepEqual(out.f.published, [])
    const off = await rig({ chats, remote: "off" })
    await off.permission("p1")
    assert.equal(await off.answer("p1", "reject"), "gone")
    assert.deepEqual(off.calls, [])
  })

  it("sb if_whole: answer", async () => {
    let chats = ["root"]
    let denied = false
    let level = true
    const r = await rig({
      gate: () => level,
      chats: () => chats,
      excluded: async (_s, asked) => !asked && denied,
    })
    await r.question("f1")
    await r.question("f2")
    await r.question("f3", { custom: false })
    await r.permission("p1")
    await r.permission("p2")
    assert.equal(await r.answer("f1", "blue"), "ok")
    assert.equal(await r.answer("f2", "green"), "ok")
    assert.equal(await r.answer("p1", "once"), "ok")
    const taken = [
      ["replyForm", "root", "f1", { q: "blue" }],
      ["replyForm", "root", "f2", { q: "green" }],
      ["replyPermission", "child", "p1", "once"],
    ]
    assert.deepEqual(r.calls, taken)

    await assert.rejects(r.answer("f3", "green"), refused, "no typed answer")
    await assert.rejects(r.answer("p2", "always"), refused, "not offered")
    assert.deepEqual(r.notices(), [
      `${NOTE}this answer was not offered here`,
      `${NOTE}this answer was not offered here`,
    ])
    await assert.rejects(r.answer("p2", "once", "root", "system:chat"), refused)
    await r.sb.chat("other", true)
    await assert.rejects(r.answer("p2", "once", "other"), refused)
    chats = []
    await assert.rejects(r.answer("p2", "once"), refused, "chat went off")
    chats = ["root"]
    level = false
    await assert.rejects(r.answer("p2", "once"), refused, "its level went up")
    level = true
    denied = true
    await assert.rejects(r.answer("f3", "red"), refused, "chat.deny")
    assert.equal(await r.answer("unknown", "red"), "gone")
    assert.deepEqual(r.calls, taken)

    denied = false
    assert.equal(await r.answer("f3", "2"), "ok")
    assert.deepEqual(r.calls.at(-1), ["replyForm", "root", "f3", { q: "blue" }])
    chats = []
    assert.equal(await r.answer("p2", "reject"), "ok", "as without an offer")
  })

  it("sb if_whole: a message never answers", async () => {
    const r = await rig()
    await r.question("f1")
    await r.permission("p1")
    const host = r.f.readers[0].host
    for (const reply_to of ["f1", "p1", undefined])
      await host.message({
        session: "root",
        text: "red",
        by,
        files: [],
        mode: "queue",
        reply_to,
      })
    assert.deepEqual(
      r.calls.map(([name]) => name),
      ["prompt", "prompt", "prompt"],
    )
    assert.equal(await r.answer("f1", "red"), "ok", "still open")
  })

  it("sb if_whole: restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sb-whole-"))
    dirs.push(dir)
    const first = await rig({ dir, remote: "all" })
    await first.question("f1")
    await first.question("f2", { description: SECRET })
    await first.permission("p1")
    await first.permission("p2", { save: ["ls *"] })
    await first.sb.stop()
    const second = await rig({ dir, remote: "once" })
    assert.equal(await second.answer("f1", "blue"), "ok")
    assert.equal(await second.answer("p1", "once"), "ok")
    await assert.rejects(second.answer("f2", "blue"), refused)
    await assert.rejects(
      second.answer("p2", "always"),
      refused,
      "permissions.remote is once now",
    )
    assert.equal(second.calls.length, 2)
    await second.sb.stop()

    const file = join(dir, "sb-open.json")
    const kept = JSON.parse(await readFile(file, "utf8"))
    for (const [, e] of kept)
      e.open.offered = { session: "root", options: "blue", choices: "once" }
    await writeFile(file, JSON.stringify(kept))
    const third = await rig({ dir })
    await assert.rejects(third.answer("f1", "blue"), refused, "damaged offer")
    await assert.rejects(third.answer("p1", "once"), refused, "damaged offer")
    assert.deepEqual(third.calls, [])
    await third.sb.stop()
  })

  it("sb if_whole: edit is reject only", async () => {
    const r = await rig({ remote: "all" })
    const p = await r.permission("p1", {
      action: "edit",
      resources: ["a.ts"],
      save: ["*"],
    })
    assert.deepEqual(p.resources, ["a.ts", `${NOTE}the change is not shown`])
    assert.deepEqual([p.choices, p.if_whole], [["reject"], undefined])
    for (const c of ["once", "always"])
      await assert.rejects(r.answer("p1", c), refused)
    assert.deepEqual(r.calls, [])
    assert.equal(await r.answer("p1", "reject"), "ok")
    assert.deepEqual(r.calls, [["replyPermission", "child", "p1", "reject"]])
  })

  it("sb if_whole: always needs patterns and remote all", async () => {
    const save = ["git status *"]
    const offer = async (o: Over, data: object) =>
      (await (await rig(o)).permission("p1", data)).if_whole
    assert.deepEqual(await offer({ remote: "all" }, { save }), {
      choices: ["once", "always"],
      patterns: save,
    })
    const once = { choices: ["once"] }
    assert.deepEqual(await offer({ remote: "once" }, { save }), once)
    assert.deepEqual(await offer({ remote: "all" }, {}), once)
    assert.deepEqual(await offer({ remote: "all" }, { save: [] }), once)
    const gate = (_a: string, c: string) => c === "once"
    assert.deepEqual(await offer({ remote: "all", gate }, { save }), once)
    for (const bad of [SECRET, "x".repeat(301)])
      assert.equal(await offer({ remote: "all" }, { save: [bad] }), undefined)
    const r = await rig({ remote: "all" })
    await r.permission("p1", { save })
    assert.equal(await r.answer("p1", "always"), "ok")
    assert.deepEqual(r.calls, [["replyPermission", "child", "p1", "always"]])
  })

  it("sb if_whole: a tool's input", async () => {
    const r = await rig({ remote: "all" })
    for (const [i, [name, data, lines]] of WHOLE.entries()) {
      const p = await r.permission(`w${i}`, data)
      assert.deepEqual(
        p.resources,
        [...(data.resources as string[]), ...lines],
        name,
      )
      const patterns = data.save
      assert.deepEqual(
        p.if_whole,
        patterns
          ? { choices: ["once", "always"], patterns }
          : { choices: ["once"] },
        name,
      )
      assert.equal(await r.answer(`w${i}`, "once"), "ok", name)
    }
    r.calls.length = 0
    const long = { input: { a: "x".repeat(300) } }
    const many = Array.from({ length: 20 }, (_, i) => `f${i}`)
    const cut: typeof HIDDEN = [
      ["long", { resources: ["*"], metadata: long }, "the text was cut"],
      [
        "many",
        { resources: many, metadata: { input: {} } },
        "the text was cut",
      ],
    ]
    for (const [i, [name, data, why, seen]] of [...HIDDEN, ...cut].entries()) {
      const p = await r.permission(`h${i}`, data)
      assert.equal(p.if_whole, undefined, name)
      assert.equal(p.resources.at(-1), NOTE + why, name)
      const shown = [p.action, ...p.resources].join("\0")
      assert.ok(!seen || shown.includes(seen), `${name}: ${shown}`)
      assert.doesNotMatch(shown, /\n|\p{M}|[\u200b\u202e\u{e0061}]/u, name)
      assert.ok(!/aaaaaaaa|hunter22/.test(JSON.stringify(p)), name)
      for (const c of ["once", "always"])
        await assert.rejects(r.answer(`h${i}`, c), refused, name)
    }
    assert.deepEqual(r.calls, [])

    const old = await rig({ state: async () => ({ features: [] }) })
    const [, mcp] = WHOLE[0]
    assert.deepEqual((await old.permission("p1", mcp)).resources.slice(0, -1), [
      "*",
    ])
  })

  it("sb if_whole: an empty pattern gives no always", async () => {
    const r = await rig({ remote: "all" })
    const p = await r.permission("p1", { save: ["", "ls *"] })
    assert.deepEqual(p.if_whole, { choices: ["once"] })
    await assert.rejects(r.answer("p1", "always"), refused)
  })

  it("sb if_whole: a stored offer without its action or its check", async () => {
    for (const key of ["action", "checked"]) {
      const dir = await mkdtemp(join(tmpdir(), "sb-whole-"))
      dirs.push(dir)
      const first = await rig({ dir })
      await first.permission("p1")
      await first.sb.stop()
      const file = join(dir, "sb-open.json")
      const kept = JSON.parse(await readFile(file, "utf8"))
      delete kept[0][1].open.offered[key]
      await writeFile(file, JSON.stringify(kept))
      const second = await rig({ dir, gate: () => true })
      await assert.rejects(second.answer("p1", "once"), refused, key)
      assert.deepEqual(second.calls, [])
      assert.equal(await second.answer("p1", "reject"), "ok")
      await second.sb.stop()
    }
  })

  it("sb if_whole: chat goes off while chat.deny is looked up", async () => {
    let chats = ["root"]
    let off = false
    const r = await rig({
      chats: () => chats,
      excluded: async (_s, asked) => {
        if (off && !asked) chats = []
        return false
      },
    })
    await r.permission("p1")
    off = true
    await assert.rejects(r.answer("p1", "once"), refused)
    assert.deepEqual(r.calls, [])
  })

  it("sb if_whole: tier 3 alone allows nothing", async () => {
    const { permissions } = parseConfig({
      ...CH,
      permissions: { tier: 3 },
    }) as Config
    const r = await rig({ remote: permissions.remote })
    const p = await r.permission("p1", { save: ["*"] })
    assert.equal(p.if_whole, undefined)
    for (const c of ["once", "always", "reject"])
      assert.equal(await r.answer("p1", c), "gone")
    assert.deepEqual(r.calls, [])
  })

  it("sb if_whole: a field that cannot be shown or a long answer", async () => {
    const r = await rig()
    const why = NOTE + "it has a field this chat cannot show"
    for (const [id, field, extra] of [
      // a field the bridge cannot show
      ["f3", {}, [{ key: "n", type: "number", title: "How many" }]],
    ] as const) {
      const q = await r.question(id, field, [...extra])
      assert.equal(q.if_whole, undefined)
      assert.ok(q.text.endsWith(why), q.text)
      await assert.rejects(r.answer(id, "red"), refused)
    }
    await r.question("f4")
    await assert.rejects(r.answer("f4", "x".repeat(201)), refused)
    assert.equal(r.notices().at(-1), `${NOTE}it is over 200 characters`)
    assert.deepEqual(r.calls, [])
    assert.equal(await r.answer("f4", "x".repeat(200)), "ok")
  })

  const LONG = {
    state: async () => ({ features: ["if_whole", "long_answer"] }),
    module: 4096,
  }

  it("sb if_whole: a long answer", async () => {
    const r = await rig(LONG)
    const typed = "x".repeat(4096)
    assert.deepEqual((await r.question("f1")).if_whole, {
      options: ["red", "blue"],
      free_text: true,
      long_answer: true,
    })
    await assert.rejects(r.answer("f1", typed + "x"), refused)
    assert.equal(r.notices().at(-1), `${NOTE}it is over 4096 characters`)
    assert.equal(await r.answer("f1", typed), "ok")
    assert.deepEqual(r.calls, [["replyForm", "root", "f1", { q: typed }]])

    // each field of several
    await r.question("f2", {}, [
      { key: "q2", type: "string", title: "Why", custom: true, options: [] },
    ])
    const id = () => (r.f.published.at(-1)![1] as { id: string }).id
    assert.equal(await r.answer(id(), typed), "ok")
    assert.equal(await r.answer(id(), typed), "ok")
    assert.deepEqual(r.calls.at(-1), [
      "replyForm",
      "root",
      "f2",
      { q: typed, q2: typed },
    ])

    // only where a typed answer is taken, and never for a permission
    assert.deepEqual((await r.question("f3", { custom: false })).if_whole, {
      options: ["red", "blue"],
    })
    await assert.rejects(r.answer("f3", "x".repeat(201)), refused)
    assert.equal(r.notices().at(-1), `${NOTE}it is over 200 characters`)
    await r.permission("p1")
    await assert.rejects(r.answer("p1", "x".repeat(201)), refused)
    assert.equal(r.calls.length, 2)
  })

  it("sb if_whole: a long answer, an older core", async () => {
    for (const o of [
      { ...LONG, state: undefined },
      { ...LONG, module: undefined },
    ]) {
      const r = await rig(o)
      assert.deepEqual((await r.question("f1")).if_whole, {
        options: ["red", "blue"],
        free_text: true,
      })
      await assert.rejects(r.answer("f1", "x".repeat(201)), refused)
      assert.equal(r.notices().at(-1), `${NOTE}it is over 200 characters`)
      assert.deepEqual(r.calls, [])
    }
  })
})
