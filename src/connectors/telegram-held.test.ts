import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"

import { fakeTelegram } from "./fake-telegram.test-util.ts"
import { TelegramConnector } from "./telegram.ts"

const session = { id: "ses_held", name: "held" }
const HOUR = 3600_000

/** A connector over a reply file, with the network, the operator's presence and the clock in the test's hands. */
async function setup(o: { retryMs?: number; entries?: unknown[] } = {}) {
  const tg = await fakeTelegram()
  tg.forum = true
  const file = join(await mkdtemp(join(tmpdir(), "oob-")), "replies.json")
  if (o.entries) await writeFile(file, JSON.stringify(o.entries))
  const world = { up: true, present: false, hang: false, later: 0 }
  const stop = new AbortController()
  const connect = () => {
    const c = new TelegramConnector({
      token: async () => tg.token,
      chatId: "-1004242",
      apiBase: tg.url,
      fetch: async (url, init) => {
        if (String(url).endsWith("/sendMessage")) {
          if (world.hang) return new Promise<Response>(() => {})
          if (!world.up)
            throw Object.assign(new TypeError("fetch failed"), {
              cause: { code: "ECONNRESET" },
            })
        }
        return fetch(url, init)
      },
      repliesFile: file,
      finalRetryMs: o.retryMs ?? 10,
      now: () => Date.now() + world.later,
    })
    c.mute(() => world.present)
    return c
  }
  const kept = async () =>
    JSON.parse(await readFile(file, "utf8").catch(() => "[]")) as Array<
      [string, { text: string; attempt: number }]
    >
  const until = async (fn: () => Promise<unknown> | unknown, ms = 3000) => {
    for (const end = Date.now() + ms; !(await fn()); await sleep(10))
      if (Date.now() > end) throw new Error("timed out")
  }
  const texts = () =>
    tg.of("sendMessage").map((m) => String((m.body as { text: string }).text))
  const close = async () => {
    stop.abort()
    await tg.close()
  }
  const start = (c: TelegramConnector) => c.start(async () => {}, stop.signal)
  return { tg, world, connect, start, kept, until, texts, close }
}

const entry = (key: string, ago: number, text: string) => [
  key,
  {
    session,
    text,
    attempt: 1,
    shown: [],
    ids: [],
    since: Date.now() - ago,
  },
]

describe("a final reply that failed and is muted at its retry", () => {
  it("waits for the operator to be away, then goes out marked as delayed", async () => {
    const t = await setup()
    const c = t.connect()
    t.world.up = false
    await c.reply(session, "the answer")
    t.world.present = true
    t.world.up = true
    await sleep(200)
    assert.deepEqual(t.texts(), [])
    assert.equal((await t.kept()).length, 1)
    t.world.present = false
    await t.until(() => t.texts().length)
    assert.match(t.texts()[0], /Delayed reply from \d{4}-\d\d-\d\d \d\d:\d\d/)
    assert.match(t.texts()[0], /the answer/)
    await t.until(async () => (await t.kept()).length === 0)
    await t.close()
  })

  it("is dropped after a day of waiting", async () => {
    const t = await setup({ entries: [entry("a", HOUR, "stale")] })
    t.world.present = true
    t.start(t.connect())
    await sleep(50)
    t.world.later = 25 * HOUR
    await t.until(async () => (await t.kept()).length === 0)
    assert.deepEqual(t.texts(), [])
    await t.close()
  })

  it("is not held when its first send was already muted", async () => {
    const t = await setup()
    t.world.present = true
    await t.connect().reply(session, "the answer")
    await sleep(200)
    assert.deepEqual(await t.kept(), [])
    t.world.present = false
    await sleep(100)
    assert.deepEqual(t.texts(), [])
    await t.close()
  })
})

describe("held replies", () => {
  it("go out oldest first after a restart, and a live reply does not overtake them", async () => {
    const t = await setup({
      retryMs: 60_000,
      entries: [entry("b", HOUR, "second"), entry("a", 2 * HOUR, "first")],
    })
    const c = t.connect()
    t.start(c)
    await c.reply(session, "third")
    assert.deepEqual(
      t.texts().map((s) => s.split("\n").at(-1)),
      ["first", "second", "third"],
    )
    await t.close()
  })

  it("go out as one summary even when the retry is due while they are still being read", async () => {
    const t = await setup({
      retryMs: 0,
      entries: Array.from({ length: 20 }, (_, n) =>
        entry(`k${n}`, (20 - n) * 60_000, `answer number ${n}`),
      ),
    })
    t.start(t.connect())
    await t.until(async () => (await t.kept()).length === 0)
    assert.equal(t.tg.of("sendDocument").length, 1)
    assert.deepEqual(t.texts(), [])
    await t.close()
  })

  it("is a bot of its own for each fake, so a test left running never holds up the next one's polling", async () => {
    const a = await fakeTelegram()
    const b = await fakeTelegram()
    assert.notEqual(a.token, b.token)
    await a.close()
    await b.close()
  })

  it("go out as one summary with every full text when more than three wait", async () => {
    const t = await setup({
      entries: [4, 3, 2, 1].map((n) =>
        entry(`k${n}`, n * HOUR, `answer number ${n}`),
      ),
    })
    t.start(t.connect())
    await t.until(async () => (await t.kept()).length === 0)
    assert.equal(t.tg.of("sendDocument").length, 1)
    const { fields } = t.tg.of("sendDocument")[0].body as {
      fields: Record<string, string>
    }
    assert.match(fields.caption, /4 delayed replies/)
    assert.match(
      fields.document,
      /number 4[\s\S]*number 3[\s\S]*number 2[\s\S]*number 1/,
    )
    assert.deepEqual(t.texts(), [])
    await t.close()
  })

  it("wait out retry_after and keep every text", async () => {
    const t = await setup({
      entries: [4, 3, 2, 1].map((n) => entry(`k${n}`, n * HOUR, "x")),
    })
    t.tg.fail("sendDocument", 429, { parameters: { retry_after: 1 } })
    t.start(t.connect())
    await t.until(() => t.tg.of("sendDocument").length === 1)
    const at = Date.now()
    assert.equal((await t.kept()).length, 4)
    await t.until(() => t.tg.of("sendDocument").length === 2)
    assert.ok(Date.now() - at >= 900)
    await t.close()
  })
})

describe("a final reply", () => {
  it("is on disk before its first try, so a crash during it does not lose it", async () => {
    const t = await setup()
    t.world.hang = true
    void t.connect().reply(session, "the answer")
    await t.until(async () => (await t.kept()).length === 1)
    assert.equal((await t.kept())[0][1].attempt, 0)
    t.world.hang = false
    t.start(t.connect())
    await t.until(() => t.texts().length)
    assert.match(t.texts()[0], /the answer/)
    await t.close()
  })
})
