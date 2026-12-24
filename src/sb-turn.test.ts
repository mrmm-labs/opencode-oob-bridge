import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  Bridge,
  type BridgeEvent,
  type Host,
  type TurnReport,
} from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { startSb, turnText, type SbModule } from "./sb.ts"
import { sleep } from "./util.ts"

const SECRET = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"
const file = (name: string, a: number, d: number) => ({
  file: name,
  status: "modified" as const,
  additions: a,
  deletions: d,
  patch: "",
})

async function rig(o: { chat?: boolean } = {}) {
  const cfg = parseConfig({
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
    },
  }) as Config
  const state = { files: [] as ReturnType<typeof file>[], now: 1000 }
  const host: Host = {
    session: async (id) => ({ id, directory: "/w/shop", title: "Fix" }),
    root: (id) => (id === "sub" ? "root" : id),
    replyForm: async () => {},
    prompt: async () => {},
    interrupt: async () => true,
    busy: () => false,
    diff: async () => state.files,
  }
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  router.set("root", true)
  const bridge = new Bridge(
    cfg,
    host,
    [],
    new PendingStore(),
    router,
    () => state.now,
  )
  const out: TurnReport[] = []
  bridge.onTurn(async (t) => void out.push(t))
  bridge.start()
  if (o.chat !== false) await bridge.setChat("root", true)
  const ev = (type: string, data: Record<string, unknown> = {}) =>
    bridge.onEvent({
      type,
      data: { sessionID: "root", ...data },
    } as unknown as BridgeEvent)
  const turn = async (t: {
    text?: string
    files?: ReturnType<typeof file>[]
    ms?: number
    end?: "succeeded" | "failed" | "interrupted"
  }) => {
    await ev("session.execution.started")
    await sleep(5)
    state.files = t.files ?? []
    state.now += t.ms ?? 1000
    if (t.text)
      await ev("session.text.ended", {
        assistantMessageID: "m1",
        ordinal: 0,
        text: t.text,
      })
    await ev("session.execution." + (t.end ?? "succeeded"))
  }
  return { bridge, ev, turn, out }
}

describe("turn reports for the core", () => {
  it("reports the final text once, under the session id, redacted", async () => {
    const r = await rig()
    await r.turn({ text: "Done. token " + SECRET })
    await r.ev("session.execution.succeeded")
    assert.equal(r.out.length, 1)
    assert.equal(r.out[0].session, "root")
    assert.match(r.out[0].text!, /^Done\. token /)
    assert.ok(!r.out[0].text!.includes(SECRET))
    assert.equal(r.out[0].card, undefined)
    await r.bridge.stop()
  })

  it("reports nothing when chat is off", async () => {
    const r = await rig({ chat: false })
    await r.turn({ text: "Hi" })
    assert.deepEqual(r.out, [])
    await r.bridge.stop()
  })

  it("reports no text for a failed or interrupted turn", async () => {
    const r = await rig()
    await r.turn({ text: "partial", end: "failed" })
    await r.turn({ text: "partial", end: "interrupted" })
    assert.deepEqual(r.out, [])
    await r.bridge.stop()
  })

  it("reports a card with the turn's numbers, once, for changes or a long turn only", async () => {
    const r = await rig({ chat: false })
    await r.turn({})
    assert.deepEqual(r.out, [])
    await r.turn({ files: [file("a.ts", 3, 1), file("b.ts", 2, 0)], ms: 4000 })
    await r.ev("session.execution.succeeded")
    await r.turn({ ms: 25_000, end: "failed" })
    assert.deepEqual(
      r.out.map((t) => t.card),
      [
        { outcome: "done", seconds: 4, files: 2, added: 5, removed: 1 },
        { outcome: "failed", seconds: 25 },
      ],
    )
    assert.notEqual(r.out[0].turn, r.out[1].turn)
    await r.bridge.stop()
  })
})

describe("turn reports published under sb", () => {
  it("cuts nothing up to 100000 characters, however many bytes or UTF-16 units they take", () => {
    for (const rune of ["€", "😀"]) {
      for (const n of [99_999, 100_000]) {
        const text = rune.repeat(n)
        assert.equal(turnText(text), text)
      }
    }
  })

  it("past 100000 characters says first and last that it is cut, with the length", () => {
    for (const rune of ["€", "😀"]) {
      const t = turnText(rune.repeat(100_001))
      assert.equal([...t].length, 100_000)
      assert.ok(t.startsWith("⚠️ Cut: this reply has 100001 characters"))
      assert.match(t, /\n…\(truncated\)$/)
      assert.ok(t.isWellFormed())
    }
  })

  it("publishes turn.text then turn.card, and never logs the text", async () => {
    const published: [string, unknown][] = []
    const logs: unknown[] = []
    let fail = false
    const mod: SbModule = {
      socketCore: (e) => e,
      startBridgeClient: () => ({
        publish: async (t, d) => {
          if (fail) throw new Error("down")
          published.push([t, d])
        },
        answered: async () => {},
        view: async () => [],
        stop: async () => {},
      }),
      BridgeReader: class {
        stop = async () => {}
      },
    }
    const sb = (await startSb({
      cfg: parseConfig({
        transport: "sb",
        sb: { module: "/m.ts", socketDir: "/s" },
        channels: {
          ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
        },
      }) as Config,
      actions: {} as never,
      log: (...a) => void logs.push(a),
      load: async () => mod,
      schedule: () => () => {},
    }))!
    const report: TurnReport = {
      session: "root",
      turn: "t1",
      text: "secret words",
      card: { outcome: "done", seconds: 30 },
    }
    await sb.turn(report)
    assert.deepEqual(published, [
      [
        "local.opencode.turn.text",
        { session: "root", turn: "t1", text: "secret words", final: true },
      ],
      [
        "local.opencode.turn.card",
        { session: "root", turn: "t1", outcome: "done", seconds: 30 },
      ],
    ])
    fail = true
    await sb.turn(report)
    assert.ok(logs.length > 0)
    assert.ok(!JSON.stringify(logs).includes("secret words"))
    await sb.stop()
  })
})
