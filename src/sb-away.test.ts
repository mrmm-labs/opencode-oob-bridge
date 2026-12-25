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
    ...more,
    chat: { stream: false },
    away: { lock: true, sleep: true },
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
    },
  }) as Config
  const state = { now: 100_000, locked: false }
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

// homelab-central-chat D16: the Mac core alone decides away.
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

  it("reports nothing of a chat-off session the rules leave out, here or away", async () => {
    for (const [directory, reported] of [
      ["/w/other", false],
      ["/w/shop", true],
    ] as const) {
      const r = await rig({
        rules: [{ directory }],
        turnCard: { minSeconds: 0 },
      })
      await r.bridge.setChat("root", false)
      r.router.input("tui")
      await r.turn("Done")
      assert.equal(r.turns.length > 0, reported, `here, ${directory}`)
      r.turns.length = 0
      r.state.now += 3_600_000
      assert.equal(r.router.away(), true)
      await r.turn("Done")
      assert.equal(r.turns.length > 0, reported, `away, ${directory}`)
      await r.bridge.stop()
    }
    // a chat is the operator's own yes: the rules do not leave it out
    const r = await rig({ rules: [{ directory: "/w/other" }] })
    r.router.input("tui")
    await r.turn("Done")
    assert.equal(r.turns.at(-1)?.text, "Done")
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
