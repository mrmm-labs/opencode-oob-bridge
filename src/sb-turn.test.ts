import assert from "node:assert/strict"
import { describe, it, mock } from "node:test"

import {
  Bridge,
  type BridgeEvent,
  type Host,
  type TurnReport,
} from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { kindOf, startSb, turnText, type Sb, type SbModule } from "./sb.ts"
import { sleep } from "./util.ts"

const SECRET = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"
const file = (name: string, a: number, d: number) => ({
  file: name,
  status: "modified" as const,
  additions: a,
  deletions: d,
  patch: "",
})

async function rig(o: { chat?: boolean; stream?: boolean } = {}) {
  const cfg = parseConfig({
    chat: { stream: o.stream ?? false },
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
  const delta = async (text: string, msg = "m1") => {
    await ev("session.text.delta", {
      assistantMessageID: msg,
      ordinal: 0,
      delta: text,
    })
    await sleep(5)
  }
  return { bridge, ev, turn, delta, out, state }
}

const said = (out: TurnReport[]) =>
  out.map(({ turn, text, final }) => ({ turn, text, final }))

describe("sb streams and attaches long replies", () => {
  it("publishes the growing text at most once per 2 s, then the whole of it", async () => {
    const r = await rig({ stream: true })
    await r.ev("session.execution.started")
    await r.delta("Looking")
    await r.delta(" at it")
    r.state.now += 2000
    await r.delta(" now")
    assert.deepEqual(said(r.out), [
      { turn: "m1", text: "Looking", final: false },
      { turn: "m1", text: "Looking at it now", final: false },
    ])
    // Over the plugin's three messages: it makes reply.md from the text it is given, so the text stays whole.
    const long = "word ".repeat(4000).trim()
    await r.ev("session.text.ended", {
      assistantMessageID: "m1",
      ordinal: 0,
      text: long,
    })
    await r.ev("session.execution.succeeded")
    assert.deepEqual(said(r.out).at(-1), {
      turn: "m1",
      text: long,
      final: undefined,
    })
    await r.bridge.stop()
  })

  it("keeps a partial to one message, so no file is made while it grows", async () => {
    const r = await rig({ stream: true })
    await r.ev("session.execution.started")
    await r.delta("token " + SECRET + " " + "😀".repeat(5000))
    const t = r.out[0].text!
    assert.equal([...t].length, 3002)
    assert.ok(t.endsWith("\n…") && t.isWellFormed())
    assert.ok(!t.includes(SECRET))
    await r.bridge.stop()
  })

  it("leaves each step's message whole when the next step starts", async () => {
    const r = await rig({ stream: true })
    await r.ev("session.execution.started")
    await r.delta("First")
    await r.delta(" step")
    await r.delta("Second", "m2")
    assert.deepEqual(said(r.out), [
      { turn: "m1", text: "First", final: false },
      { turn: "m1", text: "First step", final: true },
      { turn: "m2", text: "Second", final: false },
    ])
    await r.bridge.stop()
  })

  it("settles what was streamed when the turn fails or is interrupted", async () => {
    for (const end of ["failed", "interrupted"]) {
      const r = await rig({ stream: true })
      await r.ev("session.execution.started")
      await r.delta("Half")
      await r.delta(" done")
      await r.ev("session.execution." + end)
      const last = r.out.findLast((t) => t.text)!
      assert.equal(last.text, "Half done", end)
      assert.equal(last.turn, "m1", end)
      await r.bridge.stop()
    }
  })

  it("publishes no partial with chat off", async () => {
    const r = await rig({ chat: false, stream: true })
    await r.ev("session.execution.started")
    await r.delta("Hi")
    assert.deepEqual(r.out, [])
    await r.bridge.stop()
  })
  it("rewrites tables for a phone, and holds one back until it is whole", async () => {
    const r = await rig({ stream: true })
    const head =
      "| Lines changed | Week of 14 Dec | Week of 21 Dec |\n|---|---|---|\n"
    const row = "| up to 30 | 8 min | 15 min |"
    const shown =
      "Lines changed:\n\n**up to 30**\nWeek of 14 Dec: 8 min\nWeek of 21 Dec: 15 min"
    await r.ev("session.execution.started")
    await r.delta(head.slice(0, 20))
    assert.deepEqual(said(r.out), [], "nothing to show yet")
    r.state.now += 2000
    await r.delta(head.slice(20) + row)
    assert.deepEqual(said(r.out), [])
    r.state.now += 2000
    await r.delta("\n\nDone.")
    assert.deepEqual(said(r.out), [
      { turn: "m1", text: `${shown}\n\nDone.`, final: false },
    ])
    await r.delta("Next", "m2")
    assert.equal(r.out[1].text, `${shown}\n\nDone.`)
    await r.bridge.stop()

    const whole = await rig()
    await whole.turn({ text: head + row, ms: 60_000 })
    const last = whole.out.at(-1)!
    assert.equal(last.text, shown)
    assert.ok(!last.card?.summary?.includes("|"), last.card?.summary)
    await whole.bridge.stop()
  })

  it("sends a table as it was when its blocks would pass what a turn can carry", async () => {
    const r = await rig()
    const text = `| ${"h".repeat(500)} | ${"g".repeat(500)} |\n|---|---|\n${"| 1 | 2 |\n".repeat(900)}`
    await r.turn({ text })
    assert.equal(r.out.at(-1)!.text, text.trim())
    await r.bridge.stop()
  })
})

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
    const r = await rig()
    await r.turn({})
    assert.deepEqual(r.out, [])
    await r.turn({ files: [file("a.ts", 3, 1), file("b.ts", 2, 0)], ms: 4000 })
    await r.ev("session.execution.succeeded")
    await r.turn({ ms: 25_000, end: "failed" })
    assert.deepEqual(
      r.out.map((t) => t.card && { ...t.card, summary: undefined }),
      [
        {
          outcome: "done",
          seconds: 4,
          files: 2,
          added: 5,
          removed: 1,
          file_names: ["a.ts", "b.ts"],
          summary: undefined,
          commands: ["diff", "continue", "qa", "update", "stop"],
        },
        {
          outcome: "failed",
          seconds: 25,
          summary: undefined,
          commands: ["diff", "continue", "qa", "update", "stop"],
        },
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
    // A partial goes as one, and what follows it waits for it.
    published.length = 0
    await Promise.all([
      sb.turn({ session: "root", turn: "t2", text: "Look", final: false }),
      sb.turn({ session: "root", turn: "t2", text: "Looked" }),
    ])
    assert.deepEqual(
      published.map(([, d]) => d),
      [
        { session: "root", turn: "t2", text: "Look", final: false },
        { session: "root", turn: "t2", text: "Looked", final: true },
      ],
    )
    fail = true
    await sb.turn(report)
    assert.ok(logs.length > 0)
    assert.ok(!JSON.stringify(logs).includes("secret words"))
    await sb.stop()
  })
})

// The operator's night is 22:00 to 08:00 in Europe/Paris: only approvals, questions and failures sound.
describe("sb quiet hours", () => {
  async function sent(
    at: string,
    features = ["silent_event"],
    more?: (sb: Sb) => Promise<unknown>,
    notices: Record<string, unknown>[] = [],
  ) {
    const out: [string, boolean][] = []
    const mod: SbModule = {
      socketCore: () => ({ state: async () => ({ features }) }),
      startBridgeClient: () => ({
        publish: async (t, d, o) => {
          out.push([t, o?.silent === true])
          if (t === "local.opencode.session.notice") {
            assert.equal(o, undefined)
            notices.push(d as Record<string, unknown>)
          }
        },
        answered: async () => {},
        view: async () => [],
        stop: async () => {},
      }),
      BridgeReader: class {
        stop = async () => {}
      },
    }
    const cfg = parseConfig({
      transport: "sb",
      sb: { module: "/m.ts", socketDir: "/s" },
      quiet: {
        from: "22:00",
        to: "08:00",
        timezone: "Europe/Paris",
        breakthrough: ["permission", "question", "failed"],
      },
      channels: {
        ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
      },
    }) as Config
    const host = { root: (id: string) => id } as unknown as Host
    const bridge = new Bridge(
      cfg,
      host,
      [],
      new PendingStore(),
      new Router(cfg, async () => true),
      () => Date.parse(at),
    )
    const sb = (await startSb({
      cfg,
      actions: {} as never,
      log: () => {},
      load: async () => mod,
      schedule: () => () => {},
      quiet: (kind) => bridge.quietFor(kind),
    }))!
    for (const outcome of ["done", "failed"] as const)
      await sb.turn({
        session: "root",
        turn: outcome,
        text: "words",
        card: { outcome, seconds: 30 },
      })
    await more?.(sb)
    return out
  }
  const loud = [
    ["local.opencode.turn.text", false],
    ["local.opencode.turn.card", false],
    ["local.opencode.turn.text", false],
    ["local.opencode.turn.card", false],
  ]
  const night = [
    ["local.opencode.turn.text", true],
    ["local.opencode.turn.card", true],
    ["local.opencode.turn.text", true],
    ["local.opencode.turn.card", false],
  ]
  for (const [name, at, want] of [
    ["the last minute before", "2026-12-28T21:59:00+01:00", loud],
    ["the first minute", "2026-12-28T22:00:00+01:00", night],
    ["after midnight", "2026-12-29T03:00:00+01:00", night],
    ["the last minute", "2026-12-29T07:59:00+01:00", night],
    ["the end", "2026-12-29T08:00:00+01:00", loud],
  ] as const)
    it(name, async () => assert.deepEqual(await sent(at), want))

  // A notice carries its own mark in its data, which every core takes: never the envelope's.
  it("a notice is silent at night unless it is a permission or a failure", async () => {
    const got: Record<string, unknown>[] = []
    await sent(
      "2026-12-29T03:00:00+01:00",
      [],
      async (sb) => {
        await sb.onEvent(
          {
            type: "permission.asked",
            data: { id: "p1", sessionID: "root", action: "bash" },
          } as never,
          "root",
        )
        await sb.files.notice("root", "the session failed", false)
        await sb.files.notice("root", "a reply to a command")
      },
      got,
    )
    assert.deepEqual(
      got.map((n) => n.silent),
      [undefined, undefined, true],
    )
  })

  it("what did not work counts as a failure", () => {
    for (const data of [
      { outcome: "failed" },
      { state: "failed" },
      { ok: false },
    ])
      assert.equal(kindOf("local.opencode.any", data), "failed")
    assert.equal(
      kindOf("local.opencode.command.reply", { ok: true }),
      "finished",
    )
  })

  it("sends no mark to a core that would refuse it", async () =>
    assert.deepEqual(await sent("2026-12-29T03:00:00+01:00", []), loud))
  it("sends the text as it was when the rewrite of a table throws", async () => {
    const table = "| Boom | b |\n|---|---|\n| 1 | 2 |"
    const real = String.prototype.matchAll
    const broken = mock.method(
      String.prototype,
      "matchAll",
      function (this: string, re: RegExp) {
        if (String(this) === " Boom | b |") throw new RangeError("too much")
        return real.call(this, re)
      },
    )
    try {
      const r = await rig({ stream: true })
      await r.ev("session.execution.started")
      await r.delta(table + "\n\nDone.")
      assert.equal(r.out[0]?.text, table + "\n\nDone.")
      await r.bridge.stop()

      const whole = await rig()
      await whole.turn({ text: table, ms: 60_000 })
      assert.equal(whole.out.at(-1)?.text, table)
      assert.ok(whole.out.at(-1)?.card)
      await whole.bridge.stop()
      assert.ok(broken.mock.callCount() > 0)
    } finally {
      broken.mock.restore()
    }
  })

  it("sends the text of a turn that fails while only a table was written", async () => {
    const r = await rig({ stream: true })
    await r.ev("session.execution.started")
    await r.delta("| a | b |\n|---|---|\n| 1 | 2 |")
    assert.deepEqual(said(r.out), [])
    await r.ev("session.execution.failed")
    await sleep(5)
    assert.match(r.out.at(-1)?.text ?? "", /^```\na {2}b\n/)
    await r.bridge.stop()
  })

  it("keeps the code fence lines out of the card's summary", async () => {
    const r = await rig()
    await r.turn({
      text: "See:\n\n| a | b |\n|---|---|\n| 1 | 2 |",
      ms: 60_000,
    })
    assert.equal(r.out.at(-1)?.card?.summary, "a  b\n─  ─\n1  2")
    await r.bridge.stop()
  })
})
