// Direct mode (no turn sink): the Telegram calls a streamed answer makes, written down call by call.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Bridge, type BridgeEvent, type Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { fakeTelegram } from "./connectors/fake-telegram.test-util.ts"
import { TelegramConnector } from "./connectors/telegram.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { sleep } from "./util.ts"

// The status card prints a clock time.
process.env.TZ = "Europe/Paris"

const CHAT = 4242
/** Polling and the typing dots run on their own timers. */
const NOISE = ["getUpdates", "sendChatAction"]

/** A long string as its ends, length and digest, so the expected calls stay readable and exact. */
const brief = (v: unknown): unknown => {
  if (typeof v === "string")
    return v.length <= 80
      ? v
      : `${v.slice(0, 24)}…${v.slice(-16)} [${v.length} ${createHash("sha256").update(v).digest("hex").slice(0, 8)}]`
  if (Array.isArray(v)) return v.map(brief)
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, brief(x)]))
  return v
}

async function rig(
  o: { stream?: boolean; draft?: boolean; rules?: unknown[] } = {},
) {
  const tg = await fakeTelegram()
  tg.forum = !o.draft
  const clock = { t: 1_000_000 }
  const dir = await mkdtemp(join(tmpdir(), "oobb-direct-"))
  const channel = new TelegramConnector({
    token: async () => tg.token,
    chatId: String(CHAT),
    apiBase: tg.url,
    topicsFile: join(dir, "topics.json"),
    offsetFile: join(dir, "offset.json"),
    pollSeconds: 1,
    backoff: { min: 10, max: 40 },
    now: () => clock.t,
    typingMs: 60_000,
    draft: o.draft ?? false,
    draftRefreshMs: 60_000,
  })
  const cfg = parseConfig({
    channels: { telegram: { token: { env: "X" } } },
    chat: { queueSteerSeconds: 0, stream: o.stream ?? true },
    rules: o.rules ?? [],
  }) as Config
  const host: Host = {
    session: async (id) => ({ id, directory: "/w/shop", title: "Fix" }),
    root: (id) => id,
    replyForm: async () => {},
    prompt: async () => {},
    busy: () => false,
  }
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  const bridge = new Bridge(
    cfg,
    host,
    [channel],
    new PendingStore(),
    router,
    () => clock.t,
  )
  bridge.start()
  const seen = () => tg.calls.filter((c) => !NOISE.includes(c.method))
  const quiet = async () => {
    for (let n = -1; n !== seen().length; ) {
      n = seen().length
      await sleep(400)
    }
  }
  assert.equal((await bridge.setChat("root", true)).ok, true)
  await quiet()
  const from = seen().length
  const ev = async (type: string, data: Record<string, unknown> = {}) => {
    await bridge.onEvent({
      type,
      data: { sessionID: "root", ...data },
    } as unknown as BridgeEvent)
  }
  const text = async (kind: "delta" | "ended", msg: string, value: string) => {
    clock.t += 2000
    await ev("session.text." + kind, {
      assistantMessageID: msg,
      ordinal: 0,
      [kind === "delta" ? "delta" : "text"]: value,
    })
    await quiet()
  }
  const end = async (outcome: string) => {
    clock.t += 2000
    await ev("session.execution." + outcome)
    await quiet()
  }
  const calls = async () => {
    // A draft id is random: the drafts are numbered in the order they appear.
    const drafts: number[] = []
    const numbered = (body: any) => {
      if (body.draft_id === undefined) return body
      if (!drafts.includes(body.draft_id)) drafts.push(body.draft_id)
      return { ...body, draft_id: drafts.indexOf(body.draft_id) + 1 }
    }
    const out = seen()
      .slice(from)
      .map((c) => [c.method, brief(numbered(c.body))])
    await bridge.stop()
    await tg.close()
    return out
  }
  await ev("session.execution.started")
  await quiet()
  return { text, end, calls, bridge, clock, ev, quiet }
}

const long = Array.from(
  { length: 200 },
  (_, i) => `line ${i} ${"word ".repeat(15)}`,
).join("\n")

const scenarios = {
  "two steps, the second too long for three messages": async () => {
    const r = await rig()
    await r.text("delta", "m1", "Looking")
    await r.text("delta", "m1", " at it")
    await r.text("ended", "m1", "Looking at it")
    await r.text("delta", "m2", "Done.\n")
    await r.text("delta", "m2", long)
    await r.text("ended", "m2", "Done.\n" + long)
    await r.end("succeeded")
    return r.calls()
  },
  "a failed turn": async () => {
    const r = await rig()
    await r.text("delta", "m1", "Half")
    await r.text("delta", "m1", " done")
    await r.end("failed")
    return r.calls()
  },
  "an interrupted turn": async () => {
    const r = await rig()
    await r.text("delta", "m1", "Half")
    await r.text("delta", "m1", " done")
    await r.end("interrupted")
    return r.calls()
  },
  "chat.stream off": async () => {
    const r = await rig({ stream: false })
    await r.text("delta", "m1", "Hello")
    await r.text("ended", "m1", "Hello there")
    await r.end("succeeded")
    return r.calls()
  },
  "a private chat with drafts": async () => {
    const r = await rig({ draft: true })
    await r.text("delta", "m1", "Hello")
    await r.text("delta", "m1", " there")
    await r.text("ended", "m1", "Hello there")
    await r.end("succeeded")
    return r.calls()
  },
}

/** Recorded from the commit before partial reports existed (f74525b). */
const EXPECTED: Record<string, unknown> = {
  "two steps, the second too long for three messages": [
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 501,
        text: "⏱ auto · 💬 on — 🟢 <b>W…in away\n🕐 01:16 [124 e75dfe31]",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "⏹ Interrupt",
                callback_data: "b:interrupt:3a7902d95573",
              },
            ],
            [
              {
                text: "QA",
                callback_data: "b:qa:f91389cc35f2",
              },
              {
                text: "Update",
                callback_data: "b:update:b3c656eed6f7",
              },
            ],
            [
              {
                text: "🛑 Stop chat",
                callback_data: "chatoff",
              },
            ],
          ],
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "Looking",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
        disable_notification: true,
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 502,
        text: "Looking at it",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "Done.",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
        disable_notification: true,
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 503,
        text: "Done.\nline 0 word word w…d word word word [3774 a919f8d9]",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "line 45 word word word w…d word word word [3778 c4e2d6ca]",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
        disable_notification: true,
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "line 90 word word word w…d word word word [3728 59f681ab]",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
        disable_notification: true,
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 501,
        text: "⏱ auto · 💬 on — 💤 <b>I…in away\n🕐 01:16 [127 6dfcb1d8]",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "QA",
                callback_data: "b:qa:f91389cc35f2",
              },
              {
                text: "Update",
                callback_data: "b:update:b3c656eed6f7",
              },
            ],
            [
              {
                text: "🛑 Stop chat",
                callback_data: "chatoff",
              },
            ],
          ],
        },
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 503,
        text: "Done.\nline 0 word word w…d word word word [3942 44d72093]",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "line 47 word word word w…d word word word [3946 ed099080]",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "line 94 word word word w…d word word word [3987 bac7894d]",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
    [
      "sendDocument",
      {
        multipart: true,
        fields: {
          chat_id: "4242",
          message_thread_id: "9001",
          caption: "📄 Full reply",
          document:
            "Done.\nline 0 word word w…d word word word [16894 316164d8]",
        },
      },
    ],
  ],
  "a failed turn": [
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 501,
        text: "⏱ auto · 💬 on — 🟢 <b>W…in away\n🕐 01:16 [124 e75dfe31]",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "⏹ Interrupt",
                callback_data: "b:interrupt:3a7902d95573",
              },
            ],
            [
              {
                text: "QA",
                callback_data: "b:qa:f91389cc35f2",
              },
              {
                text: "Update",
                callback_data: "b:update:b3c656eed6f7",
              },
            ],
            [
              {
                text: "🛑 Stop chat",
                callback_data: "chatoff",
              },
            ],
          ],
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "Half",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
        disable_notification: true,
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 502,
        text: "Half done",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 501,
        text: "⏱ auto · 💬 on — ❌ <b>Fa…in away\n🕐 01:16 [128 25242bf5]",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "QA",
                callback_data: "b:qa:f91389cc35f2",
              },
              {
                text: "Update",
                callback_data: "b:update:b3c656eed6f7",
              },
            ],
            [
              {
                text: "🛑 Stop chat",
                callback_data: "chatoff",
              },
            ],
          ],
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "❌ <b>Failed</b> · <i>shop</i>\n⏱ 6s",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
        disable_notification: false,
      },
    ],
  ],
  "an interrupted turn": [
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 501,
        text: "⏱ auto · 💬 on — 🟢 <b>W…in away\n🕐 01:16 [124 e75dfe31]",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "⏹ Interrupt",
                callback_data: "b:interrupt:3a7902d95573",
              },
            ],
            [
              {
                text: "QA",
                callback_data: "b:qa:f91389cc35f2",
              },
              {
                text: "Update",
                callback_data: "b:update:b3c656eed6f7",
              },
            ],
            [
              {
                text: "🛑 Stop chat",
                callback_data: "chatoff",
              },
            ],
          ],
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "Half",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
        disable_notification: true,
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 502,
        text: "Half done",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 501,
        text: "⏱ auto · 💬 on — 💤 <b>I…in away\n🕐 01:16 [127 6dfcb1d8]",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "QA",
                callback_data: "b:qa:f91389cc35f2",
              },
              {
                text: "Update",
                callback_data: "b:update:b3c656eed6f7",
              },
            ],
            [
              {
                text: "🛑 Stop chat",
                callback_data: "chatoff",
              },
            ],
          ],
        },
      },
    ],
  ],
  "chat.stream off": [
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 501,
        text: "⏱ auto · 💬 on — 🟢 <b>W…in away\n🕐 01:16 [124 e75dfe31]",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "⏹ Interrupt",
                callback_data: "b:interrupt:3a7902d95573",
              },
            ],
            [
              {
                text: "QA",
                callback_data: "b:qa:f91389cc35f2",
              },
              {
                text: "Update",
                callback_data: "b:update:b3c656eed6f7",
              },
            ],
            [
              {
                text: "🛑 Stop chat",
                callback_data: "chatoff",
              },
            ],
          ],
        },
      },
    ],
    [
      "editMessageText",
      {
        chat_id: "4242",
        message_id: 501,
        text: "⏱ auto · 💬 on — 💤 <b>I…in away\n🕐 01:16 [127 6dfcb1d8]",
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "QA",
                callback_data: "b:qa:f91389cc35f2",
              },
              {
                text: "Update",
                callback_data: "b:update:b3c656eed6f7",
              },
            ],
            [
              {
                text: "🛑 Stop chat",
                callback_data: "chatoff",
              },
            ],
          ],
        },
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        message_thread_id: 9001,
        text: "Hello there",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
  ],
  "a private chat with drafts": [
    [
      "sendMessageDraft",
      {
        chat_id: "4242",
        draft_id: 1,
        text: "Hello",
        parse_mode: "HTML",
      },
    ],
    [
      "sendMessageDraft",
      {
        chat_id: "4242",
        draft_id: 1,
        text: "Hello there",
        parse_mode: "HTML",
      },
    ],
    [
      "sendMessageDraft",
      {
        chat_id: "4242",
        draft_id: 1,
        text: "Hello there",
        parse_mode: "HTML",
      },
    ],
    [
      "sendMessage",
      {
        chat_id: "4242",
        text: "Hello there",
        parse_mode: "HTML",
        link_preview_options: {
          is_disabled: true,
        },
      },
    ],
  ],
}

describe("direct mode streams the same Telegram calls", () => {
  for (const [name, run] of Object.entries(scenarios))
    it(name, async () => {
      assert.deepEqual(await run(), EXPECTED[name])
    })
})

describe("direct mode publishes nothing of a turn after its session is left out", () => {
  const leftOut = {
    "turned off": async (r: Awaited<ReturnType<typeof rig>>) =>
      r.bridge.setWatch("root", "off"),
    "excluded by the rules once chat is off": async (
      r: Awaited<ReturnType<typeof rig>>,
    ) => void (await r.bridge.setChat("root", false)),
  }
  const said = async (r: Awaited<ReturnType<typeof rig>>) =>
    JSON.stringify(await r.calls())
  const rules = [{ directory: "/w/other" }]

  for (const [how, leave] of Object.entries(leftOut)) {
    for (const outcome of ["interrupted", "failed", "succeeded"])
      it(`${how}, then ${outcome}`, async () => {
        const r = await rig({ rules })
        await r.text("delta", "m1", "Shown")
        await leave(r)
        await r.text("delta", "m1", " PRIVATE")
        await r.text("ended", "m1", "Shown PRIVATE")
        await r.text("delta", "m2", "PRIVATE step")
        await r.end(outcome)
        const all = await said(r)
        assert.match(all, /Shown/)
        assert.doesNotMatch(all, /PRIVATE/)
      })

    for (const step of ["m1", "m2"])
      it(`${how} while text waits for the next edit (${step})`, async () => {
        const r = await rig({ rules })
        await r.text("delta", "m1", "Shown")
        // the clock stands still, so the edit waits for its gap
        const say = (id: string, delta: string) =>
          r.ev("session.text.delta", {
            assistantMessageID: id,
            ordinal: 0,
            delta,
          })
        await say("m1", " PRIVATE")
        await sleep(150)
        if (step === "m2") await say("m2", "PRIVATE step")
        await leave(r)
        r.clock.t += 5000
        await sleep(1200)
        await r.end("interrupted")
        assert.doesNotMatch(await said(r), /PRIVATE/)
      })
  }

  it("a turn after the session is back shows only its own text", async () => {
    const r = await rig()
    await r.text("delta", "m1", "Shown")
    r.bridge.setWatch("root", "off")
    await r.text("delta", "m1", " PRIVATE")
    await r.end("interrupted")
    r.bridge.setWatch("root", "on")
    await r.ev("session.execution.started")
    await r.text("delta", "m2", "Next")
    await r.end("succeeded")
    const all = await said(r)
    assert.match(all, /Next/)
    assert.doesNotMatch(all, /PRIVATE/)
  })
})
