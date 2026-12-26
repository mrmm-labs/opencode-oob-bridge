import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { describe, it } from "node:test"

import { auth, FakeBridge, OPERATOR, SECRET, TOKEN } from "./rig.test-util.ts"

const MAIN = join(import.meta.dirname, "../dist/main.js")

/** Free ports: all are held at once, so that no two are the same. */
async function freePorts(n: number): Promise<number[]> {
  const held = Array.from({ length: n }, () =>
    createServer().listen(0, "127.0.0.1"),
  )
  await Promise.all(held.map((s) => once(s, "listening")))
  const ports = held.map((s) => (s.address() as AddressInfo).port)
  await Promise.all(held.map((s) => once(s.close(), "close")))
  return ports
}

describe("the built relay", () => {
  it("exits 0 within 5 s of a SIGTERM, with a bridge and a request still open", async (t) => {
    assert.ok(existsSync(MAIN), "no build: run `pnpm --dir relay build` first")
    const [port, linkPort, metricsPort] = await freePorts(3)
    const relay = spawn(process.execPath, [MAIN], {
      env: {
        BIND_ADDRESS: "127.0.0.1",
        PORT: String(port),
        LINK_PORT: String(linkPort),
        METRICS_PORT: String(metricsPort),
        LINK_SECRET: SECRET,
        OPERATOR_USER_ID: String(OPERATOR),
        TELEGRAM_BOT_TOKEN_VERIFY: TOKEN,
      },
      stdio: ["ignore", "pipe", "inherit"],
      // Also ends a relay that never starts or never stops.
      timeout: 20_000,
      killSignal: "SIGKILL",
    })
    t.after(() => relay.kill("SIGKILL"))

    let started = false
    for await (const line of createInterface(relay.stdout))
      if ((started = JSON.parse(line).event === "started")) break
    assert.ok(started, "the relay ended before it started")
    const url = "http://127.0.0.1:" + port
    assert.equal((await fetch(url + "/healthz")).status, 200)

    const bridge = await FakeBridge.connect(`ws://127.0.0.1:${linkPort}/link`)
    t.after(() => bridge.ws.terminate())
    const waiting = fetch(url + "/v1/sessions", { headers: auth() }).then(
      (r) => r.status,
      () => "cut",
    )
    await bridge.waitFor(() => bridge.reqs()[0])

    const exit = once(relay, "exit", { signal: AbortSignal.timeout(5_000) })
    relay.kill("SIGTERM")
    assert.deepEqual(await exit, [0, null])
    assert.ok([503, "cut"].includes(await waiting))
    await bridge.waitFor(() => bridge.closed[0])
    assert.equal(bridge.closed[0].code, 1001)
  })
})
