import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { Bridge, type BridgeEvent, type Host } from "./bridge.ts"
import { parseButtons } from "./buttons.ts"
import { parseConfig, type Config } from "./config.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { startSb, type SbModule } from "./sb.ts"
import { sleep } from "./util.ts"

const file = (name: string) => ({
  file: name,
  status: "modified" as const,
  additions: 2,
  deletions: 1,
  patch: "diff --git a/" + name + " b/" + name + "\n@@ -0,0 +1 @@\n+x",
})

type Run = { command(c: unknown): Promise<void> }

async function rig(more: Record<string, unknown> = {}, ...watch: [boolean?]) {
  const cfg = parseConfig({
    ...more,
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
    },
    transport: "sb",
    sb: { module: "/m.ts", socketDir: "/s" },
  }) as Config
  const prompts: string[] = []
  const state = { files: [] as ReturnType<typeof file>[] }
  const logged: string[] = []
  let broken = false
  const host: Host = {
    session: async (id) => ({ id, directory: "/w/shop", title: "Fix" }),
    root: (id) => id,
    replyForm: async () => {},
    prompt: async (_id, text) => void prompts.push(text),
    interrupt: async () => true,
    busy: () => false,
    diff: async () => state.files,
  }
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  const on = watch.length ? watch[0] : true
  router.set("root", on)
  const bridge = new Bridge(cfg, host, [], new PendingStore(), router)
  const published: [string, Record<string, unknown>][] = []
  const hosts: Run[] = []
  const mod = {
    socketCore: () => ({}),
    startBridgeClient: () => ({
      publish: async (type: string, data: Record<string, unknown>) =>
        void published.push([type, data]),
      answered: async () => {},
      view: async () => [],
      stop: async () => {},
    }),
    BridgeReader: class {
      constructor(o: { host: Run }) {
        hosts.push(o.host)
      }
      async stop() {}
    },
  } as unknown as SbModule
  const sb = (await startSb({
    cfg,
    actions: bridge.actions,
    card: (s, what) => bridge.cardCommand(s, what),
    fields: () => bridge.cardFields(),
    log: (event) => void logged.push(event),
    load: async () => mod,
    excluded: async (s) => {
      if (broken) throw new Error("no host")
      return bridge.excluded(s)
    },
    schedule: () => () => {},
  }))!
  bridge.onTurn((t) => sb.turn(t))
  bridge.onStatus((s) => sb.status(s))
  bridge.onFiles(sb.files)
  bridge.start()
  if (on) await bridge.setChat("root", true)
  const ev = async (type: string, data: Record<string, unknown> = {}) => {
    await bridge.onEvent({
      type,
      data: { sessionID: "root", ...data },
    } as unknown as BridgeEvent)
    await sleep(10)
  }
  const turn = async (text = "Done.\n\nAll green.") => {
    state.files = []
    await ev("session.execution.started")
    state.files = [file("a.ts")]
    await ev("session.text.ended", {
      assistantMessageID: "m1",
      ordinal: 0,
      text,
    })
    await ev("session.execution.succeeded")
  }
  const of = (type: string) =>
    published.filter(([t]) => t === "local.opencode." + type).map(([, d]) => d)
  const tap = async (name: string) => {
    published.length = 0
    await hosts[0]!.command({
      session: "root",
      name,
      args: [],
      by: "op",
      card: true,
    })
    await sleep(10)
  }
  const stop = async () => {
    await bridge.stop()
    await sb.stop()
  }
  const breaks = (on: boolean) => void (broken = on)
  return {
    router,
    bridge,
    ev,
    turn,
    tap,
    of,
    prompts,
    published,
    stop,
    logged,
    breaks,
  }
}

describe("bridge: sb card buttons run", () => {
  it("publishes no status when the exclusion lookup fails, and still the turn after it", async () => {
    const r = await rig()
    await sleep(10) // the status of chat going on
    r.published.length = 0
    r.breaks(true)
    await r.ev("session.execution.started")
    assert.deepEqual(r.of("session.status"), [])
    assert.ok(r.logged.includes("sb_excluded_failed"), String(r.logged))
    r.breaks(false)
    await r.turn()
    assert.equal(r.of("turn.card").length, 1)
    await r.stop()
  })

  it("publishes the card with its summary, file names and buttons", async () => {
    const r = await rig()
    await r.turn()
    const card = r.of("turn.card")[0]!
    assert.equal(card.summary, "All green.")
    assert.deepEqual(card.file_names, ["a.ts"])
    assert.deepEqual(card.commands, [
      "diff",
      "continue",
      "qa",
      "update",
      "stop",
    ])
    await r.stop()
  })

  it("masks a key block with a blank line before cutting the summary", async () => {
    const r = await rig()
    await r.turn(
      [
        "The key:",
        "",
        "-----BEGIN RSA " + "PRIVATE KEY-----",
        "Proc-Type: 4,ENCRYPTED",
        "",
        "c2VjcmV0a2V5bWF0ZXJpYWw",
        "-----END RSA " + "PRIVATE KEY-----",
      ].join("\n"),
    )
    assert.doesNotMatch(String(r.of("turn.card")[0]!.summary), /c2VjcmV0/)
    await r.stop()
  })

  it("publishes no text and no card of a chat-off session's turn", async () => {
    const r = await rig()
    await r.bridge.setChat("root", false)
    r.published.length = 0
    await r.turn()
    assert.deepEqual(r.of("turn.card"), [])
    assert.deepEqual(r.of("turn.text"), [])
    await r.stop()
  })

  it("runs each button and answers with a file or a notice", async () => {
    const r = await rig()
    await r.turn()
    await r.tap("diff")
    assert.ok(r.of("session.notice").length + r.of("file.send").length > 0)
    await r.tap("continue")
    assert.deepEqual(r.prompts, ["continue"])
    assert.equal(r.of("session.notice")[0]!.text, "Sent: continue.")
    await r.tap("stop")
    assert.match(String(r.of("session.notice")[0]!.text), /Stopped/)
    await r.bridge.setChat("root", false)
    await r.tap("continue")
    assert.equal(r.prompts.length, 1)
    assert.match(String(r.of("session.notice")[0]!.text), /Chat is off/)
    await r.stop()
  })

  it("publishes the lines of the card that the button settings name", async () => {
    const r = await rig()
    const b = parseButtons(
      '{"version":1,"surfaces":{"status_card":{"fields":["session"]}}}',
    )
    assert.ok("buttons" in b)
    r.bridge.setButtons(b.buttons)
    await r.ev("session.execution.started")
    const text = String(r.of("session.status").at(-1)!.text)
    assert.match(text, /🆔/)
    assert.doesNotMatch(text, /📌|📁|🕐/)
    await r.stop()
  })

  it("publishes the status as the session changes, busy while it works", async () => {
    const r = await rig()
    await r.ev("session.execution.started")
    const working = r.of("session.status").at(-1)!
    assert.equal(working.busy, true)
    assert.equal(working.closed, false)
    assert.equal(working.title, "shop · Fix")
    assert.match(String(working.text), /Working/)
    assert.doesNotMatch(String(working.text), /<b>/)
    await r.ev("session.execution.succeeded")
    const idle = r.of("session.status").at(-1)!
    assert.equal(idle.busy, false)
    assert.equal(idle.closed, undefined)
    await r.stop()
  })

  it("publishes no title of a session turned off or left out by the rules", async () => {
    for (const [rules, on] of [
      [undefined, false],
      [[{ directory: "/w/other" }], undefined],
    ] as const) {
      const r = await rig(rules && { rules }, on)
      await r.turn()
      assert.deepEqual(r.of("session.status"), [], String(on))
      await r.stop()
    }
  })

  it("only winds down the card of a session turned off after it was shown", async () => {
    const r = await rig()
    await r.ev("session.execution.started")
    const working = r.of("session.status").at(-1)!
    await r.bridge.setChat("root", false)
    await sleep(10)
    r.published.length = 0
    r.bridge.setWatch("root", "off")
    await sleep(10)
    await r.turn()
    const after = r.of("session.status")
    assert.equal(after.length, 1)
    // the text it was last shown with, no longer busy
    assert.equal(after[0]!.busy, false)
    assert.equal(after[0]!.title, working.title)
    assert.doesNotMatch(String(after[0]!.text), /Idle/)
    await r.stop()
  })
})
