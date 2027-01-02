import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Bridge, type BridgeEvent, type Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import type { Connector } from "./connectors/types.ts"
import { Refused } from "./core/actions.ts"
import { PendingStore, type Pending } from "./pending.ts"
import { Router } from "./routing.ts"
import { startSb, type SbHost, type SbModule } from "./sb.ts"
import { sleep } from "./util.ts"

type Reply = {
  session?: string
  id: string
  command: string
  ok: boolean
  text: string
  options?: string[]
  free_text?: boolean
  place?: string
  edit_of?: string
}

async function rig(
  more: {
    agents?: number
    models?: number
    label?: string
    id?: string
    channels?: Connector[]
    chat?: Record<string, unknown>
    /** The `topics` settings of a Telegram channel. */
    topics?: Record<string, unknown>
    dir?: string
    now?: () => number
    messages?: Record<string, unknown>
    filesDir?: string
  } = {},
) {
  const cfg = parseConfig({
    chat: {
      deny: [{ agent: "^ops$" }],
      projects: { shop: { directory: "/w/shop" } },
      ...more.chat,
    },
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
      ...(more.topics && {
        telegram: { token: { env: "X" }, topics: more.topics },
      }),
    },
    transport: "sb",
    ...(more.messages && { messages: more.messages }),
    sb: {
      module: "/m.ts",
      socketDir: "/s",
      ...(more.filesDir && { filesDir: more.filesDir }),
    },
  }) as Config
  const state = {
    busy: false,
    agent: "build" as string | undefined,
    /** Whether the host answers for a session. */
    known: true,
    viewed: true,
    down: false,
    /** A core that does not know the place refuses an event that names one. */
    noPlace: false,
    /** Why the card refuses a tap. */
    cardRefuses: "",
    /** The one event the core does not take. */
    refuse: "",
    waiting: 1,
    agents: more.agents ?? 0,
    /** What the core says it carries. */
    features: [] as string[],
    /** OpenCode holds no question any more. */
    gone: false,
    /** What a prompt waits for before it is sent. */
    slow: undefined as Promise<void> | undefined,
  }
  const did: unknown[][] = []
  const note = (...a: unknown[]) => void did.push(a)
  const models = Array.from({ length: more.models ?? 2 }, (_, i) => ({
    ref: `p/m${i}`,
    name: `Model ${i}`,
    variants: ["high"],
  }))
  const host: Host = {
    session: async (id) =>
      state.known
        ? {
            id,
            agent: state.agent,
            directory: "/w/shop",
            title: "Fix",
            viewed: state.viewed,
          }
        : undefined,
    root: (id) => (id === "sub" ? "root" : id),
    replyForm: async (_session, id, answer) => note("form", id, answer),
    prompt: async (id, text, delivery) => {
      if (text === "boom") throw new Error("no")
      await state.slow
      note("prompt", id, text, delivery)
    },
    interrupt: async (id) => (note("interrupt", id), true),
    busy: () => state.busy,
    resume: async (id) => note("wake", id),
    requestState: async () => (state.gone ? "gone" : "open"),
    undo: async (id) => (note("undo", id), true),
    compact: async (id) => note("compact", id),
    rename: async (id, t) => note("rename", id, t),
    switchAgent: async (id, a) => note("agent", id, a),
    switchModel: async (id, m) => note("model", id, m.id),
    agents: async () => [
      { id: "build", label: more.label ?? "Build" },
      { id: more.id ?? "ops", label: "Ops" },
      ...Array.from({ length: state.agents }, (_, i) => ({
        id: `a${i}`,
        label: `Agent ${i}`,
      })),
    ],
    models: async () => models,
    createSession: async (o) => (note("create", o.directory), { id: "new" }),
  } as Host
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  router.set("root", true)
  const store = new PendingStore()
  const bridge = new Bridge(
    cfg,
    host,
    more.channels ?? [],
    store,
    router,
    more.now,
  )
  const open = new Set<string>()
  bridge.onOpenSessions(() => open)
  Object.assign(bridge, { resumeWatchMs: 300, resumePollMs: 5 })
  bridge.onWaiting(() => state.waiting)
  const logs: string[] = []
  const published: [string, Record<string, unknown>][] = []
  /** The ids of the events that asked for no sound. */
  const silent: unknown[] = []
  let chatHost!: SbHost
  /** The events that say a prompt was answered. */
  const answered: string[] = []
  const mod = {
    CARD_CLOSE: true,
    socketCore: () => ({ state: async () => ({ features: state.features }) }),
    startBridgeClient: () => ({
      publish: async (
        type: string,
        data: Record<string, unknown>,
        o?: { silent?: boolean },
      ) => {
        if (state.down || state.refuse === type.slice(15))
          throw new Error("core is down")
        if (state.noPlace && "place" in data) throw new Error("unknown field")
        published.push([type.slice(15), data])
        if (o?.silent) silent.push(data.id)
      },
      answered: async (_session: string, id: string) => {
        if (state.refuse === "question.answered")
          throw new Error("core is down")
        answered.push(id)
      },
      view: async () => [],
      stop: async () => {},
    }),
    BridgeReader: class {
      constructor(o: { host: SbHost }) {
        chatHost = o.host
      }
      async stop() {}
    },
  } as unknown as SbModule
  const sb = (await startSb({
    cfg,
    actions: bridge.actions,
    card: async (s, what) => {
      if (state.cardRefuses) throw new Refused(state.cardRefuses)
      note("card", s, what)
    },
    command: (m, ch) => bridge.sbCommand(m, ch),
    hold: (s, message, onto) => bridge.holdBehind(s, message, onto),
    release: (s, answered) => bridge.releaseHeld(s, answered),
    quiet: (kind) => bridge.quietFor(kind),
    busy: (s) => host.busy(s),
    delivery: (s) => bridge.delivery(s),
    chats: () => bridge.chatSessions(),
    log: (event) => void logs.push(event),
    load: async () => mod,
    excluded: (s, asked) => bridge.excluded(s, asked),
    schedule: () => () => {},
    dir: more.dir,
    now: more.now,
  }))!
  bridge.onChat((root) => void sb.chat(root, bridge.chatEnabled(root)))
  bridge.onTurn((t) => sb.turn(t))
  bridge.onStatus((s) => sb.status(s), sb.topics)
  bridge.onFiles(sb.files)
  bridge.onQuestions(sb.questions)
  bridge.start()
  await bridge.setChat("root", true)
  await sleep(5)
  const by = "operator:1"
  const replies = () =>
    published.filter(([t]) => t === "command.reply").map(([, d]) => d as Reply)
  const send = async (name: string, args = "", card?: boolean) => {
    const before = replies().length
    await chatHost.command({
      session: "root",
      name,
      args: args ? [args] : [],
      by,
      card,
    })
    return replies().slice(before).at(-1)
  }
  const tap = async (r: Reply, choice: string, session = "root") => {
    const before = replies().length
    const res = await chatHost.answer({ session, id: r.id, choice, by })
    return { res, reply: replies().slice(before).at(-1) }
  }
  const notices = () =>
    published
      .filter(([t]) => t === "session.notice")
      .map(([, d]) => String(d.text))
  const ev = (type: string, data: Record<string, unknown> = {}) =>
    bridge.onEvent({
      type,
      data: { sessionID: "root", ...data },
    } as unknown as BridgeEvent)
  return {
    bridge,
    sb,
    ev,
    router,
    topics: sb.topics,
    store,
    open,
    state,
    did,
    logs,
    published,
    answered,
    silent,
    notices,
    replies,
    send,
    tap,
    host: chatHost,
    by,
  }
}

const until = async (ok: () => boolean) => {
  const end = Date.now() + 5000
  while (!ok() && Date.now() < end) await sleep(5)
  assert.ok(ok(), "timed out")
}

describe("bridge: session notices under sb", () => {
  type State = { busy: boolean; waiting: number }
  const outcomes: [string, (s: State) => void, RegExp][] = [
    ["working", (s) => void (s.busy = true), /working again/],
    ["drained", (s) => void (s.waiting = 0), /took its waiting messages/],
    ["no_effect", () => {}, /nothing changed/],
  ]
  for (const [name, change, said] of outcomes)
    it(`says once what became of /resume: ${name}`, async () => {
      const r = await rig()
      assert.match((await r.send("resume"))!.text, /I will say whether/)
      change(r.state)
      await until(() => r.notices().length > 0)
      await sleep(80)
      assert.equal(r.notices().length, 1)
      assert.match(r.notices()[0]!, said)
    })

  it("says a stuck session, then that it resumed, each once", async () => {
    const r = await rig()
    assert.equal(
      await r.bridge.stalled("root", { pending: 2, minutes: 5 }),
      true,
    )
    await r.bridge.alertGone("root")
    await r.bridge.alertGone("root")
    assert.equal(r.replies().length, 1)
    assert.match(r.replies()[0]!.text, /2 messages .*Resume wakes it/)
    assert.equal(r.notices().length, 1)
    assert.match(r.notices()[0]!, /resumed on its own/)
  })

  it("says it while the operator is here too: the core decides away", async () => {
    const r = await rig()
    r.router.setAfk("off", Infinity)
    assert.equal(
      await r.bridge.stalled("root", { pending: 1, minutes: 5 }),
      true,
    )
    assert.equal(r.replies().length, 1)
  })

  it("says nothing of a session with chat off or turned off, nor that an unsaid alert is over", async () => {
    const r = await rig()
    const stalled = () => r.bridge.stalled("root", { pending: 1, minutes: 5 })
    await r.bridge.setChat("root", false)
    assert.equal(await stalled(), false)
    await r.bridge.setChat("root", true)
    await r.bridge.alertGone("root")
    await r.bridge.setChat("root", false)
    assert.equal((await r.bridge.resume("root")).ok, true)
    await sleep(400)
    await r.bridge.setChat("root", true)
    r.router.set("root", false)
    assert.equal(await stalled(), false)
    assert.deepEqual(r.notices(), [])
  })

  it("leaves a notice a channel took to that channel", async () => {
    const sent: string[] = []
    const ch = {
      id: "ntfy",
      type: "ntfy",
      enabled: true,
      capabilities: {},
      start: () => {},
      hint: () => "",
      send: async (p: { message: string }) => (sent.push(p.message), "m1"),
    } as unknown as Connector
    const r = await rig({ channels: [ch] })
    assert.equal(
      await r.bridge.stalled("root", { pending: 1, minutes: 5 }),
      true,
    )
    await r.bridge.alertGone("root")
    assert.equal(sent.filter((t) => /has waited/.test(t)).length, 1)
    assert.equal(sent.filter((t) => /on its own/.test(t)).length, 1)
    assert.deepEqual(r.notices(), [])
  })

  it("logs a notice the core did not take, and goes on", async () => {
    const r = await rig()
    r.state.down = true
    assert.equal(
      await r.bridge.stalled("root", { pending: 1, minutes: 5 }),
      false,
    )
    const failed = () =>
      r.logs.filter((l) => /^sb_(notice|reply)_failed$/.test(l)).length
    assert.equal(failed(), 1)
    await r.bridge.resume("root")
    await until(() => failed() === 2)
  })

  it("masks a secret, also one the length limit would cut", async () => {
    const r = await rig()
    const secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"
    await r.bridge.nightNote("root", "note", "see " + secret, false)
    const long = "x".repeat(984) + " " + secret
    await r.bridge.nightNote("root", "note", long, false)
    assert.equal(r.notices().length, 2)
    assert.equal(r.notices()[0], "see [redacted]")
    assert.doesNotMatch(r.notices()[1]!, /ghp_/)
  })
})

describe("bridge: a prompt typed at the Mac under sb", () => {
  type Rig = Awaited<ReturnType<typeof rig>>
  const typed = (r: Rig, text: string, sessionID = "root") =>
    r.ev("session.inbox.enqueued", {
      sessionID,
      inboxID: "i" + Math.random(),
      item: { type: "user", payload: { text } },
    })
  const lines = (r: Rig) =>
    r
      .notices()
      .filter((t) => t.startsWith("🖥 At this Mac · sender not proven: "))

  it("shows it in the session's topic, away or here", async () => {
    const r = await rig()
    await typed(r, "run the tests")
    r.router.setAfk("off", Infinity)
    await typed(r, "and the linter")
    assert.deepEqual(lines(r), [
      "🖥 At this Mac · sender not proven: run the tests",
      "🖥 At this Mac · sender not proven: and the linter",
    ])
  })

  it("does not echo a message from the link: sent, queued or with files", async () => {
    const r = await rig()
    const say = (text: string, mode: "queue" | "steer", files: unknown[]) =>
      r.host.message({
        session: "root",
        text,
        by: r.by,
        files: files as never,
        mode,
      })
    await say("idle", "steer", [])
    r.state.busy = true
    await say("waits", "queue", [])
    await say("look", "queue", [
      { ref: "file/in/a.png", name: "a.png", mime: "image/png", size: 1 },
    ])
    const sent = r.did.filter(([what]) => what === "prompt")
    assert.equal(sent.length, 3)
    for (const [, , text] of sent) await typed(r, String(text))
    assert.deepEqual(lines(r), [])
    // the same words typed later are the operator's own
    await typed(r, "idle")
    assert.equal(lines(r).length, 1)
  })

  it("redacts it, and masks a secret before a visible cut", async () => {
    const r = await rig()
    const secret = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"
    await typed(r, "x".repeat(484) + " " + secret + " " + "y".repeat(2000))
    const [long] = lines(r)
    assert.doesNotMatch(long!, /ghp_/)
    assert.match(long!, /…$/)
    assert.ok(long!.length <= 1000)
    await typed(r, "z".repeat(501))
    assert.equal(
      lines(r)[1],
      "🖥 At this Mac · sender not proven: " + "z".repeat(499) + "…",
    )
    await typed(r, "z".repeat(500))
    assert.equal(
      lines(r)[2],
      "🖥 At this Mac · sender not proven: " + "z".repeat(500),
    )
    const title = await rig({ chat: { redact: "title" } })
    await typed(title, "private words")
    assert.equal(lines(title).length, 1)
    assert.doesNotMatch(lines(title)[0]!, /private words/)
  })

  it("says nothing with chat off, turned off, remote-only, or of a sub-session", async () => {
    const r = await rig()
    await typed(r, "of a child", "sub")
    await r.bridge.setChat("root", false)
    await typed(r, "chat off")
    await r.bridge.setChat("root", true)
    r.router.set("root", false)
    await typed(r, "turned off")
    const remote = await rig({ chat: { mirror: "remote-only" } })
    await typed(remote, "not mirrored")
    assert.deepEqual([...lines(r), ...lines(remote)], [])
  })

  it("says nothing when chat is turned off while the host is asked", async () => {
    // here, not away: only the chat's outlet can take it
    const r = await rig()
    r.router.setAfk("off", Infinity)
    const excluded = r.bridge.excluded.bind(r.bridge)
    let off = false
    r.bridge.excluded = async (root, asked) => {
      const out = await excluded(root, asked)
      if (!off) {
        off = true
        await r.bridge.setChat("root", false)
      }
      return out
    }
    await typed(r, "too late")
    assert.equal(off, true)
    assert.deepEqual(lines(r), [])
  })
})

describe("bridge: chat.deny on a session whose chat is on already", () => {
  type Rig = Awaited<ReturnType<typeof rig>>
  const turn = async (r: Rig) => {
    await r.ev("session.execution.started")
    await r.ev("session.text.ended", {
      assistantMessageID: "m1",
      ordinal: 0,
      text: "the answer",
    })
    await r.ev("session.inbox.enqueued", {
      item: { type: "user", payload: { text: "typed here" } },
    })
    await r.bridge.stalled("root", { pending: 1, minutes: 5 })
    await r.ev("session.execution.succeeded")
    await sleep(50)
  }
  const types = (r: Rig, from: number) =>
    new Set(r.published.slice(from).map(([t]) => t))

  it("publishes nothing of it, still asks, and works again without the rule", async () => {
    const r = await rig()
    r.state.agent = "ops"
    r.bridge.restoreChat("root")
    const from = r.published.length
    await turn(r)
    const file = await r.bridge.sendFile("root", { path: "none.txt" })
    assert.match(file.ok ? "" : file.error, /chat\.deny/)
    assert.deepEqual([...types(r, from)], [])
    // the stored choice is not lost, and a typed command is refused as before
    assert.equal(r.bridge.chatEnabled("root"), true)
    assert.match((await r.send("compact"))!.text, /chat\.deny/)
    await r.sb.onEvent(
      {
        type: "form.created",
        data: {
          form: {
            id: "frm_1",
            sessionID: "root",
            metadata: { kind: "question" },
            fields: [{ key: "q", type: "string", title: "Pick" }],
          },
        },
      } as never,
      "root",
    )
    assert.ok(types(r, from).has("question.asked"))

    const free = await rig({ chat: { deny: [] } })
    free.state.agent = "ops"
    free.bridge.restoreChat("root")
    const start = free.published.length
    await turn(free)
    for (const t of ["turn.text", "session.notice"])
      assert.ok(types(free, start).has(t), t)
  })

  it("holds a session back while the host does not say what the rules read, and only then", async () => {
    const ask = (r: Rig, id: string) =>
      r.sb.onEvent(
        {
          type: "form.created",
          data: {
            form: {
              id,
              sessionID: "root",
              metadata: { kind: "question" },
              fields: [{ key: "q", type: "string", title: "Pick" }],
            },
          },
        } as never,
        "root",
      )
    for (const lost of [{ known: false }, { agent: undefined }]) {
      const r = await rig()
      Object.assign(r.state, lost)
      const from = r.published.length
      await turn(r)
      assert.deepEqual([...types(r, from)], [], JSON.stringify(lost))
      await ask(r, "frm_1")
      assert.ok(types(r, from).has("question.asked"))
      Object.assign(r.state, { known: true, agent: "build" })
      const back = r.published.length
      await turn(r)
      assert.ok(types(r, back).has("turn.text"), "back once it is known")

      const free = await rig({ chat: { deny: [] } })
      Object.assign(free.state, lost)
      const start = free.published.length
      await turn(free)
      assert.ok(types(free, start).has("turn.text"), "no rules, no change")
    }
    // a directory rule does not read the agent
    const dir = await rig({ chat: { deny: [{ directory: "/w/other" }] } })
    dir.state.agent = undefined
    const from = dir.published.length
    await turn(dir)
    assert.ok(types(dir, from).has("turn.text"))
  })

  it("turning chat on says when the rules cannot be checked", async () => {
    const r = await rig()
    await r.bridge.setChat("root", false)
    r.state.known = false
    const lost = await r.bridge.setChat("root", true)
    assert.equal(lost.ok, false)
    assert.match(lost.text, /chat\.deny cannot be checked\. Try again/)
    assert.equal(r.bridge.chatEnabled("root"), false)
    Object.assign(r.state, { known: true, agent: undefined })
    const unset = await r.bridge.setChat("root", true)
    assert.equal(unset.ok, true)
    assert.match(unset.text, /agent is not known yet/)
    r.state.agent = "build"
    assert.equal(
      (await r.bridge.setChat("root", true)).text,
      "Chat is on for this session.",
    )
  })

  it("follows the session's agent: silent on a denied one, back on another", async () => {
    const r = await rig()
    const texts = () => r.published.filter(([t]) => t === "turn.text").length
    await turn(r)
    const shown = texts()
    assert.ok(shown > 0)
    r.state.agent = "ops"
    await turn(r)
    assert.equal(texts(), shown)
    r.state.agent = "build"
    await turn(r)
    assert.ok(texts() > shown)
  })
})

describe("bridge: /trace under sb", () => {
  it("lists what came from the link and what was published, with outcomes and no text", async () => {
    const r = await rig()
    const say = (id: string) =>
      r.host.message({
        id,
        session: "root",
        text: "private words",
        by: r.by,
        files: [],
        mode: "queue",
      })
    await say("m1")
    r.state.down = true
    await say("m2")
    r.state.down = false
    await r.bridge.setChat("root", false)
    await assert.rejects(say("m3"))
    await r.bridge.setChat("root", true)
    const { text } = (await r.send("trace", "20"))!
    assert.match(text, /← text delivered/)
    assert.match(text, /← text refused \(chat_off\)/)
    assert.match(text, /← command in flight/)
    assert.match(text, /→ message\.receipt s:root sent/)
    assert.match(text, /→ message\.receipt s:root failed/)
    assert.doesNotMatch(text, /private words|core is down/)
  })

  it("leaves out the partial texts that went out, not the final or a failed one", async () => {
    const r = await rig()
    await r.host.message({
      session: "root",
      text: "hi",
      by: r.by,
      files: [],
      mode: "queue",
    })
    const part = (text: string, final: boolean) =>
      r.sb.turn({ session: "solo", turn: "t1", text, final })
    for (let i = 0; i < 30; i++) await part("part " + i, false)
    const trace = async () => (await r.send("trace", "20"))!.text
    const before = await trace()
    assert.match(before, /← text delivered/)
    assert.doesNotMatch(before, /s:solo/)
    await part("all of it", true)
    assert.match(await trace(), /→ turn\.text s:solo sent/)
    r.state.down = true
    await part("lost", false)
    r.state.down = false
    assert.match(await trace(), /→ turn\.text s:solo failed/)
  })
})

describe("bridge: sb commands go through the direct-mode guards", () => {
  it("interrupt asks before it stops, and refuses an idle session", async () => {
    const r = await rig()
    assert.match((await r.send("interrupt"))!.text, /idle/)
    r.state.busy = true
    const ask = (await r.send("interrupt"))!
    assert.deepEqual(ask.options, ["yes", "no"])
    assert.deepEqual(r.did, [])
    await r.tap(ask, "yes")
    assert.deepEqual(r.did, [["interrupt", "root"]])
  })

  it("undo refuses a busy session and asks on an idle one", async () => {
    const r = await rig()
    r.state.busy = true
    assert.equal((await r.send("undo"))!.ok, false)
    r.state.busy = false
    const ask = (await r.send("undo"))!
    assert.deepEqual(r.did, [])
    await r.tap(ask, "Undo")
    assert.deepEqual(r.did, [["undo", "root"]])
    // a menu answers once
    assert.equal((await r.tap(ask, "Undo")).res, "gone")
  })

  it("refuses typed commands with chat off, and keeps the card's stop", async () => {
    const r = await rig()
    await r.bridge.setChat("root", false)
    for (const name of ["stop", "compact", "undo", "interrupt", "qa"])
      assert.equal((await r.send(name))!.ok, false, name)
    assert.deepEqual(r.did, [])
    await r.send("stop", "", true)
    await r.send("diff", "", true)
    assert.deepEqual(r.did, [
      ["card", "root", "stop"],
      ["card", "root", "diff"],
    ])
    assert.equal((await r.send("diff"))!.ok, false)
  })

  it("injects nothing into a session whose chat is off", async () => {
    const r = await rig()
    const menu = (await r.send("undo"))!
    await r.tap(menu, "Undo")
    await r.bridge.setChat("root", false)
    r.did.length = 0
    const say = (more: { id?: string; by?: string; reply_to?: string }) =>
      r.host.message({
        session: "root",
        text: "do X",
        by: r.by,
        files: [],
        mode: "steer",
        ...more,
      })
    assert.match((await r.send("steer", "do X"))!.text, /Chat is off/)
    // final, so the reader neither tries again nor says it twice
    const final = { refused: true, reason: "chat_off" }
    await assert.rejects(say({ id: "m1" }), final)
    // a reply to a menu already used is a message
    await assert.rejects(say({ id: "m2", reply_to: menu.id }), final)
    assert.deepEqual(r.did, [])
    assert.deepEqual(
      r.published
        .filter(([t]) => t === "message.receipt")
        .map(([, d]) => [d.id, d.state]),
      [
        ["m1", "failed"],
        ["m2", "failed"],
      ],
    )
    // the core's word on a message the session sent
    await say({ by: "system:chat" })
    assert.deepEqual(r.did, [["prompt", "root", "do X", "steer"]])
  })

  it("steers the text in unchanged", async () => {
    const r = await rig()
    const text = "a b".repeat(300)
    await r.host.command({
      session: "root",
      name: "steer",
      args: [text.slice(0, 500), text.slice(500)],
      by: r.by,
    })
    assert.deepEqual(r.did, [["prompt", "root", text, "steer"]])
  })

  it("knows every command name the Telegram plugin sends", async () => {
    const r = await rig()
    for (const name of (
      "stop interrupt resume steer model agent variant effort status undo compact rename qa update new sessions " +
      "auto version night digest projects topics trace chat help"
    ).split(" "))
      assert.doesNotMatch((await r.send(name))!.text, /Unknown command/, name)
    assert.equal(r.bridge.chatEnabled("root"), true)
    // its name for "/chat off"
    assert.equal((await r.send("chat_off"))!.ok, true)
    assert.equal(r.bridge.chatEnabled("root"), false)
  })

  it("keeps a menu after a choice it did not offer", async () => {
    const r = await rig()
    const menu = (await r.send("undo"))!
    assert.equal((await r.tap(menu, "nope")).reply!.ok, false)
    assert.deepEqual(r.did, [])
    await r.tap(menu, "Undo")
    assert.deepEqual(r.did, [["undo", "root"]])
  })

  it("refuses a session chat.deny matches, typed or picked", async () => {
    const r = await rig()
    const ask = (await r.send("undo"))!
    r.state.agent = "ops"
    assert.equal((await r.send("compact"))!.ok, false)
    assert.equal((await r.tap(ask, "Undo")).reply!.ok, false)
    assert.deepEqual(r.did, [])
  })

  it("new, agent and model keep their guards", async () => {
    const r = await rig()
    for (const [name, args] of [
      ["agent", "ops"],
      ["model", "p/nope"],
      ["variant", "nope"],
      ["new", "elsewhere do it"],
    ] as const)
      await r.send(name, args)
    // /new is not a session command
    assert.deepEqual(r.did, [])
    const menu = (await r.send("agent"))!
    assert.equal((await r.tap(menu, "Ops")).reply!.ok, false)
    assert.deepEqual(r.did, [])
    await r.send("agent", "build")
    assert.deepEqual(r.did, [["agent", "root", "build"]])
  })

  it("asks before auto", async () => {
    const r = await rig()
    const ask = (await r.send("auto"))!
    assert.equal(r.bridge.watchOf("root").mode, "on")
    await r.tap(ask, ask.options![0]!)
    assert.equal(r.bridge.watchOf("root").mode, "auto")
  })

  it("puts a long list behind More, with no line to type", async () => {
    const r = await rig({ agents: 24 })
    const menu = (await r.send("agent"))!
    assert.equal(menu.options!.length, 12)
    assert.equal(menu.options!.at(-1), "More…")
    assert.doesNotMatch(menu.text, /Reply with|\/agent/)
    const second = (await r.tap(menu, "More…")).reply!
    assert.equal(second.text, menu.text)
    assert.equal(second.options!.length, 12)
    const last = (await r.tap(second, "More…")).reply!
    assert.ok(!last.options!.includes("More…"))
    assert.equal((await r.tap(last, "Agent 23")).reply!.ok, true)
    assert.deepEqual(r.did, [["agent", "root", "a23"]])
  })

  it("offers default, a few models and the rest at /new's model step", async () => {
    const r = await rig({ models: 12 })
    const step = async (
      of: Awaited<ReturnType<typeof r.send>>,
      label: string,
    ) => (await r.tap(of!, label, "link")).reply!
    await r.host.command({ session: "link", name: "new", args: [], by: r.by })
    const projects = r.published
      .filter(([t]) => t === "command.reply")
      .at(-1)![1] as NonNullable<Awaited<ReturnType<typeof r.send>>>
    const agents = await step(projects, projects.options![0]!)
    const first = await step(agents, agents.options![0]!)
    assert.deepEqual(first.options, [
      "default (OpenCode's own)",
      ...[0, 1, 2, 3, 4].map((i) => `Model ${i}`),
      "More…",
    ])
    assert.doesNotMatch(first.text, /Reply with|\/new/)
    const rest = await step(first, "More…")
    assert.deepEqual(
      rest.options,
      [5, 6, 7, 8, 9, 10, 11].map((i) => `Model ${i}`),
    )
    assert.match((await step(rest, "Model 11")).text, /prompt for shop/)
  })

  it("answers where the command was typed, each step of it, and sets no place of its own", async () => {
    const r = await rig({ agents: 12 })
    const all = () =>
      r.published
        .filter(([t]) => t === "command.reply")
        .map(([, d]) => d as Reply)
    const from = async (name: string, place?: unknown, session = "root") => {
      const more = { place } as { place?: "general" }
      const before = all().length
      await r.host.command({ session, name, args: [], by: r.by, ...more })
      assert.equal(all().length, before + 1, "one reply, not lost")
      return all().at(-1)!
    }
    const typed = (to: Reply, text: string, session = "root") =>
      r.host.message({
        session,
        text,
        reply_to: to.id,
        by: r.by,
        files: [],
        mode: "queue",
      })
    await typed(await from("agent", "general"), "a11")
    const undo = await from("undo", "general")
    // a command typed elsewhere meanwhile does not move the open menu
    assert.equal((await from("undo")).place, undefined)
    assert.equal((await r.tap(undo, "nope")).reply!.place, "general")
    assert.equal((await r.tap(undo, "Undo")).reply!.place, "general")
    // /new asks for the project, the agent, the model and the text
    r.state.agents = 0
    let step = await from("new", "general", "link")
    const steps = [step]
    while (step.options) {
      step = (await r.tap(step, step.options[0]!, "link")).reply!
      steps.push(step)
    }
    assert.ok(steps.length > 2, "more than one pick")
    await typed(step, "do it", "link")
    steps.push(all().at(-1)!)
    assert.deepEqual(r.did.at(-2), ["create", "/w/shop"])
    assert.deepEqual(new Set(steps.map((d) => d.place)), new Set(["general"]))
    assert.equal(all().filter((d) => d.place !== "general").length, 1)
    for (const place of ["topic", "", 1, null, undefined])
      assert.ok(!("place" in (await from("undo", place))), String(place))
    const others = r.published.filter(([t]) => t !== "command.reply")
    assert.ok(others.length > 0)
    assert.ok(others.every(([, d]) => !("place" in d)))
  })

  it("answers a refused command where it was typed", async () => {
    const r = await rig()
    const refused = async (
      name: string,
      more: { args?: string[]; card?: boolean } = {},
    ) => {
      for (const place of ["general", undefined]) {
        const from = r.published.length
        const c = { session: "root", name, args: [], by: r.by, ...more }
        await r.host.command({ ...c, ...(place && { place }) })
        const sent = r.published.slice(from)
        assert.deepEqual(
          sent.map(([t, d]) => [t, d.session, d.ok, d.place]),
          [["command.reply", "root", false, place]],
          name,
        )
      }
    }
    await refused("frobnicate")
    await refused("rename", { args: ["x".repeat(4001)] })
    r.state.cardRefuses = "no way to send it"
    await refused("diff", { card: true })
    r.state.agent = "ops"
    await refused("compact")
    assert.deepEqual(r.did, [])
  })

  it("loses no reply to a core that does not know the place", async () => {
    const r = await rig({ agents: 12 })
    r.state.noPlace = true
    const typed = (session: string, text: string, reply_to?: string) =>
      r.host.message({
        session,
        text,
        reply_to,
        by: r.by,
        files: [],
        mode: "queue",
      })
    const replies = () => r.published.filter(([t]) => t === "command.reply")
    const undo = (await r.send("undo"))!
    assert.ok((await r.tap(undo, "Undo")).reply!.ok)
    const ask = (await r.send("agent"))!
    assert.ok(ask.free_text)
    await typed("root", "a11", ask.id)
    await r.send("frobnicate")
    await typed("link", "hello")
    assert.equal(replies().length, 6)
    assert.ok(replies().every(([, d]) => !("place" in d)))
    assert.ok(!r.logs.includes("sb_reply_failed"))
  })

  it("ignores a field it does not know in a command, a message or an answer", async () => {
    const r = await rig()
    const more = { by: r.by, later: { a: 1 } }
    await r.host.command({ session: "root", name: "undo", args: [], ...more })
    const menu = r.published.at(-1)![1] as Reply
    const id = menu.id
    await r.host.answer({ session: "root", id, choice: "Undo", ...more })
    await r.host.message({
      session: "root",
      text: "hi",
      files: [],
      mode: "queue",
      ...more,
    })
    assert.deepEqual(
      r.did.map(([what]) => what),
      ["undo", "prompt"],
    )
    assert.doesNotMatch(JSON.stringify(r.published), /later/)
  })

  it("answers an unknown or uncarried command, and joins the pieces", async () => {
    const r = await rig()
    assert.match((await r.send("frobnicate"))!.text, /Unknown command/)
    assert.equal((await r.send("station"))!.ok, false)
    await r.host.command({
      session: "root",
      name: "rename",
      args: ["a long ", "title"],
      by: r.by,
    })
    assert.deepEqual(r.did, [["rename", "root", "a long title"]])
  })

  it("says what became of the operator's message", async () => {
    const r = await rig()
    const say = (id: string, text: string, mode: "queue" | "steer") =>
      r.host.message({ id, session: "root", text, by: r.by, files: [], mode })
    await say("m1", "hi", "queue")
    r.state.busy = true
    await say("m2", "hi", "queue")
    await say("m3", "hi", "steer")
    await assert.rejects(say("m4", "boom", "steer"))
    assert.deepEqual(
      r.published
        .filter(([t]) => t === "message.receipt")
        .map(([, d]) => [d.id, d.state]),
      [
        ["m1", "sent"],
        ["m2", "queued"],
        ["m3", "steered"],
        ["m4", "failed"],
      ],
    )
  })

  it("steers into a running turn when the session's delivery says so", async () => {
    const r = await rig({ chat: { delivery: "steer" } })
    const say = (id: string, by = r.by) =>
      r.host.message({
        id,
        session: "root",
        text: id,
        by,
        files: [],
        mode: "queue",
      })
    await say("idle")
    r.state.busy = true
    await say("busy")
    await say("note", "system:chat")
    r.bridge.setDelivery("root", "queue")
    await say("own")
    assert.deepEqual(
      r.did.filter(([what]) => what === "prompt"),
      [
        ["prompt", "root", "idle", "queue"],
        ["prompt", "root", "busy", "steer"],
        ["prompt", "root", "note", "queue"],
        ["prompt", "root", "own", "queue"],
      ],
    )
    assert.deepEqual(
      r.published
        .filter(([t]) => t === "message.receipt")
        .map(([, d]) => d.state),
      ["sent", "steered", "queued", "queued"],
    )
  })

  it("takes a typed follow-up as the answer to /new", async () => {
    const r = await rig()
    let ask = (await r.send("frobnicate"))!
    const before = r.published.length
    const run = (name: string, args: string[]) =>
      r.host.command({ session: "", name, args, by: r.by })
    const last = () => r.published.at(-1)![1] as unknown as Reply
    await run("new", ["shop"])
    assert.ok(r.published.length > before)
    ask = last()
    await r.tap(ask, ask.options![0]!, "")
    ask = last()
    await r.tap(ask, ask.options![0]!, "")
    ask = last()
    assert.equal(ask.free_text, true)
    assert.equal(ask.session, undefined)
    await r.host.message({
      session: "",
      text: "fix the bug",
      reply_to: ask.id,
      by: r.by,
      files: [],
      mode: "queue",
    })
    assert.deepEqual(r.did, [
      ["create", "/w/shop"],
      ["prompt", "new", "fix the bug", "queue"],
    ])
    assert.match(last().text, /Started shop/)
    assert.doesNotMatch(last().text, /\{topic/)
  })

  it("says a file it could not take without a sound", async () => {
    const r = await rig()
    const file = { ref: "file/in/x/a.txt", name: "a.txt", sha256: "0" }
    await r.host.message({
      session: "root",
      text: "look",
      by: r.by,
      files: [file] as never,
      mode: "queue",
    })
    const [notice] = r.published
      .filter(([t]) => t === "session.notice")
      .map(([, d]) => d)
    assert.match(String(notice!.text), /^A file you sent was not taken/)
    assert.equal(notice!.silent, true)
  })

  it("keeps publishing a session after a /status the core did not take", async () => {
    const r = await rig()
    const on = (type: string) =>
      r.bridge.onEvent({ type, data: { sessionID: "root" } } as never)
    const cards = () =>
      r.published.filter(([t]) => t === "session.status").length
    await on("session.execution.started")
    await sleep(10)
    r.state.down = true
    await r.send("status")
    r.state.down = false
    const before = cards()
    assert.ok(before > 0)
    assert.equal((await r.send("status"))!.ok, true)
    assert.ok(cards() > before)
  })

  it("takes secrets out of a reply and its options", async () => {
    const secret = "ghp_" + "a1B2".repeat(9)
    const r = await rig({ label: `Build ${secret}` })
    const menu = (await r.send("agent"))!
    const label = menu.options!.find((o) => o.includes("Build"))!
    assert.ok(!JSON.stringify(menu).includes(secret), "the menu holds it")
    // the masked label still picks its agent
    const { reply } = await r.tap(menu, label)
    assert.equal(reply!.ok, true)
    assert.ok(!reply!.text.includes(secret), "the reply holds it")
    // nor does a later page of a long list
    const many = await rig({ agents: 20, label: `Build ${secret}` })
    const page = (await many.send("agent"))!
    const next = (await many.tap(page, "More…")).reply!
    assert.ok(!JSON.stringify([page, next]).includes(secret), "a page holds it")
  })

  it("shows the status card again and lists the topics it keeps", async () => {
    const r = await rig()
    await r.bridge.onEvent({
      type: "session.execution.started",
      data: { sessionID: "root" },
    } as never)
    await sleep(10)
    const cards = () =>
      r.published.filter(([t]) => t === "session.status").length
    const before = cards()
    assert.ok(before > 0)
    assert.equal((await r.send("status"))!.ok, true)
    assert.ok(cards() > before)
    await r.host.command({ session: "", name: "topics", args: [], by: r.by })
    assert.match(
      (r.published.at(-1)![1] as unknown as Reply).text,
      /Dry run[\s\S]*chat is on/,
    )
  })

  it("says a tidy asked for the closes, not that they are done, and why one was not sent", async () => {
    const r = await rig()
    await r.ev("session.execution.started")
    await sleep(10)
    await r.bridge.setChat("root", false)
    r.state.known = false
    const tidy = async () => {
      await r.host.command({
        session: "",
        name: "topics",
        args: ["apply"],
        by: r.by,
      })
      return r.published
        .filter(([t]) => t === "command.reply")
        .map(([, d]) => String(d.text))
        .at(-1)
    }
    const closes = () =>
      r.published.filter(([t, d]) => t === "session.status" && d.closed).length
    // the reply is the last thing sent: only the close itself finds the core down
    r.state.refuse = "session.status"
    assert.match(
      (await tidy())!,
      /^Closed 0 topics, kept 0\. 1 could not be closed:\n• the message core did not take it \(1\): /,
    )
    assert.ok(r.logs.includes("sb_close_failed"))
    assert.equal(closes(), 0)
    r.state.refuse = ""
    const text = (await tidy())!
    assert.match(
      text,
      /^Asked the message core to close 1 topic, kept 0\. It does not say back whether they closed\.\n/,
    )
    assert.doesNotMatch(text, /Closed \d/)
    assert.equal(closes(), 1)
  })
})

describe("the topic of a quiet session under sb", () => {
  const MIN = 60_000
  /** A session with chat off whose turn has ended, and a clock. */
  const quiet = async (
    more: Parameters<typeof rig>[0] & { viewed?: boolean },
  ) => {
    const clock = { t: Date.now() }
    const r = await rig({ ...more, now: () => clock.t })
    r.state.viewed = more.viewed ?? true
    await r.bridge.setChat("root", false)
    const turn = async () => {
      await r.ev("session.execution.started")
      await r.ev("session.execution.succeeded")
      await sleep(10)
    }
    return {
      ...r,
      turn,
      closes: () =>
        r.published.filter(([t, d]) => t === "session.status" && d.closed)
          .length,
      async tick(minutes: number) {
        clock.t += minutes * MIN
        await r.bridge.topicTick()
      },
    }
  }

  it("closes after the set quiet time, once, and again only when the session was active", async () => {
    const r = await quiet({ topics: { closeIdleMinutes: 5 } })
    await r.turn()
    await r.tick(4)
    assert.equal(r.closes(), 0, "before the 5 minutes")
    await r.tick(2)
    assert.equal(r.closes(), 1)
    await r.tick(20)
    await r.bridge.setChat("root", true)
    await r.bridge.setChat("root", false)
    await sleep(10)
    await r.tick(20)
    assert.equal(r.closes(), 1, "a card refresh does not count as open")
    await r.turn()
    await r.tick(6)
    assert.equal(r.closes(), 1, "reopened less than 10 minutes ago")
    await r.tick(5)
    assert.equal(r.closes(), 2)
  })

  it("stays open while the session works, waits, is open in a TUI or has its chat on", async () => {
    const r = await quiet({})
    await r.turn()
    r.state.busy = true
    await r.tick(31)
    r.state.busy = false
    r.open.add("root")
    await r.tick(31)
    r.open.clear()
    await r.bridge.setChat("root", true)
    await r.tick(31)
    await r.bridge.setChat("root", false)
    r.store.put({
      id: "p1",
      kind: "question",
      requestID: "r1",
      sessionID: "root",
      rootSessionID: "root",
      title: "Q",
      askedAt: Date.now(),
      state: "pending",
    } as Pending)
    await r.tick(31)
    assert.equal(r.closes(), 0)
    for (const p of r.store.list()) r.store.update(p.id, { state: "answered" })
    await r.tick(1)
    assert.equal(r.closes(), 1, "nothing holds it any more")
    await r.turn()
    r.state.busy = true
    assert.deepEqual(await r.topics.closeTopic!("root", "ended"), {
      ok: false,
      reason: "the session is working",
    })
    assert.equal(r.closes(), 1, "it started after the tick looked")
    r.state.busy = false
    await r.bridge.setChat("root", true)
    for (const why of ["ended", "tidy"] as const)
      assert.deepEqual(await r.topics.closeTopic!("root", why), {
        ok: false,
        reason: "its chat is on",
      })
    await r.bridge.setChat("root", false)
    assert.equal(r.closes(), 1, "chat went on after the tick looked")
    const both = ["ended", "tidy"] as const
    await Promise.all(both.map((why) => r.topics.closeTopic!("root", why)))
    assert.equal(r.closes(), 2, "two closes at once are one")
  })

  it("follows closeIdle for a viewed session and closeHeadless for a headless one", async () => {
    for (const [viewed, topics, closes] of [
      [true, { closeIdle: false }, 0],
      [true, { closeHeadless: false }, 1],
      [false, { closeIdle: false }, 1],
      [false, { closeHeadless: false }, 0],
    ] as const) {
      const r = await quiet({ viewed, topics })
      await r.turn()
      await r.tick(31)
      assert.equal(r.closes(), closes, JSON.stringify({ viewed, topics }))
    }
  })

  it("after a restart closes the topic left open, and not one already closed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-sb-idle-"))
    const first = await quiet({ dir })
    await first.turn()
    const second = await quiet({ dir })
    await second.tick(29)
    assert.equal(second.closes(), 0, "quiet since the start only")
    await second.tick(2)
    assert.equal(second.closes(), 1)
    const third = await quiet({ dir })
    await third.tick(31)
    assert.equal(third.closes(), 0, "closed before the restart")
  })

  /** The state directory of a bridge that ran its own Telegram channel, its topics file last written `days` ago. */
  const directDir = async (file: string, days = 0) => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-sb-old-"))
    const path = join(dir, "telegram-topics.json")
    await writeFile(path, file)
    const at = new Date(Date.now() - days * 24 * 60 * MIN)
    await utimes(path, at, at)
    return { dir, path }
  }
  const OLD = JSON.stringify({
    "-1001:root": { thread: 1, name: "not a session" },
    "-1001:ses_open": { thread: 2, name: "shop · fix" },
    "-1001:ses_marked": { thread: 3, name: "shop · seen", marked: true },
    "-1001:ses_closed": { thread: 4, name: "shop · done", closed: true },
    "-1001:ses_bare": 5,
    "-1001:agents/shop": { thread: 6, name: "shop · agents" },
  })
  const statuses = (r: Awaited<ReturnType<typeof quiet>>, session: string) =>
    r.published
      .filter(([t, d]) => t === "session.status" && d.session === session)
      .map(([, d]) => d)

  it("closes a topic of the time before sb, once, and leaves that file as it is", async () => {
    const { dir, path } = await directDir(OLD)
    const r = await quiet({ dir })
    await r.tick(29)
    assert.equal(r.closes(), 0)
    await r.tick(2)
    const [closed, ...more] = statuses(r, "ses_open")
    assert.equal(more.length, 0)
    assert.equal(closed.closed, true)
    assert.equal(closed.title, "shop · fix")
    assert.ok(closed.text, "the core refuses a status with no text")
    assert.equal(statuses(r, "ses_closed").length, 0)
    assert.equal(statuses(r, "ses_bare").length, 0, "its name is not known")
    assert.equal(await readFile(path, "utf8"), OLD)
    const again = await quiet({ dir })
    await again.tick(31)
    assert.equal(statuses(again, "ses_open").length, 0, "closed before")
  })

  it("starts without a topics file, with a broken one and with one a month old", async () => {
    for (const [file, days] of [
      ["", 0],
      ["{", 0],
      ["null", 0],
      ['{"-1001:ses_open": null}', 0],
      [OLD, 31],
    ] as const) {
      const r = await quiet(await directDir(file, days))
      await r.tick(31)
      assert.equal(statuses(r, "ses_open").length, 0, file)
    }
  })

  it("marks the topic of a session a TUI shows, without a turn", async () => {
    const r = await quiet({ dir: (await directDir(OLD)).dir })
    await r.turn()
    const titles = (s: string) => statuses(r, s).map((d) => d.title)
    const before = titles("root").length
    const plain = String(titles("root").at(-1))
    r.open.add("root")
    r.open.add("ses_open")
    r.open.add("ses_closed")
    await r.tick(2)
    assert.deepEqual(titles("root").slice(before), ["🟢 " + plain])
    assert.deepEqual(titles("ses_open"), ["🟢 shop · fix"])
    assert.deepEqual(titles("ses_marked"), ["shop · seen"], "taken off")
    assert.deepEqual(titles("ses_closed"), [], "a closed topic stays closed")
    assert.equal(statuses(r, "root").at(-1)?.closed, undefined)
    r.open.clear()
    await r.tick(0.5)
    assert.equal(titles("root").length, before + 1, "one rename a minute")
    await r.tick(1)
    assert.deepEqual(titles("root").slice(before + 1), [plain])
    await r.tick(2)
    assert.equal(titles("root").length, before + 2, "only on a change")
  })

  it("marks again after a core that was down", async () => {
    const r = await quiet({})
    await r.turn()
    r.open.add("root")
    r.state.down = true
    await r.tick(2)
    r.state.down = false
    await r.tick(0.2)
    assert.match(String(statuses(r, "root").at(-1)?.title), /^🟢 /)
  })

  it("marks nothing with topics.markOpen off", async () => {
    const r = await quiet({ topics: { markOpen: false } })
    r.open.add("root")
    await r.turn()
    await r.tick(2)
    assert.ok(statuses(r, "root").length > 0)
    for (const d of statuses(r, "root"))
      assert.doesNotMatch(String(d.title), /🟢/)
  })
})

describe("bridge: buttons on a stuck session and on a message behind a question", () => {
  type Rig = Awaited<ReturnType<typeof rig>>
  const stalled = (r: Rig) =>
    r.bridge.stalled("root", { pending: 1, minutes: 5 })
  const last = (r: Rig) => r.replies().at(-1)!
  const alerts = (r: Rig) =>
    r.replies().filter((x) => x.options?.includes("▶ Resume"))
  /** A question reaches the bridge and the transport, as in the server. */
  const ask = async (r: Rig, id = "frm_1", hidden = false) => {
    const data = {
      form: {
        id,
        sessionID: "root",
        title: "Deploy",
        metadata: { kind: "question" },
        fields: [
          {
            key: "q",
            type: "string",
            title: "Pick",
            options: [
              { value: "red", label: "red" },
              { value: "blue", label: "blue" },
            ],
          },
          ...(hidden
            ? [{ key: "x", type: "string", title: "X", hidden: true }]
            : []),
        ],
      },
    }
    await r.ev("form.created", data)
    await r.sb.onEvent({ type: "form.created", data } as never, "root")
  }
  const closed = async (r: Rig, id = "frm_1") => {
    const data = { id, sessionID: "root", answer: { q: "red" } }
    await r.ev("form.replied", data)
    await r.sb.onEvent({ type: "form.replied", data } as never, "root")
  }
  const say = (r: Rig, text: string, more: Record<string, unknown> = {}) =>
    r.host.message({
      session: "root",
      text,
      by: r.by,
      files: [],
      mode: "queue",
      id: "msg_1",
      typed: text,
      ...more,
    })
  const prompts = (r: Rig) =>
    r.did.filter(([what]) => what === "prompt").map((p) => p.slice(1))
  const receipts = (r: Rig) =>
    r.published
      .filter(([t]) => t === "message.receipt")
      .map(([, d]) => [d.id, d.state])
  const asked = (r: Rig) =>
    r.published.filter(([t]) => t === "question.asked").map(([, d]) => d)
  const ANSWER = "Answer: show the question again"
  const SKIP = "Dismiss: do not send my message"
  const SEND = "Send anyway: steer it in"

  it("a stuck session has a Resume button that wakes it, once", async () => {
    const r = await rig()
    assert.equal(await stalled(r), true)
    const [alert] = alerts(r)
    assert.deepEqual(alert!.options, ["▶ Resume"])
    assert.match(alert!.text, /has waited 5 min.* Resume wakes it/)
    assert.deepEqual(r.notices(), [])
    assert.match((await r.tap(alert!, "▶ Resume")).reply!.text, /Waking it/)
    assert.equal(r.did.filter(([w]) => w === "wake").length, 1)
    assert.equal((await r.tap(alert!, "▶ Resume")).res, "gone")
    assert.equal(r.did.filter(([w]) => w === "wake").length, 1)
  })

  it("the Resume button refuses as /resume and the direct button do", async () => {
    const cases: [string, (r: Rig) => unknown, RegExp][] = [
      ["used", (r) => r.bridge.alertGone("root"), /already used/],
      ["nothing waits", (r) => (r.state.waiting = 0), /nothing to wake/],
      ["chat off", (r) => r.bridge.setChat("root", false), /Chat is off/],
      ["denied", (r) => (r.state.agent = "ops"), /chat\.deny/],
    ]
    for (const [name, change, said] of cases) {
      const r = await rig()
      await stalled(r)
      await change(r)
      const { reply } = await r.tap(alerts(r)[0]!, "▶ Resume")
      assert.match(reply!.text, said, name)
      assert.equal(reply!.ok, false, name)
      assert.ok(!r.did.some(([w]) => w === "wake"), name)
    }
  })

  it("the alert takes only its own button, of the newest alert, from the operator", async () => {
    const r = await rig()
    await stalled(r)
    await stalled(r)
    const [old, alert] = alerts(r)
    const answer = (id: string, choice: string, by = r.by) =>
      r.host.answer({ session: "root", id, choice, by })
    assert.equal(await answer(old!.id, "▶ Resume"), "gone")
    for (const other of ["stop", "diff", "chat off", "resume"])
      assert.equal(await answer(alert!.id, other), "gone", other)
    assert.equal(await answer(alert!.id, "▶ Resume", "peer:1"), "gone")
    assert.deepEqual(r.did, [])
    // text typed as a reply to the alert is a message to the session
    await say(r, "stop", { reply_to: alert!.id })
    assert.deepEqual(prompts(r), [["root", "stop", "queue"]])
  })

  it("the alert keeps the sound of a notice, and is tried again when the core did not take it", async () => {
    const r = await rig()
    r.state.features = ["silent_event"]
    await stalled(r)
    assert.deepEqual(r.silent, [alerts(r)[0]!.id])
    r.state.down = true
    assert.equal(await stalled(r), false)
    const loud = await rig({ messages: { notice: { priority: 4 } } })
    loud.state.features = ["silent_event"]
    await stalled(loud)
    assert.deepEqual(loud.silent, [])
  })

  it("a message behind a question is held, with Answer, Dismiss and Send anyway", async () => {
    const cases: [string, unknown[][], RegExp][] = [
      [SKIP, [], /was not sent/],
      [SEND, [["root", "hello", "steer"]], /Sent anyway/],
      [ANSWER, [], /posted again/],
    ]
    for (const [choice, sent, said] of cases) {
      const r = await rig()
      r.state.features = ["if_whole"]
      await ask(r)
      await say(r, "hello")
      const menu = last(r)
      assert.deepEqual(menu.options, [ANSWER, SKIP, SEND])
      assert.match(menu.text, /waiting on a question/)
      assert.deepEqual([prompts(r), receipts(r)], [[], []])
      const { reply } = await r.tap(menu, choice)
      assert.match(reply!.text, said)
      assert.deepEqual(prompts(r), sent)
      await closed(r)
      assert.deepEqual(prompts(r), sent, "settled once")
    }
  })

  it("a delivery set to steer does not take a message past the question", async () => {
    const r = await rig({ chat: { delivery: "steer" } })
    r.state.features = ["if_whole"]
    r.state.busy = true
    await ask(r)
    await say(r, "hello")
    assert.deepEqual(last(r).options, [ANSWER, SKIP, SEND])
    assert.deepEqual([prompts(r), receipts(r)], [[], []])
    await say(r, "!now")
    assert.deepEqual(prompts(r), [["root", "now", "steer"]])
  })

  it("Answer shows the question again whole, and either copy answers it", async () => {
    for (const copy of [0, 1]) {
      const r = await rig()
      r.state.features = ["if_whole"]
      await ask(r)
      await say(r, "hello")
      await r.tap(last(r), ANSWER)
      const all = asked(r)
      assert.equal(all.length, 2)
      const { id: a, ...first } = all[0]!
      const { id: b, ...second } = all[1]!
      assert.notEqual(a, b)
      assert.deepEqual(second, first)
      const res = await r.host.answer({
        session: "root",
        id: String([a, b][copy]),
        choice: "blue",
        by: r.by,
      })
      assert.equal(res, "ok")
      assert.equal(r.did.filter(([w]) => w === "form").length, 1)
    }
  })

  it("Answer never makes a question answerable that was not", async () => {
    for (const [features, hidden] of [
      [[], false],
      [["if_whole"], true],
    ] as const) {
      const r = await rig()
      r.state.features = [...features]
      await ask(r, "frm_1", hidden)
      await say(r, "hello")
      const { reply } = await r.tap(last(r), ANSWER)
      assert.match(reply!.text, /at the Mac/)
      assert.equal(reply!.ok, false)
      assert.equal(asked(r).length, 1)
    }
  })

  it("a held message goes once the question closes, and its menu is over", async () => {
    const r = await rig()
    await ask(r)
    await say(r, "hello")
    const menu = last(r)
    await closed(r)
    assert.deepEqual(prompts(r), [["root", "hello", "queue"]])
    assert.deepEqual(receipts(r), [["msg_1", "sent"]])
    assert.match(
      r.notices().at(-1)!,
      /^✅ Question answered, your message was sent/,
    )
    assert.equal((await r.tap(menu, SEND)).res, "gone")
    assert.equal(prompts(r).length, 1)

    const bad = await rig()
    await ask(bad)
    await say(bad, "boom")
    await closed(bad)
    assert.deepEqual(receipts(bad), [["msg_1", "failed"]])
    assert.match(bad.notices().at(-1)!, /Could not send/)
  })

  it("a held message is not sent by a tap after chat is off, denied, or not the operator's", async () => {
    const cases: [string, (r: Rig) => unknown, string][] = [
      ["off", (r) => r.bridge.setChat("root", false), "operator:1"],
      ["denied", (r) => (r.state.agent = "ops"), "operator:1"],
      ["other", () => {}, "peer:1"],
    ]
    for (const [name, change, by] of cases) {
      const r = await rig()
      await ask(r)
      await say(r, "hello")
      await change(r)
      await r.host.answer({
        session: "root",
        id: last(r).id,
        choice: SEND,
        by,
      })
      assert.deepEqual(prompts(r), [], name)
    }
  })

  it("holds only what the operator sends, where chat may write", async () => {
    const r = await rig()
    await say(r, "free")
    await ask(r)
    await say(r, "a file did not arrive", { by: "system:chat", id: undefined })
    assert.deepEqual(
      prompts(r).map(([, text]) => text),
      ["free", "a file did not arrive"],
    )
    r.state.agent = "ops"
    await assert.rejects(say(r, "denied"), /chat\.deny/)
    r.state.agent = "build"
    await r.bridge.setChat("root", false)
    await assert.rejects(say(r, "off"), /chat is off/)
    assert.deepEqual(r.replies(), [])
  })

  it("holds a message with its files", async () => {
    const spool = await mkdtemp(join(tmpdir(), "oobb-held-"))
    await mkdir(join(spool, "in", "m1"), { recursive: true })
    const path = join(spool, "in", "m1", "a.txt")
    await writeFile(path, "some text")
    const r = await rig({ filesDir: spool })
    await ask(r)
    const files = [{ ref: "file/in/m1/a.txt", name: "a.txt" }]
    await say(r, "see", { files })
    assert.deepEqual(prompts(r), [])
    await r.tap(last(r), SEND)
    const [[, text]] = prompts(r) as [[string, string]]
    assert.match(text, /^see\n\nFile received: a\.txt/)
    await assert.rejects(readFile(path))
  })

  it("a message the core already steers goes past the question", async () => {
    const r = await rig()
    await ask(r)
    await say(r, "[operator] go on", { typed: "!go on", mode: "steer" })
    assert.deepEqual(prompts(r), [["root", "[operator] go on", "steer"]])
  })

  it("a message that starts with ! goes past the question, without the !", async () => {
    const r = await rig()
    await ask(r)
    await say(r, "[operator] ! go on", { typed: "! go on" })
    assert.deepEqual(prompts(r), [["root", "[operator] go on", "steer"]])
    assert.deepEqual(r.replies(), [])
  })

  it("does not hold behind a question OpenCode no longer has", async () => {
    const r = await rig()
    await ask(r)
    await say(r, "first")
    r.state.gone = true
    await say(r, "second", { id: "msg_2" })
    assert.deepEqual(
      prompts(r).map(([, text]) => text),
      ["first", "second"],
    )
    assert.equal(r.replies().length, 1)
  })

  it("keeps the message when the core does not take the menu", async () => {
    const r = await rig()
    await ask(r)
    r.state.down = true
    await say(r, "hello")
    r.state.down = false
    assert.deepEqual(prompts(r), [])
    await closed(r)
    assert.deepEqual(prompts(r), [["root", "hello", "queue"]])
  })

  it("holds until the last of the open questions closes", async () => {
    const r = await rig()
    await ask(r, "frm_1")
    await ask(r, "frm_2")
    await say(r, "hello")
    assert.match(last(r).text, /2 questions/)
    await closed(r, "frm_1")
    assert.deepEqual(prompts(r), [])
    await closed(r, "frm_2")
    assert.equal(prompts(r).length, 1)
  })

  it("a held message outlives the ten minutes of a menu, and other menus", async () => {
    let t = 1_000_000
    const late = async () => {
      const r = await rig({ now: () => t })
      await ask(r)
      await say(r, "hello")
      const menu = last(r)
      t += 11 * 60_000
      for (let i = 0; i < 101; i++) await r.send("agent")
      return { r, menu }
    }
    const skip = await late()
    await skip.r.tap(skip.menu, SKIP)
    await closed(skip.r)
    assert.deepEqual(prompts(skip.r), [])

    const kept = await late()
    await closed(kept.r)
    assert.deepEqual(prompts(kept.r), [["root", "hello", "queue"]])
  })

  it("Answer sends the message when the question is gone and the core does not take that it closed", async () => {
    const r = await rig()
    await ask(r)
    await say(r, "hello")
    r.state.gone = true
    r.state.refuse = "question.answered"
    const { reply } = await r.tap(last(r), ANSWER)
    assert.deepEqual(prompts(r), [["root", "hello", "queue"]])
    assert.match(reply!.text, /your message was sent/)
  })

  it("Answer shows the question the chat can answer, when an older one is for the Mac", async () => {
    const r = await rig()
    r.state.features = ["if_whole"]
    await ask(r, "frm_1", true)
    await ask(r, "frm_2")
    await say(r, "hello")
    const { reply } = await r.tap(last(r), ANSWER)
    assert.equal(reply!.ok, true)
    assert.equal(asked(r).length, 3)
  })

  it("cuts no text for a ! that the message does not end with", async () => {
    const r = await rig()
    await ask(r)
    await say(r, "! go on (sent from a phone)", { typed: "! go on" })
    assert.deepEqual(prompts(r), [])
    await r.tap(last(r), SEND)
    assert.deepEqual(prompts(r), [
      ["root", "! go on (sent from a phone)", "steer"],
    ])
  })

  it("text typed as a reply to the card waits with the first, on the same card", async () => {
    const r = await rig()
    await ask(r)
    await say(r, "first")
    await say(r, "second", { id: "msg_2", reply_to: last(r).id })
    assert.equal(r.replies().length, 1, "no second card")
    assert.deepEqual(receipts(r), [["msg_2", "queued"]])
    await closed(r)
    assert.deepEqual(prompts(r), [["root", "first\n\nsecond", "queue"]])
    assert.deepEqual(receipts(r).slice(1), [
      ["msg_1", "sent"],
      ["msg_2", "sent"],
    ])
  })

  describe("with a core that closes cards", () => {
    const held = async (features = ["card_close"]) => {
      const r = await rig()
      r.state.features = features
      await ask(r)
      await say(r, "hello")
      return { r, card: last(r) }
    }
    const edits = (r: Rig) =>
      r.replies().map((x) => [x.edit_of, x.text, x.options])
    const SENT = "✅ Question answered, your message was sent."

    it("the card of a held message is edited once its question is answered, and nothing new is said", async () => {
      const { r, card } = await held(["card_close", "if_whole"])
      const [q] = r.published.filter(([t]) => t === "question.asked")
      await r.host.answer({
        session: "root",
        id: String(q![1].id),
        choice: "blue",
        by: r.by,
      })
      await closed(r)
      assert.deepEqual(prompts(r), [["root", "hello", "queue"]])
      assert.deepEqual(edits(r).slice(1), [[card.id, SENT, undefined]])
      assert.deepEqual(r.notices(), [])
      assert.equal(r.answered.length, 1, "closed once")
      // a late tap shows the same line again, and neither sends nor says anything
      for (const choice of [SEND, SKIP, ANSWER]) {
        const { res, reply } = await r.tap(card, choice)
        assert.deepEqual([res, reply!.edit_of], ["ok", card.id])
        assert.equal(reply!.text, SENT)
      }
      assert.equal(prompts(r).length, 1)
      assert.deepEqual(r.notices(), [])
    })

    it("a question that was withdrawn is not called answered", async () => {
      const { r, card } = await held()
      const data = { id: "frm_1", sessionID: "root" }
      await r.sb.onEvent({ type: "form.cancelled", data } as never, "root")
      assert.deepEqual(edits(r).slice(1), [
        [card.id, "✅ Question closed, your message was sent.", undefined],
      ])
    })

    it("Dismiss, tapped or typed, closes the card and leaves the question open", async () => {
      for (const typed of ["", "dismiss", "Skip"]) {
        const { r, card } = await held()
        if (typed) await say(r, typed, { id: "msg_2", reply_to: card.id })
        else await r.tap(card, SKIP)
        assert.equal(edits(r).length, 2, typed)
        assert.equal(last(r).edit_of, card.id)
        assert.match(last(r).text, /^Dismissed: your message was not sent/)
        assert.deepEqual(r.answered, [], "the question stays open")
        await closed(r)
        assert.deepEqual(prompts(r), [])
        assert.equal(edits(r).length, 2, "not shown again")
      }
    })

    it("a menu is edited to what its pick did, and to the pick when another menu follows", async () => {
      const r = await rig()
      r.state.features = ["card_close"]
      const menu = (await r.send("agent"))!
      await r.tap(menu, "Ops")
      assert.equal(r.replies().length, 2)
      assert.equal(last(r).edit_of, menu.id)
      assert.match(last(r).text, /ops/i)
      const from = { session: "link", by: r.by }
      await r.host.command({ ...from, name: "new", args: [] })
      const first = last(r)
      const at = r.replies().length
      await r.tap(first, first.options![0]!, "link")
      const [done, next] = r.replies().slice(at)
      assert.deepEqual(
        [done!.edit_of, done!.text, next!.edit_of],
        [first.id, `✅ ${first.options![0]}`, undefined],
      )
    })

    it("a tap on a card of before a restart closes it, and is not taken: the text it held is lost", async () => {
      const r = await rig()
      r.state.features = ["card_close"]
      const tap = { session: "root", id: "before_a_restart", choice: SEND }
      // the reader says of "gone" that it was not applied, and asks to send it again
      assert.equal(await r.host.answer({ ...tap, by: r.by }), "gone")
      assert.deepEqual(edits(r), [
        ["before_a_restart", "✅ Closed. This tap did nothing.", undefined],
      ])
      assert.equal(await r.host.answer({ ...tap, by: "peer:1" }), "gone")
      assert.equal(edits(r).length, 1)
    })

    it("a late tap on a question that is over is quiet", async () => {
      const { r } = await held(["card_close", "if_whole"])
      const [q] = r.published.filter(([t]) => t === "question.asked")
      await closed(r)
      const { res, reply } = await r.tap({ id: q![1].id } as Reply, "blue")
      assert.deepEqual([res, reply!.edit_of], ["ok", q![1].id])
      assert.deepEqual(r.notices(), [])
    })

    it("a message that could not be sent is always said, for the edit may be ignored", async () => {
      const waits = async () => {
        const r = await rig()
        r.state.features = ["card_close"]
        await ask(r)
        await say(r, "boom")
        return { r, card: last(r) }
      }
      const freed = await waits()
      await closed(freed.r)
      assert.match(last(freed.r).text, /^⚠ Could not send/)
      assert.match(freed.r.notices().join(), /^⚠ Could not send/)

      const tapped = await waits()
      await tapped.r.tap(tapped.card, SEND)
      const [, edit, below] = tapped.r.replies()
      assert.deepEqual(
        [edit!.edit_of, edit!.ok, below!.edit_of, below!.ok],
        [tapped.card.id, false, undefined, false],
      )
      assert.equal(below!.text, edit!.text)
    })

    it("when the core does not take the edit, the line goes out as a notice", async () => {
      const { r } = await held()
      r.state.refuse = "command.reply"
      await closed(r)
      assert.deepEqual(r.notices(), [SENT])
    })

    it("a reply that names the held card of another session is not added to it", async () => {
      const { r, card } = await held()
      const more = async () => ({ text: "not for root" })
      const open = r.bridge.questions!.of("root")
      r.bridge.questions!.of = () => open
      assert.notEqual(
        await r.bridge.holdBehind("other", more, String(card.id)),
        "added",
      )
      await closed(r)
      assert.deepEqual(prompts(r), [["root", "hello", "queue"]])
    })

    it("a tap while the held message is being sent does nothing", async () => {
      const { r, card } = await held()
      let sent = () => {}
      r.state.slow = new Promise((ok) => (sent = ok))
      const over = closed(r)
      await sleep(5)
      const { res, reply } = await r.tap(card, SEND)
      assert.deepEqual([res, reply], ["ok", undefined])
      sent()
      await over
      assert.equal(prompts(r).length, 1)
      assert.deepEqual(edits(r).slice(1), [[card.id, SENT, undefined]])
      assert.equal((await r.tap(card, SEND)).reply!.text, SENT)
    })
  })
})
