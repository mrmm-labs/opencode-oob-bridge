// With transport "sb" the bridge runs no channel and holds no bot token; the Mini App signs in by Telegram's third-party signature of the init data.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { describe, it } from "node:test"

import { Bridge, type Host } from "./bridge.ts"
import { parseConfig } from "./config.ts"
import { handler } from "./core/api.ts"
import { TokenStore } from "./core/auth.ts"
import { Views } from "./core/views.ts"
import { edgeAuth } from "./link/start.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"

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

async function rig(
  miniApp: Record<string, unknown>,
  nowS = 1800000005,
  prompt?: Views["prompt"],
) {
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
      prompt,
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
    async view(path: string) {
      const res = await fetch(url + path, {
        headers: { authorization: "tma " + init() },
      })
      return [res.status, ((await res.json()) as { id?: string }).id]
    },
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

  it("reads no bot token under sb, with one left in the settings and no botId", async () => {
    const cfg = parseConfig({
      transport: "sb",
      sb: { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" },
      miniApp: { operator: 4242 },
      channels: { telegram: { token: { env: "OOB_TEST_LEFT_TOKEN" } } },
    })
    process.env.OOB_TEST_LEFT_TOKEN = "123456:left"
    assert.ok(!("error" in cfg), "error" in cfg ? cfg.error : "")
    const { edge, refresh } = edgeAuth(cfg, {} as unknown as Bridge)
    await refresh()
    assert.equal(edge.botToken(), undefined)
  })

  it("opens a question by the id the chat got, asked while the operator was here, not one of a session turned off", async () => {
    const cfg = parseConfig({
      transport: "sb",
      sb: { module: "/opt/sb/bridge.ts", socketDir: "/run/sb" },
      miniApp: APP,
    })
    assert.ok(!("error" in cfg), "error" in cfg ? cfg.error : "")
    const host: Host = {
      session: async (id) => ({ id, directory: "/w/shop", title: "Fix" }),
      root: (id) => id,
      replyForm: async () => {},
      prompt: async () => {},
      busy: () => false,
    }
    const router = new Router(cfg, async () => true)
    router.setPresence(() => true)
    router.input("tui")
    const store = new PendingStore()
    const bridge = new Bridge(cfg, host, [], store, router)
    router.set("off", false)
    const ask = (id: string, sessionID: string) =>
      bridge.onEvent({
        type: "form.created",
        data: {
          form: {
            id,
            sessionID,
            metadata: { kind: "question" },
            fields: [
              {
                key: "go",
                type: "string",
                title: "Ship it?",
                options: [
                  { value: "yes", label: "yes" },
                  { value: "no", label: "no" },
                ],
              },
            ],
          },
        },
      } as never)
    await ask("frm_01kXyZ_a-9", "root")
    await ask("frm_off", "off")
    const views = new Views({ bridge, cfg, host } as never)
    const r = await rig(APP, undefined, (id) => views.prompt(id))
    const [entry] = store.list()
    assert.deepEqual(await r.view("/v1/prompts/frm_01kXyZ_a-9"), [
      200,
      entry?.id,
    ])
    assert.equal((await r.view("/v1/prompts/frm_off"))[0], 404)
    await r.done()
  })
})
