// With transport "sb" the bridge runs no channel and holds no bot token; the Mini App signs in by Telegram's third-party signature of the init data.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { describe, it } from "node:test"

import type { Bridge } from "./bridge.ts"
import { parseConfig } from "./config.ts"
import { handler } from "./core/api.ts"
import { TokenStore } from "./core/auth.ts"
import { edgeAuth } from "./link/start.ts"

// A fixed vector: a throwaway Ed25519 key signed "123456:WebAppData" and the fields below, once.
const KEY = "bea611f303aeeadd5a0cb6222228ba53bf0b8c99cb2f3c9d5ff1fd5f34b6e778"
const SIGNED = {
  auth_date: "1800000000",
  query_id: "AAH",
  user: JSON.stringify({ id: 4242 }),
  signature:
    "O0Lz3sVEddxzKVRrqmTHnzwyX_euRbRPx1Hk-sDO6_2Eq_fD-IkSC85CLISnMVKWxiYa1_mikp_rdNGDyv6oCQ",
}
// Telegram also sends the bot-token hash, which the bridge cannot check without the token.
const init = (over: Record<string, string> = {}) =>
  new URLSearchParams({ ...SIGNED, hash: "0".repeat(64), ...over }).toString()

async function rig(miniApp: Record<string, unknown>, nowS = 1800000005) {
  const cfg = parseConfig({
    transport: "sb",
    sb: { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" },
    miniApp,
  })
  assert.ok(!("error" in cfg), "error" in cfg ? cfg.error : "")
  const { edge, refresh } = edgeAuth(cfg, {
    connectors: () => [],
  } as unknown as Bridge)
  await refresh()
  const h = handler({
    views: {
      list: () => ({ sessions: [], total: 0 }),
      fields: () => [],
    } as never,
    actions: { available: () => [] } as never,
    control: {} as never,
    cfg: { permissions: { remote: "once" } } as never,
    tokens: new TokenStore("/nonexistent/token"),
    ring: {} as never,
    version: "9.9.9",
    edge: { ...edge, publicKey: KEY, now: () => nowS * 1000 },
  })
  const server = createServer((req, res) =>
    h(req, res, { client: "203.0.113.1" }),
  )
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port
  return {
    async get(raw: string) {
      const res = await fetch(url + "/v1/meta", {
        headers: { authorization: "tma " + raw },
      })
      return [res.status, ((await res.json()) as { error?: string }).error]
    },
    async done() {
      server.closeAllConnections()
      await new Promise((r) => server.close(r))
    },
  }
}

const APP = { botId: 123456, operator: 4242 }

describe("bridge", () => {
  it("a signed initData signs in under transport sb", async () => {
    const r = await rig(APP)
    assert.deepEqual(await r.get(init()), [200, undefined])
    await r.done()
  })

  it("refuses changed or unsigned init data, another user or bot, and old data", async () => {
    const other = await rig({ ...APP, operator: 7 })
    assert.deepEqual(await other.get(init()), [403, "not_operator"])
    await other.done()
    const bot = await rig({ ...APP, botId: 654321 })
    assert.equal((await bot.get(init()))[0], 401)
    await bot.done()
    const old = await rig(APP, 1800000000 + 3601)
    assert.equal((await old.get(init()))[0], 401)
    await old.done()
    const r = await rig(APP)
    assert.equal((await r.get(init({ query_id: "AAI" })))[0], 401)
    assert.equal((await r.get(init({ signature: "" })))[0], 401)
    await r.done()
  })

  it("signs nobody in under sb without miniApp.botId and miniApp.operator", async () => {
    for (const app of [{}, { botId: 123456 }, { operator: 4242 }]) {
      const r = await rig(app)
      assert.equal((await r.get(init()))[0], 401)
      await r.done()
    }
  })

  it("refuses a botId or operator that is not a positive whole number", () => {
    for (const bad of [
      { botId: "123456" },
      { operator: -1 },
      { operator: 1.5 },
    ])
      assert.match(
        (
          parseConfig({
            transport: "sb",
            sb: { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" },
            miniApp: bad,
          }) as { error?: string }
        ).error ?? "",
        /miniApp\./,
        JSON.stringify(bad),
      )
  })
})
