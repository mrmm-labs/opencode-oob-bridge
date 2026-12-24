import assert from "node:assert/strict"
import { mkdtemp, readFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"

import { flushLog } from "../logger.ts"
import { traces } from "../trace.ts"
import { fakeTelegram } from "./fake-telegram.test-util.ts"
import { TelegramConnector } from "./telegram.ts"

describe("a Telegram call that hangs on a dead connection", () => {
  it("is tried once more on a new one, so a message is not lost", async () => {
    const tg = await fakeTelegram()
    let failed = 0
    const flaky: typeof fetch = async (url, init) => {
      if (String(url).endsWith("/sendMessage") && failed++ === 0)
        throw new TypeError("fetch failed")
      return fetch(url, init)
    }
    const c = new TelegramConnector({
      token: async () => tg.token,
      chatId: "4242",
      apiBase: tg.url,
      fetch: flaky,
    })
    const ref = await c.send({ title: "t", message: "hello", priority: 3 })
    assert.ok(ref !== false && ref !== undefined)
    assert.equal(failed, 2, "one failure, one retry")
    assert.equal(tg.of("sendMessage").length, 1)
    await tg.close()
  })

  it("is given up after the second failure", async () => {
    const tg = await fakeTelegram()
    let calls = 0
    const dead: typeof fetch = async (url, init) => {
      if (String(url).endsWith("/sendMessage")) {
        calls++
        throw new TypeError("fetch failed")
      }
      return fetch(url, init)
    }
    const c = new TelegramConnector({
      token: async () => tg.token,
      chatId: "4242",
      apiBase: tg.url,
      fetch: dead,
    })
    const ref = await c.send({ title: "t", message: "hello", priority: 3 })
    assert.ok(ref === false || ref === undefined)
    assert.equal(calls, 2)
    await tg.close()
  })
})

const session = { id: "ses_reply", name: "reply" }

/** A forum connector whose first `resets` sendMessage calls end in a connection reset. */
async function resetting(resets: number) {
  const tg = await fakeTelegram()
  tg.forum = true
  const n = { calls: 0 }
  const flaky: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/sendMessage") && n.calls++ < resets)
      throw Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ECONNRESET" },
      })
    return fetch(url, init)
  }
  const c = new TelegramConnector({
    token: async () => tg.token,
    chatId: "-1004242",
    apiBase: tg.url,
    fetch: flaky,
    finalRetryMs: 10,
  })
  return { tg, c, n }
}

describe("a final reply the connection keeps resetting", () => {
  it("is still delivered when the outage outlasts the first retry", async () => {
    const { tg, c, n } = await resetting(6) // three tries of two calls each
    assert.equal(await c.reply(session, "the answer"), undefined)
    await tg.waitFor(() => tg.of("sendMessage")[0])
    assert.equal(n.calls, 7)
    await tg.close()
  })

  it("is logged with its reason, and as dropped when given up", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "oob-")), "bridge.log")
    const prev = process.env.OPENCODE_OOB_BRIDGE_LOG
    process.env.OPENCODE_OOB_BRIDGE_LOG = file
    try {
      const { tg, c, n } = await resetting(Infinity)
      await traces.out(
        "reply",
        { session: session.id },
        () => c.reply(session, "the answer"),
        (v) => (v ? "sent" : "failed"),
      )
      await sleep(1500)
      await flushLog()
      const lines = (await readFile(file, "utf8"))
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
      const first = lines.find((l) => l.event === "outbound")
      assert.match(first?.reason ?? "", /ECONNRESET/)
      const dropped = lines.find((l) => l.event === "reply_dropped")
      assert.match(dropped?.reason ?? "", /ECONNRESET/)
      assert.equal(n.calls, 10, "five tries of two calls, then no more")
      await tg.close()
    } finally {
      if (prev === undefined) delete process.env.OPENCODE_OOB_BRIDGE_LOG
      else process.env.OPENCODE_OOB_BRIDGE_LOG = prev
    }
  })

  it("is not retried again when Telegram refuses it", async () => {
    const { tg, c } = await resetting(0)
    for (let i = 0; i < 4; i++) tg.fail("sendMessage", 400)
    await c.reply(session, "the answer")
    await sleep(500)
    assert.equal(tg.of("sendMessage").length, 2)
    await tg.close()
  })
})

/** A connector over a reply file, on a connection that is down or up. */
function over(
  tg: Awaited<ReturnType<typeof fakeTelegram>>,
  repliesFile: string,
  up: boolean,
) {
  return new TelegramConnector({
    token: async () => tg.token,
    chatId: "-1004242",
    apiBase: tg.url,
    fetch: async (url, init) => {
      if (!up && String(url).endsWith("/sendMessage"))
        throw Object.assign(new TypeError("fetch failed"), {
          cause: { code: "ECONNRESET" },
        })
      return fetch(url, init)
    },
    repliesFile,
    finalRetryMs: up ? 10 : 60_000,
  })
}

describe("a pending final reply", () => {
  it("is delivered by the next process after a restart, from a file only its owner reads", async () => {
    const tg = await fakeTelegram()
    tg.forum = true
    const file = join(await mkdtemp(join(tmpdir(), "oob-")), "replies.json")
    await over(tg, file, false).reply(session, "the answer")
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    const stop = new AbortController()
    over(tg, file, true).start(async () => {}, stop.signal)
    const sent = await tg.waitFor(() => tg.of("sendMessage")[0])
    assert.match(JSON.stringify(sent), /the answer/)
    for (let i = 0; i < 100 && (await readFile(file, "utf8")) !== "[]"; i++)
      await sleep(10)
    assert.equal(await readFile(file, "utf8"), "[]")
    stop.abort()
    await tg.close()
  })
})
