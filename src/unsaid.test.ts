import assert from "node:assert/strict"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Bridge, type Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import type { Connector } from "./connectors/types.ts"
import { fakeTelegram } from "./connectors/fake-telegram.test-util.ts"
import { TelegramConnector } from "./connectors/telegram.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { UnsaidStore } from "./unsaid.ts"

const MIN = 60_000

/** One bridge at a time over the same chat and the same directory, as after a restart. */
async function setup() {
  const tg = await fakeTelegram()
  const file = join(await mkdtemp(join(tmpdir(), "oob-")), "notices.json")
  let t = 1_700_000_000_000
  const now = () => t
  let gate: Promise<void> | undefined
  let store: UnsaidStore
  const cfg = parseConfig({
    channels: { telegram: { token: { env: "X" } } },
  }) as Config
  const run = async () => {
    const router = new Router(cfg, async () => true, now)
    const unsaid = new UnsaidStore(file)
    await unsaid.load()
    store = unsaid
    const telegram: Connector = new TelegramConnector({
      token: async () => tg.token,
      chatId: "4242",
      apiBase: tg.url,
      rate: { gapMs: 0, perMinute: 600 },
    })
    const send = telegram.send.bind(telegram)
    telegram.send = async (p) => {
      await gate
      return send(p)
    }
    telegram.mute = undefined // not every channel holds back by itself while the person is present
    const bridge = new Bridge(
      cfg,
      {
        session: async (id) => ({ id, agent: "a", directory: "/w/shop" }),
        root: (id) => id,
        replyForm: async () => {},
      } as Host,
      [telegram],
      new PendingStore(),
      router,
      now,
      undefined,
      undefined,
      unsaid,
    )
    bridge.start()
    return { bridge, router }
  }
  return {
    tg,
    file,
    run,
    pass: (ms: number) => (t += ms),
    store: () => store,
    /** Sends get no answer until the returned function is called. */
    hang: () => {
      let release = () => {}
      gate = new Promise((r) => (release = r))
      return () => release()
    },
    /** The notices that arrived; a refused call carries one that did not. */
    refuse: () => tg.fail("sendMessage", 403),
    said: () =>
      tg
        .of("sendMessage")
        .map((c) => /Routing on|saved.*/.exec(c.body.text)?.[0]),
  }
}

describe("lines about the bridge that could not be sent", () => {
  it("sends a refused line again, once, and not before a while", async () => {
    const s = await setup()
    const { bridge, router } = await s.run()
    router.phone()
    await bridge.presenceTick()
    s.refuse()
    await bridge.say("saved: /ship")
    assert.deepEqual(s.said(), ["Routing on", "saved: /ship"], "one try")
    await bridge.presenceTick()
    assert.equal(s.said().length, 2, "no second try yet")
    s.pass(MIN)
    await bridge.presenceTick()
    assert.deepEqual(s.said().slice(2), ["saved: /ship"])
    s.pass(MIN)
    await bridge.presenceTick()
    assert.equal(s.said().length, 3, "sent: not again")
    await bridge.stop()
    await s.tg.close()
  })

  it("the lines after a refused one wait for the next try, in order", async () => {
    const s = await setup()
    const { bridge, router } = await s.run()
    await bridge.say("saved: /ship")
    await bridge.say("saved: /qa")
    router.phone()
    s.refuse() // the line that says why routing is on: it is not kept
    s.refuse()
    await bridge.presenceTick()
    assert.deepEqual(s.said(), ["Routing on", "saved: /ship"])
    s.pass(MIN)
    await bridge.presenceTick()
    assert.deepEqual(s.said().slice(2), ["saved: /ship", "saved: /qa"])
    await bridge.stop()
    await s.tg.close()
  })

  it("a line that waits while present outlives a restart, and is sent once", async () => {
    const s = await setup()
    const first = await s.run()
    await first.bridge.say("saved: /ship")
    await first.bridge.say("saved: /qa")
    await first.bridge.stop()
    assert.equal((await stat(s.file)).mode & 0o777, 0o600)
    const second = await s.run()
    await second.bridge.say("saved: /ship")
    second.router.phone()
    await second.bridge.presenceTick()
    assert.deepEqual(s.said(), ["Routing on", "saved: /qa", "saved: /ship"])
    await second.bridge.stop()
    const third = await s.run()
    third.router.phone()
    await third.bridge.presenceTick()
    assert.deepEqual(s.said().slice(3), ["Routing on"])
    await third.bridge.stop()
    await s.tg.close()
  })

  it("a refused line is sent after a restart while away", async () => {
    const s = await setup()
    const first = await s.run()
    first.router.phone()
    await first.bridge.presenceTick()
    s.refuse()
    await first.bridge.say("saved")
    await first.bridge.stop()
    const second = await s.run()
    second.router.phone()
    await second.bridge.presenceTick()
    assert.deepEqual(s.said().slice(2), ["Routing on", "saved"])
    await second.bridge.stop()
    await s.tg.close()
  })

  it("lines said at the same moment are each sent once", async () => {
    const s = await setup()
    const { bridge, router } = await s.run()
    await bridge.say("saved: /a")
    router.phone()
    await Promise.all([
      bridge.presenceTick(),
      bridge.say("saved: /b"),
      bridge.say("saved: /c"),
    ])
    assert.deepEqual(
      s
        .said()
        .filter((x) => x !== "Routing on")
        .sort(),
      ["saved: /a", "saved: /b", "saved: /c"],
    )
    await bridge.stop()
    await s.tg.close()
  })

  it("a line that cannot be built does not stop the later ones", async () => {
    const s = await setup()
    const { bridge, router } = await s.run()
    router.phone()
    await bridge.presenceTick()
    const b = bridge as unknown as { fmt: (...a: unknown[]) => unknown }
    const fmt = b.fmt
    b.fmt = () => {
      throw new Error("bad template")
    }
    await bridge.say("saved: /ship")
    b.fmt = fmt
    await bridge.say("saved: /qa")
    assert.deepEqual(s.said().slice(1), ["saved: /ship", "saved: /qa"])
    await bridge.stop()
    await s.tg.close()
  })
  it("while a send hangs nothing is queued behind it, and a refusal ends the run", async () => {
    const s = await setup()
    const { bridge, router } = await s.run()
    router.phone()
    await bridge.presenceTick()
    const release = s.hang()
    s.refuse()
    const all = [bridge.say("saved: /a"), bridge.say("saved: /b")]
    for (let i = 0; i < 5; i++) {
      s.pass(2000)
      all.push(bridge.presenceTick())
    }
    release()
    await Promise.all(all)
    assert.deepEqual(s.said().slice(1), ["saved: /a"], "one try")
    s.pass(MIN)
    await bridge.presenceTick()
    assert.deepEqual(s.said().slice(2), ["saved: /a", "saved: /b"])
    await bridge.stop()
    await s.tg.close()
  })

  it("a stop waits for the line being sent, and leaves the others to the next run", async () => {
    const s = await setup()
    const { bridge, router } = await s.run()
    router.phone()
    await bridge.presenceTick()
    const release = s.hang()
    const all = [bridge.say("saved: /a"), bridge.say("saved: /b")]
    await s.store().flush()
    const stopped = bridge.stop()
    setTimeout(release, 50)
    await stopped
    assert.equal(await readFile(s.file, "utf8"), '["saved: /b"]')
    await Promise.all(all)
    assert.deepEqual(s.said().slice(1), ["saved: /a"])
    await s.tg.close()
  })

  it("a stop does not wait for ever, and what ends later leaves the file alone", async () => {
    const s = await setup()
    const { bridge, router } = await s.run()
    router.phone()
    await bridge.presenceTick()
    const release = s.hang()
    const said = bridge.say("saved: /a")
    await bridge.stop()
    assert.equal(await readFile(s.file, "utf8"), '["saved: /a"]')
    await writeFile(s.file, '["of the next run"]')
    release()
    await said
    await s.store().flush()
    assert.equal(await readFile(s.file, "utf8"), '["of the next run"]')
    await s.tg.close()
  })
})

describe("UnsaidStore", () => {
  it("keeps the newest 50, and starts empty from a broken file", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "oob-")), "d", "n.json")
    const a = new UnsaidStore(file)
    await a.load()
    for (let i = 0; i < 52; i++) a.add("n" + i)
    await a.flush()
    const kept = JSON.parse(await readFile(file, "utf8")) as string[]
    assert.equal(kept.length, 50)
    assert.equal(kept[0], "n2")
    for (const body of ["{", "{}", "null", '[1, "ok", null]']) {
      await writeFile(file, body)
      const b = new UnsaidStore(file)
      await b.load()
      assert.deepEqual(b.list(), body.startsWith("[") ? ["ok"] : [], body)
    }
  })
})
