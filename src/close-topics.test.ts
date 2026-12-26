import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import {
  Bridge,
  type BridgeEvent,
  type Host,
  type SessionInfo,
} from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { fakeTelegram } from "./connectors/fake-telegram.test-util.ts"
import { TelegramConnector } from "./connectors/telegram.ts"
import { flushLog } from "./logger.ts"
import { PendingStore, type Pending } from "./pending.ts"
import { Router } from "./routing.ts"

const CHAT = 4242

const info = (id: string, over: Partial<SessionInfo> = {}): SessionInfo => ({
  id,
  agent: "reviewer",
  directory: "/w/shop",
  title: id,
  viewed: false,
  ...over,
})

async function rig(
  o: {
    sessions: SessionInfo[]
    topics?: Record<string, { thread: number; name?: string }>
    busy?: string[]
    pending?: string
    headless?: "project" | "session"
    close?: boolean
    gapMs?: number
  } = { sessions: [] },
) {
  const tg = await fakeTelegram()
  tg.forum = true
  const dir = await mkdtemp(join(tmpdir(), "oobb-close-"))
  const topicsFile = join(dir, "topics.json")
  if (o.topics) await writeFile(topicsFile, JSON.stringify(o.topics))
  const table = new Map(o.sessions.map((s) => [s.id, s]))
  const busy = new Set(o.busy ?? [])
  const host: Host = {
    session: async (id) => table.get(id),
    root: (id) => {
      let cur = id
      for (let i = 0; i < 8 && table.get(cur)?.parentID; i++)
        cur = table.get(cur)!.parentID!
      return cur
    },
    replyForm: async () => {},
    prompt: async () => {},
    busy: (id) => busy.has(id),
  }
  const channel = new TelegramConnector({
    token: async () => tg.token,
    chatId: String(CHAT),
    apiBase: tg.url,
    topicsFile,
    offsetFile: join(dir, "offset.json"),
    pollSeconds: 1,
    backoff: { min: 10, max: 40 },
    rate: { gapMs: o.gapMs ?? 0, perMinute: 600 },
    topics: {
      headless: o.headless ?? "session",
      ...(o.close === undefined ? {} : { closeHeadless: o.close }),
    },
  })
  const cfg = parseConfig({
    channels: { telegram: { token: { env: "X" } } },
  }) as Config
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  const store = new PendingStore()
  if (o.pending)
    store.put({
      id: "p1",
      kind: "question",
      requestID: "r1",
      sessionID: o.pending,
      rootSessionID: o.pending,
      title: "Q",
      askedAt: Date.now(),
      state: "pending",
    } as Pending)
  const bridge = new Bridge(cfg, host, [channel], store, router, Date.now)
  bridge.start()
  const ev = (type: string, sessionID: string, data: object = {}) =>
    bridge.onEvent({
      type,
      data: { sessionID, ...data },
    } as unknown as BridgeEvent)
  return {
    tg,
    channel,
    bridge,
    busy,
    table,
    topicsFile,
    ev,
    closes: () => tg.of("closeForumTopic").map((c) => c.body.message_thread_id),
    reopens: () =>
      tg.of("reopenForumTopic").map((c) => c.body.message_thread_id),
    /** The topics file once every save has landed. */
    async saved() {
      await channel.settled()
      return JSON.parse(await readFile(topicsFile, "utf8"))
    },
    async quiet() {
      await new Promise((r) => setTimeout(r, 300))
    },
    async done() {
      assert.equal(tg.of("deleteForumTopic").length, 0, "never deletes")
      await bridge.stop()
      await tg.close()
    },
  }
}

async function withLog<T>(fn: (lines: () => Promise<any[]>) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "oobb-close-log-"))
  const file = join(dir, "log.jsonl")
  const old = process.env.OPENCODE_OOB_BRIDGE_LOG
  process.env.OPENCODE_OOB_BRIDGE_LOG = file
  try {
    return await fn(async () => {
      await flushLog()
      return (await readFile(file, "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    })
  } finally {
    if (old === undefined) delete process.env.OPENCODE_OOB_BRIDGE_LOG
    else process.env.OPENCODE_OOB_BRIDGE_LOG = old
  }
}

const key = (id: string) => `${CHAT}:${id}`

describe("the sweep at start", () => {
  it("closes the topics of idle headless sessions and leaves the others", async () => {
    await withLog(async (lines) => {
      const r = await rig({
        sessions: [
          info("ses_a"),
          info("ses_b"),
          info("ses_viewed", { viewed: true }),
          info("ses_child", { parentID: "ses_a" }),
          info("ses_busy"),
          info("ses_ask"),
        ],
        busy: ["ses_busy"],
        pending: "ses_ask",
        topics: {
          [key("ses_a")]: { thread: 11, name: "shop · reviewer-1" },
          [key("ses_b")]: { thread: 12 },
          [key("ses_viewed")]: { thread: 13 },
          [key("ses_child")]: { thread: 14 },
          [key("ses_busy")]: { thread: 15 },
          [key("ses_ask")]: { thread: 16 },
          [key("ses_gone")]: { thread: 17 },
          [key("shared:shop")]: { thread: 18 },
        },
      })
      await r.tg.waitFor(() => r.closes().length >= 2 || undefined)
      await r.quiet()
      assert.deepEqual(r.closes().sort(), [11, 12])
      const saved = await r.saved()
      assert.equal(saved[key("ses_a")].closed, true)
      assert.equal(saved[key("ses_viewed")].closed, undefined)
      assert.equal(r.tg.of("editForumTopic").length, 0, "no rename")
      const closed = (await lines()).filter(
        (l) => l.event === "telegram_topic_closed",
      )
      assert.deepEqual(closed.map((l) => [l.session, l.thread, l.why]).sort(), [
        ["ses_a", 11, "start"],
        ["ses_b", 12, "start"],
      ])
      await r.done()
    })
  })

  it("does not close a topic twice, and does nothing when closing is off", async () => {
    const r = await rig({
      sessions: [info("ses_a")],
      topics: { [key("ses_a")]: { thread: 11 } },
    })
    await r.tg.waitFor(() => r.closes()[0])
    await r.bridge.sweepTopics()
    assert.deepEqual(r.closes(), [11])
    await r.done()
    const off = await rig({
      sessions: [info("ses_a")],
      topics: { [key("ses_a")]: { thread: 11 } },
      close: false,
    })
    await off.quiet()
    assert.deepEqual(off.closes(), [])
    await off.done()
  })

  it("a close that fails is logged and left", async () => {
    await withLog(async (lines) => {
      const r = await rig({
        sessions: [info("ses_a")],
        topics: { [key("ses_a")]: { thread: 11 } },
      })
      r.tg.fail("closeForumTopic", 400, { description: "not enough rights" })
      await r.tg.waitFor(() => r.closes()[0])
      await r.quiet()
      const saved = await r.saved()
      assert.equal(saved[key("ses_a")].closed, undefined)
      assert.ok(
        (await lines()).some((l) => l.event === "telegram_topic_close_failed"),
      )
      await r.done()
    })
  })
})

describe("the topics file", () => {
  it("stays valid when many saves run at once", async () => {
    const r = await rig({ sessions: [] })
    const ch = r.channel as unknown as {
      topics?: Map<string, { thread: number; name?: string }>
      loadTopics(): Promise<Map<string, { thread: number; name?: string }>>
      saveTopics(): Promise<void>
    }
    ch.topics = await ch.loadTopics()
    // A long snapshot saved, then a short one: unserialized writes leave the long one's tail.
    for (let i = 0; i < 40; i++) {
      ch.topics.set(key("big"), { thread: 1, name: "x".repeat(60_000) })
      const long = ch.saveTopics()
      ch.topics.delete(key("big"))
      const short = ch.saveTopics()
      await Promise.all([long, short])
      JSON.parse(await readFile(r.topicsFile, "utf8"))
    }
    await r.done()
  })
})

describe("a session that ends", () => {
  it("closes its topic, then reopens it on a new turn", async () => {
    await withLog(async (lines) => {
      const r = await rig({ sessions: [info("ses_a")] })
      await r.ev("session.execution.started", "ses_a")
      await r.tg.waitFor(() => r.tg.of("createForumTopic")[0])
      assert.deepEqual(r.closes(), [], "working: left open")
      await r.ev("session.execution.succeeded", "ses_a")
      await r.tg.waitFor(() => r.closes()[0])
      const thread = r.closes()[0]
      await r.ev("session.execution.started", "ses_a")
      await r.tg.waitFor(() => r.reopens()[0])
      assert.deepEqual(r.reopens(), [thread])
      const saved = await r.saved()
      assert.equal(saved[key("ses_a")].closed, undefined)
      const events = (await lines())
        .filter((l) => /^telegram_topic_(closed|reopened)$/.test(l.event))
        .map((l) => [l.event, l.session, l.thread])
      assert.deepEqual(events, [
        ["telegram_topic_closed", "ses_a", thread],
        ["telegram_topic_reopened", "ses_a", thread],
      ])
      await r.done()
    })
  })

  it("a late edit of the idle card does not reopen it", async () => {
    const r = await rig({ sessions: [info("ses_a")] })
    await r.ev("session.execution.started", "ses_a")
    await r.tg.waitFor(() => r.tg.of("createForumTopic")[0])
    await r.ev("session.execution.succeeded", "ses_a")
    await r.tg.waitFor(() => r.closes()[0])
    await r.ev("session.renamed", "ses_a", { title: "new title" })
    await r.quiet()
    assert.deepEqual(r.reopens(), [])
    await r.done()
  })

  it("is not closed when a TUI has viewed the session, or the host says it works", async () => {
    const r = await rig({
      sessions: [info("ses_v", { viewed: true }), info("ses_w")],
      busy: ["ses_w"],
    })
    for (const id of ["ses_v", "ses_w"]) {
      await r.ev("session.execution.started", id)
      await r.ev("session.execution.succeeded", id)
    }
    await r.quiet()
    assert.deepEqual(r.closes(), [])
    await r.done()
  })

  it("closing off: nothing is closed", async () => {
    const r = await rig({ sessions: [info("ses_a")], close: false })
    await r.ev("session.execution.started", "ses_a")
    await r.tg.waitFor(() => r.tg.of("createForumTopic")[0])
    await r.ev("session.execution.succeeded", "ses_a")
    await r.quiet()
    assert.deepEqual(r.closes(), [])
    await r.done()
  })

  it("a topic shared by headless sessions is never closed", async () => {
    const r = await rig({ sessions: [info("ses_a")], headless: "project" })
    await r.ev("session.execution.started", "ses_a")
    await r.ev("session.execution.succeeded", "ses_a")
    await r.quiet()
    assert.deepEqual(r.closes(), [])
    await r.done()
  })
})

describe("a shared agents topic", () => {
  const H = 3_600_000
  const tidy = (r: Awaited<ReturnType<typeof rig>>, apply: boolean) =>
    r.bridge.tidyTopics({ apply, idleHours: 24, source: "rpc" })
  let n = 0
  /** A headless agent asks, then the question is cancelled: something was posted, nothing waits. */
  const post = async (
    r: Awaited<ReturnType<typeof rig>>,
    sessionID: string,
  ) => {
    const id = "frm_" + ++n
    const asked = r.tg.of("sendMessage").length
    await r.bridge.onEvent({
      type: "form.created",
      data: {
        form: {
          id,
          sessionID,
          title: "Questions",
          metadata: { kind: "question" },
          fields: [{ key: "q0", type: "string", description: "Deploy?" }],
        },
      },
    } as unknown as BridgeEvent)
    await r.tg.waitFor(() => r.tg.of("sendMessage")[asked])
    await r.bridge.onEvent({
      type: "form.cancelled",
      data: { id, sessionID },
    } as unknown as BridgeEvent)
  }
  const line = (t: string) =>
    t.split("\n").find((l) => l.includes("shop · agents")) ?? ""

  it("is closed by /topics once its agents are idle, and reopened by the next post", async () => {
    const r = await rig({
      sessions: [info("ses_a", { activeAt: Date.now() - 48 * H })],
      headless: "project",
    })
    await post(r, "ses_a")
    const thread = (await r.saved())[key("agents/shop")].thread
    assert.match(line((await tidy(r, false)).text), /agents idle (2 d|48 h)/)
    const out = await tidy(r, true)
    assert.equal(out.ok, true, out.text)
    assert.deepEqual(r.closes(), [thread])
    assert.equal((await r.saved())[key("agents/shop")].closed, true)
    await post(r, "ses_a")
    assert.deepEqual(r.reopens(), [thread])
    await r.done()
  })

  it("is kept while an agent of the project is recent or working", async () => {
    const r = await rig({
      sessions: [info("ses_a", { activeAt: Date.now() - 2 * H })],
      headless: "project",
    })
    await post(r, "ses_a")
    assert.match(line((await tidy(r, false)).text), /active 2 h ago/)
    r.table.get("ses_a")!.activeAt = Date.now() - 48 * H
    r.busy.add("ses_a")
    assert.match(line((await tidy(r, false)).text), /working/)
    await tidy(r, true)
    assert.deepEqual(r.closes(), [])
    await r.done()
  })

  it("one no agent posts to (an old worktree's) is closed, and reopened when written in", async () => {
    const r = await rig({
      sessions: [],
      headless: "project",
      topics: {
        [key("agents/shop.feat-x")]: {
          thread: 40,
          name: "shop.feat-x · agents",
        },
      },
    })
    const dry = await tidy(r, false)
    assert.match(dry.text, /shop\.feat-x · agents: no live agent/)
    await tidy(r, true)
    assert.deepEqual(r.closes(), [40])
    r.tg.message(CHAT, "hello", undefined, 40)
    await r.tg.waitFor(() => r.reopens()[0])
    assert.deepEqual(r.reopens(), [40])
    await r.done()
  })
})

describe("a close Telegram refuses", () => {
  const topics = { [key("ses_a")]: { thread: 11, name: "shop · reviewer-1" } }
  /** Viewed, so the sweep at start leaves it to the test. */
  const viewed = () => [info("ses_a", { viewed: true })]
  const failures = (lines: any[]) =>
    lines.filter((l) => l.event === "telegram_topic_close_failed")

  it("a topic that is gone is forgotten after one call, and the next message opens a new one", async () => {
    const r = await rig({ sessions: viewed(), topics })
    r.tg.fail("closeForumTopic", 400, {
      description: "Bad Request: TOPIC_ID_INVALID",
    })
    for (let i = 0; i < 4; i++) await r.channel.closeTopic("ses_a", "idle")
    assert.deepEqual(r.closes(), [11])
    assert.equal((await r.saved())[key("ses_a")], undefined)
    assert.deepEqual(await r.channel.topicSessions(), [])

    await r.bridge.onEvent({
      type: "form.created",
      data: {
        form: {
          id: "frm_gone",
          sessionID: "ses_a",
          title: "Questions",
          metadata: { kind: "question" },
          fields: [{ key: "q0", type: "string", description: "Deploy?" }],
        },
      },
    } as unknown as BridgeEvent)
    const sent = await r.tg.waitFor(() => r.tg.of("sendMessage")[0])
    assert.equal(r.tg.of("createForumTopic").length, 1)
    const thread = (await r.saved())[key("ses_a")].thread
    assert.notEqual(thread, 11)
    assert.equal(sent.body.message_thread_id, thread)
    await r.done()
  })

  it("a queued close is still sent while the person is present", async () => {
    await withLog(async (lines) => {
      const r = await rig({
        sessions: [...viewed(), info("ses_b", { viewed: true })],
        topics: { ...topics, [key("ses_b")]: { thread: 12 } },
        gapMs: 200,
      })
      // The first call takes the free slot of the send budget; the second waits in its queue.
      await r.channel.closeTopic("ses_b", "tidy")
      r.channel.mute(() => true)
      const waiting = r.channel.closeTopic("ses_a", "tidy")
      await r.quiet()
      r.channel.hush()
      assert.deepEqual(await waiting, { ok: true })
      assert.deepEqual(r.closes(), [12, 11])
      assert.equal((await r.saved())[key("ses_a")].closed, true)
      assert.deepEqual(failures(await lines()), [])
      await r.done()
    })
  })

  it("logs a refused close with a fixed reason, never the server's text", async () => {
    await withLog(async (lines) => {
      const r = await rig({ sessions: viewed(), topics })
      const real = (r.channel as any).fetch
      const broken = (err: Error) => (url: string, init: RequestInit) =>
        url.endsWith("/closeForumTopic") ? Promise.reject(err) : real(url, init)
      const cases: Array<[string, () => void]> = [
        ["rate limited", () => r.tg.fail("closeForumTopic", 429)],
        ["no permission", () => r.tg.fail("closeForumTopic", 403)],
        [
          "no permission",
          () =>
            r.tg.fail("closeForumTopic", 400, {
              description: "Bad Request: CHAT_ADMIN_REQUIRED",
            }),
        ],
        [
          "refused by Telegram",
          () =>
            r.tg.fail("closeForumTopic", 400, {
              description: "Bad Request: chat 4242 secret words",
            }),
        ],
        ["Telegram had an error", () => r.tg.fail("closeForumTopic", 502)],
        [
          "Telegram could not be reached",
          () => ((r.channel as any).fetch = broken(new Error("read RESET"))),
        ],
        [
          "no bot token",
          () => {
            ;(r.channel as any).fetch = real
            ;(r.channel as any).opts.token = async () => undefined
          },
        ],
      ]
      for (const [reason, refuse] of cases) {
        refuse()
        assert.deepEqual(await r.channel.closeTopic("ses_a", "tidy"), {
          ok: false,
          reason,
        })
      }
      const logged = failures(await lines())
      assert.deepEqual(
        logged.map((l) => l.reason),
        cases.map(([reason]) => reason),
      )
      assert.doesNotMatch(JSON.stringify(logged), /4242|secret|RESET|HTTP/)
      await r.done()
    })
  })

  it("a tidy close that is not done is logged with why", async () => {
    await withLog(async (lines) => {
      const r = await rig({ sessions: viewed(), topics })
      r.tg.forum = false
      await r.channel.closeTopic("ses_a", "tidy")
      await r.channel.closeTopic("ses_none", "tidy")
      assert.deepEqual(
        failures(await lines()).map((l) => [l.session, l.reason]),
        [
          ["ses_a", "the chat has no topics, or could not be read"],
          ["ses_none", "no open topic is recorded"],
        ],
      )
      await r.done()
    })
  })

  it("any other error is logged and tried again", async () => {
    await withLog(async (lines) => {
      const r = await rig({ sessions: viewed(), topics })
      r.tg.fail("closeForumTopic", 500)
      assert.equal((await r.channel.closeTopic("ses_a", "idle")).ok, false)
      const real = (r.channel as any).fetch
      // Twice: a call on a dead connection is sent once more.
      let resets = 2
      ;(r.channel as any).fetch = (url: string, init: RequestInit) =>
        url.endsWith("/closeForumTopic") && resets-- > 0
          ? Promise.reject(new Error("read ECONNRESET"))
          : real(url, init)
      assert.equal((await r.channel.closeTopic("ses_a", "idle")).ok, false)
      assert.equal((await r.channel.closeTopic("ses_a", "idle")).ok, true)
      assert.equal(failures(await lines()).length, 2)
      assert.equal((await r.saved())[key("ses_a")].closed, true)
      await r.done()
    })
  })
})
