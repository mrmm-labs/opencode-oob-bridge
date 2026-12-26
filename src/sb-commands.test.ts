import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { Bridge, type Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { PendingStore } from "./pending.ts"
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
}

async function rig(
  more: { agents?: number; label?: string; id?: string } = {},
) {
  const cfg = parseConfig({
    chat: {
      deny: [{ agent: "^ops$" }],
      projects: { shop: { directory: "/w/shop" } },
    },
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
    },
    transport: "sb",
    sb: { module: "/m.ts", socketDir: "/s" },
  }) as Config
  const state = { busy: false, agent: "build", down: false }
  const did: unknown[][] = []
  const note = (...a: unknown[]) => void did.push(a)
  const models = Array.from({ length: 2 }, (_, i) => ({
    ref: `p/m${i}`,
    name: `Model ${i}`,
    variants: ["high"],
  }))
  const host: Host = {
    session: async (id) => ({
      id,
      agent: state.agent,
      directory: "/w/shop",
      title: "Fix",
    }),
    root: (id) => id,
    replyForm: async () => {},
    prompt: async (id, text, delivery) => {
      if (text === "boom") throw new Error("no")
      note("prompt", id, text, delivery)
    },
    interrupt: async (id) => (note("interrupt", id), true),
    busy: () => state.busy,
    undo: async (id) => (note("undo", id), true),
    compact: async (id) => note("compact", id),
    rename: async (id, t) => note("rename", id, t),
    switchAgent: async (id, a) => note("agent", id, a),
    switchModel: async (id, m) => note("model", id, m.id),
    agents: async () => [
      { id: "build", label: more.label ?? "Build" },
      { id: more.id ?? "ops", label: "Ops" },
      ...Array.from({ length: more.agents ?? 0 }, (_, i) => ({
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
  const bridge = new Bridge(cfg, host, [], new PendingStore(), router)
  const published: [string, Record<string, unknown>][] = []
  let chatHost!: SbHost
  const mod = {
    socketCore: () => ({}),
    startBridgeClient: () => ({
      publish: async (type: string, data: Record<string, unknown>) => {
        if (state.down) throw new Error("core is down")
        published.push([type.slice(15), data])
      },
      answered: async () => {},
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
    card: async (s, what) => note("card", s, what),
    command: (m, ch) => bridge.sbCommand(m, ch),
    busy: (s) => host.busy(s),
    chats: () => bridge.chatSessions(),
    log: () => {},
    load: async () => mod,
    excluded: (s) => bridge.excluded(s),
    schedule: () => () => {},
  }))!
  bridge.onChat((root) => void sb.chat(root, bridge.chatEnabled(root)))
  bridge.onTurn((t) => sb.turn(t))
  bridge.onStatus((s) => sb.status(s))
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
  return { bridge, state, did, published, send, tap, host: chatHost, by }
}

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

  it("names a long list in the text instead of cutting it", async () => {
    const r = await rig({ agents: 12 })
    const menu = (await r.send("agent"))!
    assert.equal(menu.options, undefined)
    assert.match(menu.text, /\/agent[\s\S]*\ba11\b/)
    assert.equal(menu.free_text, true)
    await r.host.message({
      session: "root",
      text: "a11",
      reply_to: menu.id,
      by: r.by,
      files: [],
      mode: "queue",
    })
    assert.deepEqual(r.did, [["agent", "root", "a11"]])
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
    // a long list is named in the text
    const long = (await (await rig({ agents: 20, id: secret })).send("agent"))!
    assert.match(long.text, /a19/)
    assert.ok(!long.text.includes(secret), "the text holds it")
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
})
