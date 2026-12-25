import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import type { StationRun } from "../station.ts"
import { fakeTelegram } from "./fake-telegram.test-util.ts"
import { Inbox } from "./telegram-inbox.ts"
import { TelegramConnector } from "./telegram.ts"
import type { Inbound } from "./types.ts"

const CHAT = 4242
const CODE = "00112233445566aa"

async function rig(
  stations: string[] = ["/bin/station"],
  opts: { now?: () => number; inboxFile?: string } = {},
  before?: (tg: Awaited<ReturnType<typeof fakeTelegram>>) => void,
) {
  const tg = await fakeTelegram()
  before?.(tg)
  const taps: string[][] = []
  const run: StationRun = async (_bin, args) => {
    if (args[0] === "tap") {
      taps.push(args)
      return JSON.stringify({ ok: true, message: "Muted" })
    }
    return JSON.stringify({
      contract: 1,
      station: { id: "0a1b2c3d", name: "Mac <1>", platform: "darwin" },
      title: args[0] === "usage" ? "Claude accounts" : "Mac <1>",
      at: 0,
      sections: [{ fields: [{ k: "Disk", v: "120 GB free" }] }],
      actions:
        args[0] === "card"
          ? [{ id: "mute", label: "Mute", row: 1, code: CODE }]
          : [],
    })
  }
  const channel = new TelegramConnector({
    token: async () => tg.token,
    chatId: String(CHAT),
    apiBase: tg.url,
    backoff: { min: 10, max: 40 },
    pollSeconds: 1,
    stations,
    stationRun: run,
    ...opts,
  })
  const got: Inbound[] = []
  const ac = new AbortController()
  channel.start(async (m) => {
    got.push(m)
    return undefined
  }, ac.signal)
  const sent = (method: string) =>
    tg.waitFor(() => tg.of(method).at(-1)?.body as Record<string, any>)
  return {
    tg,
    taps,
    got,
    channel,
    sent,
    async done() {
      ac.abort()
      await tg.close()
    },
  }
}

describe("telegram /station", () => {
  it("sends the card with its buttons and updates it in place on a tap", async () => {
    const r = await rig()
    r.tg.message(CHAT, "/station")
    const card = await r.sent("sendMessage")
    assert.match(card.text, /<b>Mac &lt;1&gt;<\/b>/)
    assert.match(card.text, /Disk: 120 GB free/)
    const mute = card.reply_markup.inline_keyboard.at(-1)[0]
    assert.deepEqual(mute, {
      text: "Mute",
      callback_data: `st:0a1b2c3d.${CODE}`,
    })
    r.tg.callback(CHAT, 900, mute.callback_data)
    const edited = await r.sent("editMessageText")
    assert.equal(edited.message_id, 900)
    assert.equal((await r.sent("answerCallbackQuery")).text, "Muted")
    assert.deepEqual(r.taps, [
      ["tap", "-channel", `telegram:${CHAT}`, "-person", String(CHAT), CODE],
    ])
    assert.deepEqual(r.got, [], "nothing of it reaches the core or a session")
    assert.equal(r.tg.of("sendMessage").length, 1)
    await r.done()
  })

  it("does nothing for another person, another chat or a forwarded command", async () => {
    const r = await rig()
    r.tg.message(CHAT, "/station", undefined, undefined, {}, 99)
    assert.match((await r.sent("sendMessage")).text, /Only the paired owner/)
    r.tg.callback(CHAT, 900, `st:0a1b2c3d.${CODE}`, undefined, 99)
    await r.sent("answerCallbackQuery")
    r.tg.callback(555, 900, `st:0a1b2c3d.${CODE}`)
    r.tg.media(CHAT, {
      text: "/station",
      from: { id: CHAT },
      forward_origin: { type: "user" },
    })
    r.tg.message(CHAT, "/station")
    await r.tg.waitFor(() => r.tg.of("sendMessage").length === 2 || undefined)
    assert.match(String(r.tg.of("sendMessage")[1].body.text), /Disk/)
    assert.deepEqual(r.taps, [])
    assert.deepEqual(r.got, [])
    await r.done()
  })

  it("runs no tap that waited at Telegram while the bridge was down", async () => {
    const r = await rig(undefined, {}, (tg) =>
      tg.callback(CHAT, 900, `st:0a1b2c3d.${CODE}`),
    )
    assert.match((await r.sent("answerCallbackQuery")).text, /Tap again/)
    assert.deepEqual(r.taps, [])
    await r.done()
  })

  it("runs no tap replayed from the inbox after a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "station-"))
    const inboxFile = join(dir, "inbox.json")
    const inbox = new Inbox(inboxFile)
    await inbox.load()
    await inbox.add([
      {
        update_id: 1,
        callback_query: {
          id: "cb1",
          from: { id: CHAT },
          message: { message_id: 900, chat: { id: CHAT } },
          data: `st:0a1b2c3d.${CODE}`,
        },
      },
    ])
    const r = await rig(undefined, { inboxFile })
    assert.match((await r.sent("answerCallbackQuery")).text, /Tap again/)
    assert.deepEqual(r.taps, [])
    await r.done()
    await rm(dir, { recursive: true, force: true })
  })

  it("runs no tap that arrives after the Mac slept through it", async () => {
    let skew = 0
    const r = await rig(undefined, { now: () => Date.now() + skew })
    r.tg.message(CHAT, "/station")
    await r.sent("sendMessage")
    skew = 600_000
    r.tg.callback(CHAT, 900, `st:0a1b2c3d.${CODE}`)
    assert.match((await r.sent("answerCallbackQuery")).text, /Tap again/)
    assert.deepEqual(r.taps, [])
    await r.done()
  })

  it("says so when no station is set up", async () => {
    const r = await rig([])
    assert.equal(r.channel.hasStation, false)
    r.tg.message(CHAT, "/station")
    assert.match((await r.sent("sendMessage")).text, /No station is set up/)
    await r.done()
  })
})
