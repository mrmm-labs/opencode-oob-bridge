import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { Bridge, type BridgeEvent, type Host } from "./bridge.ts"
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
  let refused = false
  const host: Host = {
    session: async (id) =>
      id.startsWith("kid")
        ? {
            id,
            parentID: "root",
            agent: "explore",
            directory: "/w/shop",
            title: "Find the cache (@explore subagent)",
          }
        : { id, directory: "/w/shop", title: "Fix" },
    root: (id) => (id.startsWith("kid") ? "root" : id),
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
      publish: async (type: string, data: Record<string, unknown>) => {
        if (refused) throw new Error("no core")
        published.push([type, data])
      },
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
    log: (event) => void logged.push(event),
    load: async () => mod,
    excluded: async (s) => {
      if (broken) throw new Error("no host")
      return bridge.excluded(s)
    },
    lead: (s) => bridge.leadOf(s),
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
  const refuse = (on: boolean) => void (refused = on)
  return {
    router,
    bridge,
    sb,
    refuse,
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

describe("bridge: sb subagent cards", () => {
  const kids = async (more: Record<string, unknown> = {}) => {
    const r = await rig(more)
    r.bridge.subDebounceMs = 1
    r.bridge.subGapMs = 1
    const kid = (
      type: string,
      data: Record<string, unknown> = {},
      id = "kid1",
    ) => r.ev(type, { sessionID: id, ...data })
    const cards = () =>
      r.of("turn.text").filter((d) => String(d.turn).startsWith("sub_"))
    return { ...r, kid, cards }
  }
  const secret = "ghp_" + "a".repeat(36)

  it("keeps one card per subagent: one turn key of the root, never final", async () => {
    const r = await kids()
    await r.kid("session.execution.started")
    await r.kid("session.tool.input.started", { name: "shell" })
    await r.kid("session.text.ended", {
      assistantMessageID: "m1",
      ordinal: 0,
      text: "Token " + secret,
    })
    await r.kid("session.execution.succeeded")
    const all = r.cards()
    assert.deepEqual(
      new Set(all.map((d) => [d.session, d.turn, d.final].join())),
      new Set(["root,sub_kid1,false"]),
    )
    assert.equal(
      all[0]!.text,
      "🔎 explore: Find the cache\n🟢 running · under 1 min",
    )
    assert.ok(all.some((d) => String(d.text).endsWith("\nRunning a command")))
    assert.match(String(all.at(-1)!.text), /\n✅ done · .*\nToken /)
    assert.ok(all.every((d) => !String(d.text).includes(secret)))
    await r.stop()
  })

  it("has a card of its own for each, and none while chat is off or cards are", async () => {
    const r = await kids()
    await r.kid("session.execution.started")
    await r.kid("session.execution.started", {}, "kid2")
    assert.deepEqual(
      r.cards().map((d) => [d.turn, String(d.text).split("\n")[0]]),
      [
        ["sub_kid1", "🔎 explore: Find the cache"],
        ["sub_kid2", "🔎 explore #2: Find the cache"],
      ],
    )
    await r.bridge.setChat("root", false)
    r.published.length = 0
    await r.kid("session.execution.succeeded")
    assert.deepEqual(r.cards(), [])
    await r.stop()
    const off = await kids({ cards: false })
    await off.kid("session.execution.started")
    assert.deepEqual(off.cards(), [])
    await off.stop()
  })

  it("says that it waits while a question of it is open", async () => {
    const r = await kids()
    await r.kid("session.execution.started")
    await r.ev("form.created", {
      form: {
        id: "f1",
        sessionID: "kid1",
        metadata: { kind: "question" },
        fields: [{ key: "q0", type: "string", description: "Which?" }],
      },
    })
    await sleep(30)
    assert.match(String(r.cards().at(-1)!.text), /⏳ waiting for an answer/)
    await r.ev("form.replied", { id: "f1", sessionID: "kid1" })
    await sleep(30)
    assert.match(String(r.cards().at(-1)!.text), /🟢 running/)
    await r.stop()
  })

  it("does not edit sooner than the gap, and then shows the latest", async () => {
    const r = await kids()
    r.bridge.subGapMs = 120
    await r.kid("session.execution.started")
    for (const name of ["read", "grep", "shell"])
      await r.kid("session.tool.input.started", { name })
    assert.equal(r.cards().length, 1)
    await sleep(200)
    assert.equal(r.cards().length, 2)
    assert.match(String(r.cards()[1]!.text), /Running a command/)
    await r.stop()
  })

  it("sends the outcome again when the core did not take it", async () => {
    const r = await kids()
    await r.kid("session.execution.started")
    r.bridge.subGapMs = 20
    r.refuse(true)
    await r.kid("session.execution.succeeded")
    r.refuse(false)
    r.published.length = 0
    await sleep(80)
    assert.match(String(r.cards()[0]?.text), /✅ done/)
    await r.stop()
  })

  it("leads a question, a permission and the notice of one with icon and name", async () => {
    const form = {
      type: "form.created",
      data: {
        form: {
          id: "f1",
          sessionID: "kid1",
          title: "Cache",
          metadata: { kind: "question" },
          fields: [{ key: "q0", type: "string", description: "Which?" }],
        },
      },
    } as unknown as BridgeEvent
    const perm = {
      type: "permission.asked",
      data: { id: "p1", sessionID: "kid1", action: "shell", resources: ["ls"] },
    } as unknown as BridgeEvent
    const off = await kids()
    await off.sb.onEvent(form, "root")
    await off.sb.onEvent(perm, "root")
    assert.equal(off.of("question.asked")[0]!.title, "🔎 explore · Cache")
    await off.stop() // a stop sends the notice still held
    assert.match(
      String(off.of("session.notice")[0]!.text),
      /^🔎 explore needs permission: shell\n/,
    )
    const on = await kids({ permissions: { remote: "once" } })
    await on.sb.onEvent(perm, "root")
    assert.equal(on.of("permission.asked")[0]!.action, "🔎 explore · shell")
    await on.stop()
  })

  it("leaves what the session itself asks as it was", async () => {
    const r = await kids()
    await r.sb.onEvent(
      {
        type: "permission.asked",
        data: {
          id: "p1",
          sessionID: "root",
          action: "shell",
          resources: ["ls"],
        },
      } as unknown as BridgeEvent,
      "root",
    )
    await r.stop()
    assert.match(
      String(r.of("session.notice")[0]!.text),
      /^Needs permission: shell\n/,
    )
  })
})
