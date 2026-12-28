import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { Bridge, type Host, type InputSeen, type TurnReport } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { startSb, type SbModule } from "./sb.ts"
import { sleep } from "./util.ts"

async function rig(more: Record<string, unknown> = {}) {
  const cfg = parseConfig({
    chat: { stream: false },
    ...more,
    away: { lock: true, sleep: true },
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
    },
  }) as Config
  const state: { now: number; locked: boolean | undefined } = {
    now: 100_000,
    locked: false,
  }
  const host: Host = {
    session: async (id) => ({ id, directory: "/w/shop", title: "Fix" }),
    root: (id) => id,
    replyForm: async () => {},
    prompt: async () => {},
    interrupt: async () => true,
    busy: () => false,
  }
  const router = new Router(
    cfg,
    async () => true,
    () => state.now,
  )
  router.setPresence(() => true)
  router.setLocked(() => state.locked)
  const bridge = new Bridge(
    cfg,
    host,
    [],
    new PendingStore(),
    router,
    () => state.now,
  )
  const turns: TurnReport[] = []
  const seen: InputSeen[] = []
  bridge.onTurn(async (t) => void turns.push(t))
  bridge.onInput((i) => seen.push(i))
  bridge.start()
  await bridge.setChat("root", true)
  const turn = async (text: string) => {
    for (const [type, data] of [
      ["session.execution.started", {}],
      ["session.text.ended", { assistantMessageID: "m1", ordinal: 0, text }],
      ["session.execution.succeeded", {}],
    ] as const) {
      await bridge.onEvent({
        type,
        data: { sessionID: "root", ...data },
      } as never)
      await sleep(5)
    }
  }
  const tick = async (ms: number) => {
    state.now += ms
    await bridge.presenceTick()
  }
  return { bridge, router, state, turns, seen, turn, tick }
}

// The core alone decides away.
describe("bridge: sb publishes input and gates nothing", () => {
  it("reports a turn while the operator is here, but not of a session turned off", async () => {
    const r = await rig()
    r.router.input("tui")
    assert.equal(r.router.away(), false)
    await r.turn("Done")
    assert.equal(r.turns.at(-1)?.text, "Done")
    r.router.set("root", false)
    r.turns.length = 0
    await r.turn("Again")
    assert.deepEqual(r.turns, [])
    await r.bridge.stop()
  })

  it("reports nothing of a chat-off session, here or away", async () => {
    const off = await rig({ turnCard: { minSeconds: 0 } })
    await off.bridge.setChat("root", false)
    off.router.input("tui")
    await off.turn("Done")
    off.state.now += 3_600_000
    assert.equal(off.router.away(), true)
    await off.turn("Done")
    assert.deepEqual(off.turns, [])
    await off.bridge.stop()
    // a chat is the operator's own yes: the rules do not leave it out
    const r = await rig({ rules: [{ directory: "/w/other" }] })
    r.router.input("tui")
    await r.turn("Done")
    assert.equal(r.turns.at(-1)?.text, "Done")
    await r.bridge.stop()
  })

  it("publishes no more text of a session turned off during a turn", async () => {
    for (const end of ["interrupted", "failed", "succeeded", "next step"]) {
      const r = await rig({ chat: { stream: true } })
      const texts: unknown[] = []
      const mod = {
        socketCore: () => ({}),
        startBridgeClient: () => ({
          publish: async (type: string, data: { text: string }) => {
            if (type === "local.opencode.turn.text") texts.push(data.text)
          },
          view: async () => [],
          stop: async () => {},
        }),
        BridgeReader: class {
          stop = async () => {}
        },
      } as unknown as SbModule
      const sb = (await startSb({
        cfg: parseConfig({
          transport: "sb",
          sb: { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" },
          channels: {
            ntfy: {
              server: "http://127.0.0.1:9",
              topics: { out: "o", in: "i" },
            },
          },
        }) as Config,
        actions: {} as never,
        log: () => {},
        load: async () => mod,
        excluded: (id) => r.bridge.excluded(id),
      }))!
      r.bridge.onTurn(sb.turn)
      const on = async (type: string, data = {}) => {
        await r.bridge.onEvent({
          type,
          data: { sessionID: "root", ...data },
        } as never)
        await sleep(5)
      }
      const text = (id: string, said: string) =>
        on("session.text.ended", {
          assistantMessageID: id,
          ordinal: 0,
          text: said,
        })
      await on("session.execution.started")
      await text("m1", "Shown")
      assert.deepEqual(texts, ["Shown"], end)
      r.bridge.setWatch("root", "off")
      assert.equal(r.bridge.chatEnabled("root"), true)
      await text("m1", "Shown, then private")
      if (end === "next step") await text("m2", "Private too")
      else await on("session.execution." + end)
      assert.deepEqual(texts, ["Shown"], end)
      await sb.stop()
      await r.bridge.stop()
    }
  })

  // as direct mode: onForm and onPermission send nothing unless the session routes
  it("publishes no question or permission of an excluded session", async () => {
    const r = await rig({ rules: [{ directory: "/w/other" }] })
    const published: string[] = []
    const logged: string[] = []
    let broken = false
    const mod = {
      socketCore: () => ({}),
      startBridgeClient: () => ({
        publish: async (t: string) => void published.push(t.slice(15)),
        answered: async () => void published.push("closed"),
        view: async () => [],
        stop: async () => {},
      }),
      BridgeReader: class {
        stop = async () => {}
      },
    } as unknown as SbModule
    let slow = 0
    const sb = (await startSb({
      cfg: parseConfig({
        transport: "sb",
        sb: { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" },
        permissions: { remote: "once" },
        channels: {
          ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
        },
      }) as Config,
      actions: {} as never,
      log: (e) => void logged.push(e),
      load: async () => mod,
      excluded: async (s) => {
        await sleep(slow)
        if (broken) throw new Error("host gone")
        return r.bridge.excluded(s)
      },
    }))!
    const ask = (id: string) =>
      sb.onEvent(
        {
          type: "permission.asked",
          data: { id, sessionID: "root", action: "bash" },
        } as never,
        "root",
      )
    const question = (id: string) =>
      sb.onEvent(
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
    const replied = (id: string) =>
      sb.onEvent(
        { type: "permission.replied", data: { requestID: id } } as never,
        "root",
      )
    await r.bridge.setChat("root", false)
    for (const present of [true, false]) {
      if (present) r.router.input("tui")
      else r.state.now += 3_600_000
      assert.equal(r.router.away(), !present)
      await ask("p1")
      await question("f1")
      await replied("p1")
      assert.deepEqual(published, [], `present: ${present}`)
    }
    await r.bridge.setChat("root", true)
    slow = 5
    // an answer that arrives while the question is still on its way closes it after
    await Promise.all([ask("p2"), replied("p2")])
    assert.deepEqual(published, ["permission.asked", "closed"])
    r.router.set("root", false)
    published.length = 0
    await question("f2")
    assert.deepEqual(published, [])
    // a lookup that fails publishes nothing and says so
    r.router.set("root", true)
    broken = true
    await question("f3")
    assert.deepEqual(published, [])
    assert.ok(logged.includes("sb_excluded_failed"), String(logged))
    await sb.stop()
    await r.bridge.stop()
  })

  it("tells the core of input at most every 10 s, and of lock, sleep and afk", async () => {
    const r = await rig()
    await r.tick(0)
    assert.deepEqual(r.seen, [], "the bridge starting is no input")
    const first = r.state.now
    r.router.input("tui")
    await r.tick(2000)
    r.router.input("tui")
    await r.tick(2000)
    r.router.input("tui")
    const later = (r.state.now += 8000)
    r.router.input("tui")
    await r.tick(0)
    assert.deepEqual(r.seen.splice(0), [
      { source: "tui", at: first },
      { source: "tui", at: later },
    ])
    r.state.locked = true
    await r.tick(2000)
    await r.tick(2000)
    r.state.locked = false
    await r.tick(2000)
    assert.deepEqual(
      r.seen.splice(0).map((i) => i.source),
      ["lock", "unlock"],
    )
    await r.tick(3_600_000)
    assert.deepEqual(
      r.seen.splice(0).map((i) => i.source),
      ["sleep"],
    )
    r.router.input("tui")
    await r.tick(2000)
    assert.deepEqual(
      r.seen.splice(0).map((i) => i.source),
      ["wake", "tui"],
    )
    r.bridge.setAfkFromChat("on", "1h")
    assert.deepEqual(r.seen.splice(0), [
      { source: "afk", at: r.state.now, until: r.state.now + 3_600_000 },
    ])
    r.bridge.setAfkFromChat("off")
    assert.equal(r.seen.splice(0)[0]?.source, "back")
    await r.bridge.stop()
  })

  it("an unknown lock is never told as an unlock; input at the Mac after the lock is", async () => {
    const r = await rig()
    const told = () => r.seen.splice(0).map((i) => i.source)
    r.state.locked = undefined
    await r.tick(2000)
    assert.deepEqual(told(), [], "nothing is known")
    r.state.locked = true
    await r.tick(2000)
    assert.deepEqual(told(), ["lock"])
    r.state.locked = undefined
    await r.tick(2000)
    assert.deepEqual(told(), [], "the lock may still be on")
    r.state.locked = true
    await r.tick(2000)
    assert.deepEqual(told(), [], "the same lock is told once")
    r.state.locked = undefined
    await r.tick(2000)
    r.router.input("tui")
    await r.tick(0)
    assert.deepEqual(told(), ["unlock", "tui"])
    await r.tick(2000)
    assert.deepEqual(told(), [])
    await r.bridge.stop()
  })

  it("publishes it as input.seen", async () => {
    const published: [string, unknown][] = []
    const mod = {
      socketCore: () => ({}),
      startBridgeClient: () => ({
        publish: async (t: string, d: unknown) => void published.push([t, d]),
        answered: async () => {},
        view: async () => [],
        stop: async () => {},
      }),
      BridgeReader: class {},
    } as unknown as SbModule
    const sb = (await startSb({
      cfg: parseConfig({
        transport: "sb",
        sb: { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" },
        channels: {
          ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
        },
      }) as Config,
      actions: {} as never,
      log: () => {},
      load: async () => mod,
    }))!
    await sb.input({ source: "afk", at: 0, until: 60_000 })
    assert.deepEqual(published, [
      [
        "local.opencode.input.seen",
        {
          source: "afk",
          at: "1970-01-01T00:00:00.000Z",
          until: "1970-01-01T00:01:00.000Z",
        },
      ],
    ])
    await sb.stop()
  })
})
