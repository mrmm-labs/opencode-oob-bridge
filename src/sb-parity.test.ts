/** The same sessions through the Telegram connector and through transport `sb`: what the core is told must match what direct mode does. */
import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it, type TestContext } from "node:test"

import {
  Bridge,
  type BridgeEvent,
  type Host,
  type SessionInfo,
} from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { fakeTelegram } from "./connectors/fake-telegram.test-util.ts"
import {
  TelegramConnector,
  type TelegramOptions,
} from "./connectors/telegram.ts"
import type { Connector } from "./connectors/types.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { startSb, type SbModule } from "./sb.ts"
import { sleep } from "./util.ts"

const COLORS = [7322096, 16766590, 13338331, 9367192, 16749490, 16478047]
const NOON = Date.UTC(2026, 0, 15, 12)

type Setup = {
  session?: Partial<SessionInfo>
  /** Of the Telegram channel, as written in the config file. */
  telegram?: Record<string, unknown>
  config?: Record<string, unknown>
  chat?: boolean
  /** The operator is at the Mac, as far as the bridge knows. */
  here?: boolean
  /** `/oob on` or `off` for the session; `null` leaves it to the rules. */
  on?: boolean | null
}

async function open(t: TestContext, transport: "direct" | "sb", o: Setup) {
  const cfg = parseConfig({
    channels: {
      telegram: { token: { env: "X" }, chatId: "4242", ...o.telegram },
    },
    ...o.config,
    ...(transport === "sb"
      ? { transport, sb: { module: "/m.ts", socketDir: "/s" } }
      : {}),
  }) as Config
  assert.ok(!("error" in cfg), JSON.stringify(cfg))
  const info: SessionInfo = {
    id: "ses_root",
    agent: "reviewer",
    directory: "/w/shop",
    title: "Fix",
    viewed: false,
    ...o.session,
  }
  const host: Host = {
    session: async () => info,
    root: (id) => id,
    replyForm: async () => {},
    prompt: async () => {},
    busy: () => false,
  }
  const router = new Router(cfg, async () => true)
  router.setAfk(o.here ? "off" : "on", Infinity)
  if (o.on !== null) router.set(info.id, o.on ?? true)
  const tg = await fakeTelegram()
  tg.forum = true
  const dir = await mkdtemp(join(tmpdir(), "oobb-parity-"))
  const channels: Connector[] =
    transport === "sb"
      ? []
      : [
          new TelegramConnector({
            ...(cfg.channels.telegram!.options as TelegramOptions),
            token: async () => tg.token,
            chatId: "4242",
            apiBase: tg.url,
            topicsFile: join(dir, "topics.json"),
            offsetFile: join(dir, "offset.json"),
            pollSeconds: 1,
            backoff: { min: 10, max: 40 },
            rate: { gapMs: 0, perMinute: 600 },
          }),
        ]
  const bridge = new Bridge(
    cfg,
    host,
    channels,
    new PendingStore(),
    router,
    () => NOON,
  )
  const published: [string, Record<string, unknown>][] = []
  let refused = false
  const mod = {
    socketCore: () => ({}),
    startBridgeClient: () => ({
      publish: async (type: string, data: Record<string, unknown>) => {
        if (refused) throw new Error("no")
        published.push([type.slice(15), data])
      },
      answered: async () => {},
      view: async () => [],
      stop: async () => {},
    }),
    BridgeReader: class {
      async stop() {}
    },
  } as unknown as SbModule
  if (transport === "sb") {
    const sb = (await startSb({
      cfg,
      actions: bridge.actions,
      chats: () => bridge.chatSessions(),
      log: () => {},
      load: async () => mod,
      excluded: (s, asked) => bridge.excluded(s, asked),
      schedule: () => () => {},
    }))!
    bridge.onTurn((t) => sb.turn(t))
    bridge.onStatus((s) => sb.status(s))
    bridge.onFiles(sb.files)
  }
  bridge.start()
  t.after(async () => {
    await bridge.stop()
    await tg.close()
  })
  if (o.chat) assert.ok((await bridge.setChat(info.id, true)).ok)
  const ev = (type: string, data: Record<string, unknown>) =>
    bridge.onEvent({ type, data } as unknown as BridgeEvent)
  return {
    tg,
    bridge,
    info,
    statuses: () =>
      published.filter(([t]) => t === "session.status").map(([, d]) => d),
    async fail() {
      await ev("session.execution.started", { sessionID: info.id })
      await ev("session.execution.failed", {
        sessionID: info.id,
        error: { type: "unknown", message: "boom at line 7" },
      })
    },
    refuse: (on: boolean) => void (refused = on),
    replies: () =>
      published.filter(([t]) => t === "command.reply").map(([, d]) => d),
    notices: () =>
      published.filter(([t]) => t === "session.notice").map(([, d]) => d),
    /** A turn starts and asks: enough for a topic, and for a status. */
    async ask() {
      await ev("session.execution.started", { sessionID: info.id })
      await ev("form.created", {
        form: {
          id: "frm_1",
          sessionID: info.id,
          title: "Questions",
          metadata: { kind: "question" },
          fields: [
            {
              key: "q0",
              type: "string",
              description: "Deploy?",
              options: [{ label: "Yes" }, { label: "No" }],
            },
          ],
        },
      })
    },
    typed: () =>
      ev("session.inbox.enqueued", {
        sessionID: info.id,
        inboxID: "i1",
        item: { type: "user", payload: { text: "typed here" } },
      }),
  }
}

const until = async (ok: () => boolean, what: string) => {
  const end = Date.now() + 2000
  while (!ok() && Date.now() < end) await sleep(5)
  assert.ok(ok(), "timed out: " + what)
}

describe("transport sb tells the core what direct mode does: the topic", () => {
  const icons = { "^rev": "🔥", shop: "🚀" }
  const rows: [
    name: string,
    setup: Setup,
    want: { shared?: string; icon?: string },
  ][] = [
    ["a headless session", {}, { shared: "shop · agents" }],
    ["one a TUI viewed", { session: { viewed: true } }, {}],
    ["one with chat on", { chat: true }, {}],
    ["a host that cannot tell", { session: { viewed: undefined } }, {}],
    [
      "headless sessions with a topic each",
      { telegram: { topics: { headless: "session" } } },
      {},
    ],
    [
      "an icon for the agent",
      { session: { viewed: true }, telegram: { icons } },
      { icon: "🔥" },
    ],
    [
      "a shared topic takes the project's icon, not an agent's",
      { telegram: { icons } },
      { shared: "shop · agents", icon: "🚀" },
    ],
    [
      "a value that is no emoji is passed over",
      {
        session: { viewed: true },
        telegram: { icons: { "^rev": "reviewer", shop: "🚀" } },
      },
      { icon: "🚀" },
    ],
    [
      "a pattern that does not compile",
      { session: { viewed: true }, telegram: { icons: { "(": "🔥" } } },
      {},
    ],
    [
      "another project",
      { session: { directory: "/w/docs" }, telegram: { icons } },
      { shared: "docs · agents" },
    ],
  ]
  for (const [name, setup, want] of rows)
    it(name, async (t) => {
      const direct = await open(t, "direct", setup)
      await direct.ask()
      const topics = () => direct.tg.of("createForumTopic").map((c) => c.body)
      await until(() => topics().length > 0, "a topic")
      const topic = topics()[0]
      const core = await open(t, "sb", setup)
      await core.ask()
      await until(() => core.statuses().length > 0, "a status")
      const status = core.statuses().at(-1)!
      const { shared, icon } = status
      assert.deepEqual(
        { shared, icon },
        { shared: want.shared, icon: want.icon },
      )
      const project = setup.session?.directory?.slice(3) ?? "shop"
      assert.equal(topic.name, shared ?? `${project} · Fix`)
      assert.equal(topic.icon_color, COLORS[(status.seed as number) % 6])
      if (icon) {
        const sticker = { "🔥": "e2", "🚀": "e6" }[icon as string]
        assert.equal(topic.icon_custom_emoji_id, sticker)
      }
    })

  it("leaves the shared name out once chat is on, and sets it again after", async (t) => {
    const r = await open(t, "sb", {})
    await r.ask()
    await until(() => r.statuses().length > 0, "a status")
    await r.bridge.setChat(r.info.id, true)
    await until(() => !r.statuses().at(-1)!.shared, "a topic of its own")
    await r.bridge.setChat(r.info.id, false)
    await until(() => !!r.statuses().at(-1)!.shared, "the shared topic")
  })

  it("leaves out a name the core would refuse, and never cuts it", async (t) => {
    const r = await open(t, "sb", {
      session: { directory: "/w/" + "x".repeat(125) },
    })
    await r.ask()
    await until(() => r.statuses().length > 0, "a status")
    assert.ok(!("shared" in r.statuses().at(-1)!))
  })
})

describe("transport sb tells the core what direct mode does: the sound", () => {
  type Rig = Awaited<ReturnType<typeof open>>
  const stalled = (r: Rig) =>
    r.bridge.stalled(r.info.id, { pending: 1, minutes: 5 })
  const note = (loud: boolean) => (r: Rig) =>
    r.bridge.nightNote(r.info.id, "note", "night", loud)
  const loud = { messages: { notice: { priority: 4 } } }
  const quiet = { quiet: { from: "11:00", to: "13:00", timezone: "UTC" } }
  const rows: [string, Setup, (r: Rig) => unknown, boolean][] = [
    ["a prompt typed at the Mac", {}, (r) => r.typed(), true],
    ["the same with loud notices", { config: loud }, (r) => r.typed(), true],
    ["a quiet night note", {}, note(false), true],
    ["a loud night note", {}, note(true), false],
    ["a loud night note in quiet hours", { config: quiet }, note(true), false],
    ["a stuck session", {}, stalled, true],
    ["a stuck session, loud notices", { config: loud }, stalled, false],
    [
      "a stuck session, loud notices, in quiet hours",
      { config: { ...loud, ...quiet } },
      stalled,
      true,
    ],
  ]
  for (const [name, setup, act, silent] of rows)
    it(name, async (t) => {
      const direct = await open(t, "direct", { ...setup, chat: true })
      const before = direct.tg.of("sendMessage").length
      await act(direct)
      const sent = () => direct.tg.of("sendMessage").slice(before)
      const said = /typed here|night|has waited/
      const line = () => sent().find((c) => said.test(c.body.text))
      await until(() => !!line(), "a message")
      assert.equal(line()!.body.disable_notification, silent, "direct")
      const core = await open(t, "sb", { ...setup, chat: true })
      await act(core)
      await until(() => core.notices().length > 0, "a notice")
      const { silent: got, text } = core.notices()[0]!
      assert.match(String(text), said)
      // the field is left out, not false
      assert.equal(got, silent || undefined, "core")
    })

  it("an alert that is over: direct mode edits it without a sound", async (t) => {
    const r = await open(t, "sb", { chat: true, config: loud })
    await stalled(r)
    await r.bridge.alertGone(r.info.id)
    assert.deepEqual(
      r.notices().map((n) => n.silent),
      [undefined, true],
    )
  })
})

describe("sb parity: the daily digest", () => {
  it("goes to General, and is tried again when the core did not take it", async (t) => {
    const core = await open(t, "sb", { config: { digest: { at: "08:00" } } })
    await core.ask()
    await until(() => core.statuses().length > 0, "a status")
    core.refuse(true)
    await core.bridge.digestTick()
    assert.deepEqual(core.replies(), [])
    core.refuse(false)
    await Promise.all([core.bridge.digestTick(), core.bridge.digestTick()])
    const [d, ...more] = core.replies()
    assert.match(String(d?.text), /^Digest\n[^]*Waiting on you/)
    assert.deepEqual(
      { ...d, id: "", text: "" },
      { id: "", command: "digest", ok: true, text: "", place: "general" },
    )
    await core.bridge.digestTick()
    assert.deepEqual([more, core.replies().length], [[], 1])
  })
})

describe("sb parity: a turn that failed", () => {
  const quiet = { from: "00:00", to: "23:59", timezone: "UTC" }
  const rows: [string, Setup, unknown[]][] = [
    ["is told with a sound", { chat: true }, [undefined]],
    [
      "is told with a sound in quiet hours",
      { chat: true, config: { quiet: { ...quiet, breakthrough: ["failed"] } } },
      [undefined],
    ],
    [
      "is told silently when quiet hours hold failures back",
      { chat: true, config: { quiet: { ...quiet, breakthrough: [] } } },
      [true],
    ],
    ["is told with a sound with chat off", {}, [undefined]],
    [
      "is told while the operator is at the Mac: the core decides away",
      { here: true },
      [undefined],
    ],
    [
      "is not told of a session chat.deny blocks",
      { config: { chat: { deny: [{ agent: "reviewer" }] } } },
      [],
    ],
    [
      "is not told of a session chat.deny blocks while the operator is at the Mac",
      { here: true, config: { chat: { deny: [{ agent: "reviewer" }] } } },
      [],
    ],
  ]
  for (const [name, setup, want] of rows)
    it(name, async (t) => {
      const core = await open(t, "sb", setup)
      await core.fail()
      const told = core.notices()
      assert.deepEqual(
        told.map((n) => n.silent),
        want,
      )
      for (const n of told) assert.match(String(n.text), /failed/i)
    })

  const off: [string, Setup, string | undefined][] = [
    ["says the project and the title", {}, "shop · session failed\nFix"],
    [
      "says no title when titles are redacted",
      { config: { redact: "title" }, session: { title: "Secret" } },
      "shop · session failed\n(details hidden, open OpenCode)",
    ],
    [
      "is not sent with notify.failed false",
      { telegram: { notify: { failed: false } } },
      undefined,
    ],
    ["is not sent for a session turned off", { on: false }, undefined],
    [
      "is not sent for a session the rules leave out",
      { on: null, config: { rules: [{ agent: "builder" }] } },
      undefined,
    ],
  ]
  for (const [name, setup, want] of off)
    it(`with chat off, ${name}, as direct does`, async (t) => {
      const core = await open(t, "sb", setup)
      await core.fail()
      assert.deepEqual(
        core.notices().map((n) => n.text),
        want === undefined ? [] : [want],
      )
      assert.deepEqual(core.replies(), [])
      if (want === undefined) {
        const here = await open(t, "sb", { ...setup, here: true })
        await here.fail()
        assert.deepEqual(here.notices(), [], "at the Mac")
      }
      const direct = await open(t, "direct", setup)
      await direct.fail()
      const pushed = direct.tg
        .of("sendMessage")
        .filter((m) => /session failed|<b>Failed/.test(JSON.stringify(m)))
      assert.equal(pushed.length > 0, want !== undefined)
      assert.doesNotMatch(JSON.stringify(pushed), /Secret|boom/)
    })
})
