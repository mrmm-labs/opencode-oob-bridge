import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it, type TestContext } from "node:test"

import type { BridgeEvent } from "./bridge.ts"
import { PERMISSION_HOLD_MS, permissionHold } from "./permhold.ts"

const asked = (id: string, sessionID = "root") =>
  ({
    type: "permission.asked",
    data: { id, sessionID, action: "shell", resources: ["ls"] },
  }) as unknown as BridgeEvent
const replied = (requestID: string) =>
  ({
    type: "permission.replied",
    data: { requestID, sessionID: "root", reply: "once" },
  }) as unknown as BridgeEvent

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(setImmediate)
}

describe("the hold of a permission request", () => {
  async function setup(t: TestContext) {
    const dir = await mkdtemp(join(tmpdir(), "oobb-hold-"))
    const holds: Array<Awaited<ReturnType<typeof permissionHold>>> = []
    t.after(async () => {
      for (const h of holds) await h.stop()
      await rm(dir, { recursive: true, force: true })
    })
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const file = join(dir, "held.json")
    const told: string[] = []
    const o = {
      open: async (_session: string): Promise<Set<string> | undefined> =>
        undefined,
    }
    const start = async () => {
      const h = await permissionHold({
        ms: PERMISSION_HOLD_MS,
        file,
        open: (s) => o.open(s),
        tell: (e) => void told.push(e.data.id),
      })
      holds.push(h)
      return h
    }
    const tick = async (ms: number) => {
      t.mock.timers.tick(ms)
      await settle()
    }
    return { told, o, start, tick, file, hold: await start() }
  }

  it("passes every other event on", async (t) => {
    const r = await setup(t)
    assert.equal(r.hold.take(replied("p0")), false)
    assert.equal(
      r.hold.take({ type: "form.created", data: {} } as never),
      false,
    )
    assert.equal(r.hold.take(asked("p1")), true)
  })

  it("never tells a request answered 10 s later, and keeps nothing of it", async (t) => {
    const r = await setup(t)
    r.hold.take(asked("p1"))
    await r.tick(10_000)
    r.hold.take(replied("p1"))
    await r.tick(60_000)
    assert.deepEqual(r.told, [])
    await r.hold.stop()
    assert.equal(await readFile(r.file, "utf8"), "[]")
  })

  it("tells once a request that still waits, and only after the hold", async (t) => {
    const r = await setup(t)
    r.o.open = async () => new Set(["p1"])
    r.hold.take(asked("p1"))
    r.hold.take(asked("p1"))
    await r.tick(PERMISSION_HOLD_MS - 1)
    assert.deepEqual(r.told, [])
    await r.tick(1)
    assert.deepEqual(r.told, ["p1"])
    await r.tick(60_000)
    assert.deepEqual(r.told, ["p1"])
    await r.hold.stop()
    assert.equal(await readFile(r.file, "utf8"), "[]")
  })

  it("does not tell a request OpenCode no longer holds, though no reply was seen", async (t) => {
    const r = await setup(t)
    r.o.open = async () => new Set(["other"])
    r.hold.take(asked("p1"))
    await r.tick(PERMISSION_HOLD_MS)
    assert.deepEqual(r.told, [])
  })

  it("tells when OpenCode cannot say: unknown, an error, or no answer", async (t) => {
    const r = await setup(t)
    r.hold.take(asked("unknown"))
    await r.tick(PERMISSION_HOLD_MS)
    r.o.open = () => {
      throw new Error("down")
    }
    r.hold.take(asked("error"))
    await r.tick(PERMISSION_HOLD_MS)
    r.o.open = () => new Promise(() => {})
    r.hold.take(asked("silence"))
    await r.tick(PERMISSION_HOLD_MS)
    await r.tick(10_000)
    assert.deepEqual(r.told, ["unknown", "error", "silence"])
  })

  it("does not tell a request answered while OpenCode is asked about it", async (t) => {
    const r = await setup(t)
    let say = (_: Set<string>) => {}
    r.o.open = () => new Promise((done) => (say = done))
    r.hold.take(asked("p1"))
    await r.tick(PERMISSION_HOLD_MS)
    r.hold.take(replied("p1"))
    say(new Set(["p1"]))
    await settle()
    assert.deepEqual(r.told, [])
  })

  it("tells after a restart what was still held, and not what was answered meanwhile", async (t) => {
    const r = await setup(t)
    r.hold.take(asked("waits"))
    r.hold.take(asked("answered"))
    await r.hold.stop()
    await r.tick(60_000)
    assert.deepEqual(r.told, [], "nothing once stopped")
    r.o.open = async () => new Set(["waits"])
    const next = await r.start()
    next.resume()
    await r.tick(PERMISSION_HOLD_MS)
    assert.deepEqual(r.told, ["waits"])
  })
})
