import assert from "node:assert/strict"
import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Bridge, type BridgeEvent, type Host } from "./bridge.ts"
import { DEFAULTS, parseButtons, refOf, type Buttons } from "./buttons.ts"
import { parseConfig, type Config } from "./config.ts"
import { fakeTelegram } from "./connectors/fake-telegram.test-util.ts"
import { TelegramConnector } from "./connectors/telegram.ts"
import { flushLog } from "./logger.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { sleep } from "./util.ts"

const CHAT = 4242
const GROUP = -1001234567890

async function rig(
  o: {
    running?: boolean
    prompt?: (text: string, n: number) => Promise<void>
    deadlineMs?: number
    /** A group whose owner is not known. */
    group?: boolean
  } = {},
) {
  const tg = await fakeTelegram()
  tg.forum = true
  const dir = await mkdtemp(join(tmpdir(), "oobb-tap-"))
  const chat = o.group ? GROUP : CHAT
  const state = { running: o.running ?? false }
  const undone: string[] = []
  const stopped: string[] = []
  const prompts: Array<{ text: string; delivery: string }> = []
  const host: Host = {
    session: async (id) => ({
      id,
      agent: "coord",
      directory: "/w/shop",
      title: "Fix",
      viewed: true,
    }),
    root: (id) => id,
    replyForm: async () => {},
    busy: () => state.running,
    prompt: async (_id, text, delivery) => {
      prompts.push({ text, delivery })
      await o.prompt?.(text, prompts.length)
    },
    interrupt: async (id: string) => {
      stopped.push(id)
      return true
    },
    undo: async (id: string) => {
      undone.push(id)
      return true
    },
  }
  const channel = new TelegramConnector({
    token: async () => tg.token,
    chatId: String(chat),
    apiBase: tg.url,
    topicsFile: join(dir, "topics.json"),
    offsetFile: join(dir, "offset.json"),
    pollSeconds: 1,
    backoff: { min: 10, max: 40 },
    rate: { gapMs: 0, perMinute: 600 },
    reactGapMs: 0,
  })
  const cfg = parseConfig({
    channels: { telegram: { token: { env: "X" } } },
    chat: { queueSteerSeconds: 30 },
  }) as Config
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  const bridge = new Bridge(cfg, host, [channel], new PendingStore(), router)
  if (o.deadlineMs) bridge.cardDeadlineMs = o.deadlineMs
  bridge.start()
  await bridge.onEvent({
    type: state.running
      ? "session.execution.started"
      : "session.execution.succeeded",
    data: { sessionID: "root" },
  } as unknown as BridgeEvent)
  assert.equal((await bridge.setChat("root", true)).ok, true)
  const thread = await tg
    .waitFor(() => tg.of("createForumTopic")[0] && tg.of("sendMessage")[0])
    .then((c) => c.body.message_thread_id as number)
  const card = tg.lastMessageId
  const sends = () => tg.of("sendMessage").map((c) => c.body)
  return {
    tg,
    bridge,
    channel,
    state,
    prompts,
    undone,
    stopped,
    thread,
    card,
    sends,
    said: (re: RegExp) =>
      tg.waitFor(() => sends().find((b) => re.test(b.text))),
    toast: (re: RegExp) =>
      tg.waitFor(() =>
        tg.of("answerCallbackQuery").find((c) => re.test(c.body.text ?? "")),
      ),
    reaction: (id: number, emoji: string) =>
      tg.waitFor(() =>
        tg
          .of("setMessageReaction")
          .find(
            (c) =>
              c.body.message_id === id && c.body.reaction[0]?.emoji === emoji,
          ),
      ),
    tap: (data: string, from?: number) =>
      tg.callback(chat, card, data, thread, from),
    async done() {
      await bridge.stop()
      await tg.close()
    },
  }
}

const hang = () => {
  let release: () => void = () => {}
  const p = new Promise<void>((r) => (release = r))
  return { p, release }
}

async function withLog<T>(fn: (lines: () => Promise<any[]>) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "oobb-tap-log-"))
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

describe("a card button is answered before its work", () => {
  it("shows the toast while the host has not answered, then the state", async () => {
    const gate = hang()
    const r = await rig({ prompt: () => gate.p })
    r.tap("ctl:qa")
    await r.toast(/⏳ QA sent to /)
    await r.tg.waitFor(() => r.prompts[0])
    assert.equal(r.tg.of("setMessageReaction").length, 0, "no state yet")
    gate.release()
    await r.reaction(r.card, "⚡")
    await r.done()
  })

  it("does not wait for a message of the topic that waits on the host", async () => {
    const gate = hang()
    const r = await rig({
      prompt: (text) => (text === "slow hello" ? gate.p : Promise.resolve()),
    })
    r.tg.message(CHAT, "slow hello", undefined, r.thread)
    await r.tg.waitFor(() => r.prompts[0])
    r.tap("ctl:update")
    await r.toast(/⏳ Update sent to /)
    await r.reaction(r.card, "⚡")
    gate.release()
    await r.done()
  })

  it("runs two taps one after the other, answering both at once", async () => {
    const gate = hang()
    const r = await rig({
      prompt: (_t, n) => (n === 1 ? gate.p : undefined) as any,
    })
    r.tap("ctl:qa")
    await r.tg.waitFor(() => r.prompts[0])
    r.tap("ctl:qa")
    await r.tg.waitFor(
      () => r.tg.of("answerCallbackQuery").length >= 2 || undefined,
    )
    assert.equal(r.prompts.length, 1, "the second waits for the first")
    gate.release()
    await r.tg.waitFor(() => r.prompts[1])
    await r.done()
  })
})

describe("the state of a delivery on the tapped message", () => {
  it("idle: sent", async () => {
    const r = await rig()
    r.tap("ctl:qa")
    await r.reaction(r.card, "⚡")
    assert.equal(r.prompts[0].delivery, "steer")
    await r.done()
  })

  it("busy: steered, and the log says so", async () => {
    await withLog(async (lines) => {
      const r = await rig({ running: true })
      r.tap("ctl:qa")
      await r.reaction(r.card, "⚡")
      await new Promise((res) => setTimeout(res, 100))
      const l = (await lines()).find(
        (x) => x.event === "telegram_inbound" && x.kind === "callback",
      )
      assert.ok(l, "a callback line")
      assert.equal(l.action, "qa")
      assert.equal(l.result, "steered")
      assert.equal(typeof l.ack_ms, "number")
      assert.equal(l.outcome, "handled")
      await r.done()
    })
  })

  it("Continue behind a busy turn: queued", async () => {
    const r = await rig({ running: true })
    r.tap("ctl:continue")
    await r.reaction(r.card, "✍")
    assert.equal(r.prompts[0].delivery, "queue")
    await r.done()
  })

  it("Stop keeps its result toast and gets no reaction", async () => {
    const r = await rig({ running: true })
    r.tap("ctl:stop")
    await r.toast(/Stopped the running turn/)
    assert.equal(r.tg.of("setMessageReaction").length, 0)
    await r.done()
  })
})

describe("a tap that fails says so", () => {
  it("the host refuses: a line with the reason, the failed reaction and the log", async () => {
    await withLog(async (lines) => {
      const r = await rig({
        prompt: async () => {
          throw new Error("boom")
        },
      })
      r.tap("ctl:qa")
      const m = await r.said(/QA not delivered/)
      assert.match(m.text, /boom|failed/)
      await r.reaction(r.card, "💔")
      await new Promise((res) => setTimeout(res, 100))
      const l = (await lines()).find(
        (x) => x.event === "telegram_inbound" && x.kind === "callback",
      )
      assert.equal(l.action, "qa")
      assert.equal(l.result, "failed")
      assert.equal(l.outcome, "failed")
      assert.ok(l.reason)
      await r.done()
    })
  })

  it("no answer in time: says it may still arrive", async () => {
    const gate = hang()
    const r = await rig({ prompt: () => gate.p, deadlineMs: 1000 })
    r.tap("ctl:update")
    const m = await r.said(/Update not delivered/)
    assert.match(m.text, /No answer from OpenCode in 1 s\. It may still arrive/)
    await r.reaction(r.card, "💔")
    gate.release()
    await r.done()
  })

  it("chat off: the refusal is shown in the topic", async () => {
    const r = await rig()
    await r.bridge.setChat("root", false)
    r.tap("ctl:qa")
    await r.said(/QA not delivered: Chat is off/)
    assert.deepEqual(r.prompts, [])
    await r.done()
  })
})

describe("a button of the settings", () => {
  const ref = (b: Buttons, id: string) => "b:" + refOf(b.actions.get(id)!)
  const parsed = (o: object): Buttons => {
    const r = parseButtons(JSON.stringify({ version: 1, ...o }))
    if ("error" in r) throw new Error(r.error)
    return r.buttons
  }
  const ship = (text: string, more: object = {}) =>
    parsed({
      actions: { ship: { type: "prompt", label: "Ship", text, ...more } },
      surfaces: { status_card: { rows: [["ship"], ["qa"]] } },
    })
  const OTHER = 99

  it("sends its prompt, answered at once", async () => {
    const r = await rig()
    const b = ship("ship it")
    r.bridge.setButtons(b)
    r.tap(ref(b, "ship"))
    await r.toast(/⏳ Ship sent to /)
    await r.reaction(r.card, "⚡")
    assert.equal(r.prompts[0].text, "ship it")
    await r.done()
  })

  it("does nothing once its prompt changed, and the card is drawn again", async () => {
    const r = await rig()
    const old = ref(ship("ship it"), "ship")
    const now = ship("ship it to production")
    r.bridge.setButtons(now)
    r.tap(old)
    await r.toast(/^This button is from older settings\. Nothing was sent\.$/)
    await r.tg.waitFor(() =>
      r.tg
        .of("editMessageText")
        .find((c) => JSON.stringify(c.body).includes(ref(now, "ship"))),
    )
    assert.equal(r.prompts.length, 0)
    await r.done()
  })

  it("does nothing once it was removed, and another card loses its buttons", async () => {
    const r = await rig()
    r.tg.callback(CHAT, 77, ref(ship("x"), "ship"), r.thread)
    await r.toast(/older settings/)
    await r.tg.waitFor(() =>
      r.tg
        .of("editMessageReplyMarkup")
        .find(
          (c) =>
            c.body.message_id === 77 &&
            c.body.reply_markup.inline_keyboard.length === 0,
        ),
    )
    assert.equal(r.prompts.length, 0)
    await r.done()
  })

  it("still works when only its label changed", async () => {
    const r = await rig()
    const old = ref(ship("ship it"), "ship")
    r.bridge.setButtons(ship("ship it", { label: "Go" }))
    r.tap(old)
    await r.toast(/⏳ Go sent to /)
    await r.tg.waitFor(() => r.prompts[0])
    await r.done()
  })

  it("checks its conditions again at the tap", async () => {
    const r = await rig()
    const b = ship("ship it", { when: ["busy"] })
    r.bridge.setButtons(b)
    r.tap(ref(b, "ship"))
    await r.said(/Nothing is running\./)
    assert.equal(r.prompts.length, 0)
    await r.done()
  })

  it("runs a command with its arguments", async () => {
    const r = await rig()
    const b = parsed({
      actions: {
        away: { type: "command", command: "afk", args: "2h", label: "Away" },
      },
    })
    r.bridge.setButtons(b)
    r.tap(ref(b, "away"))
    const out = await r.said(/^Routing: /)
    assert.ok(out)
    await r.done()
  })

  it("is only for the owner unless the file says group", async () => {
    const r = await rig()
    const mine = ship("ship it")
    r.bridge.setButtons(mine)
    r.tap(ref(mine, "ship"), OTHER)
    await r.toast(/^Only the paired owner can use this button\.$/)
    r.tap("ctl:qa", OTHER)
    r.tap("chatoff", OTHER)
    await r.tg.waitFor(
      () => r.tg.of("answerCallbackQuery").length >= 3 || undefined,
    )
    for (const c of r.tg.of("answerCallbackQuery"))
      assert.match(c.body.text, /^Only the paired owner/)
    assert.equal(r.prompts.length, 0)
    assert.equal(r.bridge.chatEnabled("root"), true)

    const open = parsed({ tap: { actions: { qa: "group" } } })
    r.bridge.setButtons(open)
    r.tap(ref(open, "qa"), OTHER)
    await r.toast(/⏳ QA sent to /)
    await r.tg.waitFor(() => r.prompts[0])
    r.tap("ctl:qa", OTHER)
    await r.tg.waitFor(() => r.prompts[1])
    await r.done()
  })

  it("without a known owner works only for the group", async () => {
    const r = await rig({ group: true })
    r.tap(ref(DEFAULTS, "update"))
    await r.toast(/owner of this chat is not known.*[Pp]air it again/)
    assert.equal(r.prompts.length, 0)
    const open = parsed({ tap: { default: "group" } })
    assert.equal(open.actions.get("stop")!.tap, "group")
    r.bridge.setButtons(open)
    r.tap(ref(open, "update"))
    await r.tg.waitFor(() => r.prompts[0])
    r.tap(ref(open, "interrupt"))
    await r.tg.waitFor(
      () =>
        r.tg
          .of("answerCallbackQuery")
          .filter((c) => /owner of this chat/.test(c.body.text))[1],
    )
    await r.done()
  })

  it("keeps the menu of an owner button for the owner", async () => {
    const r = await rig({ running: true })
    r.tap(ref(DEFAULTS, "undo"))
    await r.said(/Stop the running turn first/)
    r.state.running = false
    r.tap(ref(DEFAULTS, "undo"))
    const menu = (await r.said(/Revert the last turn/)) as any
    const pick = menu.reply_markup.inline_keyboard.flat()[0].callback_data
    r.tap(pick, OTHER)
    await r.toast(/^Only the paired owner/)
    assert.equal(r.undone.length, 0)
    r.tap(pick)
    await r.tg.waitFor(() => r.undone[0])
    await r.done()
  })

  it("Stop and Diff of older settings drop the button too when their state no longer holds", async () => {
    for (const control of ["stop", "diff"]) {
      const r = await rig()
      const b = parsed({
        actions: {
          mine: { type: "control", control, label: "Mine", when: ["busy"] },
        },
      })
      r.bridge.setButtons(b)
      r.tg.callback(CHAT, 77, ref(b, "mine"), r.thread)
      await r.toast(/Nothing is running/)
      await r.tg.waitFor(() =>
        r.tg.of("editMessageReplyMarkup").find((c) => c.body.message_id === 77),
      )
      await r.done()
    }
  })

  it("is logged by its id, never by its label", async () => {
    await withLog(async (lines) => {
      const r = await rig()
      const b = ship("ship it", { label: "Private words" })
      r.bridge.setButtons(b)
      r.tap(ref(b, "ship"))
      await r.reaction(r.card, "⚡")
      await sleep(50)
      const all = await lines()
      const l = all.find(
        (x) => x.event === "telegram_inbound" && x.kind === "callback",
      )
      assert.equal(l.action, "ship")
      assert.doesNotMatch(JSON.stringify(all), /Private words/)
      await r.done()
    })
  })

  it("a link Telegram refuses costs the link, not the card or its other buttons", async () => {
    const r = await rig()
    const b = parsed({
      actions: {
        board: { type: "open", url: "https://board/", label: "Board" },
      },
      surfaces: {
        status_card: { rows: [["board"], ["qa"]] },
        turn_card: { rows: [["board", "diff"]] },
      },
    })
    const refuse = (method: string) =>
      r.tg.fail(method, 400, {
        ok: false,
        description:
          "Bad Request: inline keyboard button URL 'https://board/' is invalid: Wrong HTTP URL",
      })
    r.bridge.setButtons(b)
    refuse("editMessageText")
    await r.channel.refresh("root")
    const e = r.tg.of("editMessageText").at(-1)
    const texts = (c: any) =>
      c.body.reply_markup.inline_keyboard.flat().map((x: any) => x.text)
    assert.deepEqual(texts(e), ["QA", "🛑 Stop chat"])
    // known by now: the turn card is not tried with it
    const id = await r.channel.turnCard(
      { id: "root", name: "shop · Fix" },
      { failed: false, files: [] },
      { chat: true, busy: false, stuck: false },
    )
    assert.ok(id)
    assert.deepEqual(texts(r.tg.of("sendMessage").at(-1)), ["Diff"])
    // new settings: tried again, and a new card survives the refusal
    r.bridge.setButtons({ ...b })
    refuse("sendMessage")
    assert.ok(
      await r.channel.turnCard(
        { id: "root", name: "shop · Fix" },
        { failed: false, files: [] },
        { chat: true, busy: false, stuck: false },
      ),
    )
    await r.done()
  })

  const asking = (more: object = {}) =>
    parsed({
      actions: {
        ship: {
          type: "prompt",
          label: "Review",
          ask: {
            question: "Review what?",
            choices: [
              { label: "Last", value: "Review your last change." },
              { label: "All", value: "Review the whole branch." },
            ],
          },
          ...more,
        },
        halt: {
          type: "control",
          control: "stop",
          label: "Halt",
          confirm: true,
        },
      },
      surfaces: { status_card: { rows: [["ship", "halt"]] } },
      tap: { actions: { halt: "group" } },
    })
  type R = Awaited<ReturnType<typeof rig>>
  /** The data of a choice of the menu whose text matches. */
  const choice = async (r: R, menu: RegExp, label: string) => {
    const m = await r.said(menu)
    const b = (m.reply_markup.inline_keyboard as any[][])
      .flat()
      .find((x) => x.text.endsWith(label))
    assert.ok(b, "no choice " + label)
    return b.callback_data as string
  }

  it("with ask runs once, with the value that was picked", async () => {
    const r = await rig()
    const b = asking()
    r.bridge.setButtons(b)
    r.tap(ref(b, "ship"))
    const all = await choice(r, /Review what\?/, "All")
    assert.deepEqual(r.prompts, [], "nothing is sent before the answer")
    assert.ok(
      !r.tg
        .of("answerCallbackQuery")
        .some((c) => /sent to/.test(c.body.text ?? "")),
      "the toast does not say it was sent",
    )
    r.tap(all, OTHER)
    await r.toast(/owner/)
    assert.deepEqual(r.prompts, [], "another member cannot pick")
    r.tap(all)
    await r.tg.waitFor(() => r.prompts[0])
    r.tap(all)
    await r.toast(/expired/)
    assert.deepEqual(
      r.prompts.map((p) => p.text),
      ["Review the whole branch."],
    )
    await r.done()
  })

  it("changed while it asked runs nothing and says so", async () => {
    const r = await rig()
    const b = asking()
    r.bridge.setButtons(b)
    r.tap(ref(b, "ship"))
    const last = await choice(r, /Review what\?/, "Last")
    r.bridge.setButtons(asking({ delivery: "queue" }))
    r.tap(last)
    await r.said(/This button is from older settings\. Nothing was sent\./)
    assert.deepEqual(r.prompts, [])
    await r.done()
  })

  it("checks at the pick that chat is still on", async () => {
    const r = await rig()
    const b = asking()
    r.bridge.setButtons(b)
    r.tap(ref(b, "ship"))
    const last = await choice(r, /Review what\?/, "Last")
    await r.bridge.setChat("root", false)
    r.tap(last)
    await r.said(/Chat is off for this session/)
    assert.deepEqual(r.prompts, [])
    await r.done()
  })

  it("with confirm runs after yes, and not after no", async () => {
    const r = await rig({ running: true })
    const b = asking()
    r.bridge.setButtons(b)
    r.tap(ref(b, "halt"), OTHER)
    const no = await choice(r, /Halt\?/, "no")
    assert.equal(r.stopped.length, 0)
    r.tap(no, OTHER)
    await r.said(/Cancelled/)
    assert.equal(r.stopped.length, 0)
    r.tap(ref(b, "halt"), OTHER)
    await r.tg.waitFor(
      () => r.sends().filter((s) => /Halt\?/.test(s.text)).length === 2,
    )
    const menus = r.sends().filter((s) => /Halt\?/.test(s.text))
    r.tap(menus[1].reply_markup.inline_keyboard.flat()[0].callback_data, OTHER)
    await r.said(/Stopped the running turn/)
    assert.deepEqual(r.stopped, ["root"])
    await r.done()
  })

  it("for interrupt asks its own question once, also with confirm off", async () => {
    const r = await rig({ running: true })
    for (const confirm of [false, true]) {
      const b = parsed({
        actions: {
          interrupt: {
            type: "control",
            control: "interrupt",
            label: "Cut",
            confirm,
          },
        },
      })
      r.bridge.setButtons(b)
      r.tap(ref(b, "interrupt"))
      await r.tg.waitFor(
        () =>
          r.sends().filter((s) => /Interrupt the running turn\?/.test(s.text))
            .length === (confirm ? 2 : 1),
      )
    }
    assert.deepEqual(r.stopped, [])
    assert.ok(!r.sends().some((s) => /Cut\?/.test(s.text)))
    await r.done()
  })
})
