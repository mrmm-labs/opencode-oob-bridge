/** Nothing can be approved from a place that did not show all of it, unmasked. */
import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Bridge, type BridgeEvent, type Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { fakeTelegram } from "./connectors/fake-telegram.test-util.ts"
import { NtfyConnector, type Ntfy, type Publish } from "./connectors/ntfy.ts"
import { TelegramConnector } from "./connectors/telegram.ts"
import type { Connector } from "./connectors/types.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { mapEvent, sbHost } from "./sb.ts"
import { withScrub } from "./scrub.ts"
import { sleep } from "./util.ts"

const CHAT = 4242
const THREAD = 9001
const SECRET = "sk-" + "a".repeat(30)
const LONG = "echo " + "x".repeat(5000) + " && rm -rf /srv/END-MARKER"

async function rig(
  o: {
    redact?: string
    wrap?: (c: Connector) => Connector
    ntfy?: Publish[]
  } = {},
) {
  const tg = await fakeTelegram()
  tg.forum = true
  const dir = await mkdtemp(join(tmpdir(), "oobb-shown-"))
  const channel = new TelegramConnector({
    token: async () => tg.token,
    chatId: String(CHAT),
    apiBase: tg.url,
    topicsFile: join(dir, "topics.json"),
    offsetFile: join(dir, "offset.json"),
    pollSeconds: 1,
    backoff: { min: 10, max: 40 },
  })
  const cfg = parseConfig({
    channels: { telegram: { token: { env: "X" } } },
    permissions: { remote: "all", notify: "all" },
    redact: o.redact,
  }) as Config
  const seen = { forms: [] as unknown[], permissions: [] as string[] }
  const host: Host = {
    session: async (id) =>
      id === "root"
        ? { id, agent: "coord", directory: "/w/shop", title: "Fix" }
        : undefined,
    root: (id) => id,
    replyForm: async (_s, _f, answer) => void seen.forms.push(answer),
    prompt: async () => {},
    busy: () => false,
    canReplyForm: () => true,
    replyPermission: async (_s, _r, decision) =>
      void seen.permissions.push(decision),
  }
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  router.set("root", true)
  const store = new PendingStore()
  const channels: Connector[] = [o.wrap ? o.wrap(channel) : channel]
  if (o.ntfy) {
    const published = o.ntfy
    const ntfy = {
      publish: async (p: Publish) => (
        published.push(p), `n${published.length}`
      ),
      subscribe: async () => {},
      connected: true,
      error: () => undefined,
    } as unknown as Ntfy
    channels.push(
      new NtfyConnector("ntfy", ntfy, {
        server: "https://ntfy.example",
        topics: { out: "o", in: "i" },
      }),
    )
  }
  const bridge = new Bridge(cfg, host, channels, store, router)
  bridge.start()
  const sends = () => tg.of("sendMessage").map((c) => c.body)
  return {
    tg,
    bridge,
    store,
    seen,
    sends,
    ev: (type: string, data: Record<string, unknown>) =>
      bridge.onEvent({ type, data } as unknown as BridgeEvent),
    /** The message that carries the request's buttons or its note. */
    card: () =>
      tg.waitFor(() => sends().find((b) => /asks|permission/.test(b.text))),
    tap: async (data: string) => {
      tg.callback(CHAT, tg.lastMessageId, data, THREAD)
      await sleep(300)
    },
    async done() {
      await bridge.stop()
      await tg.close()
    },
  }
}

const perm = (command: string) => ({
  id: "per_1",
  sessionID: "root",
  action: "bash",
  resources: [command],
})

const form = (description: string, detail?: string) => ({
  form: {
    id: "frm_1",
    sessionID: "root",
    metadata: { kind: "question" },
    fields: [
      {
        key: "go",
        type: "string",
        title: "Go",
        description,
        options: [{ label: "Approve", description: detail }, { label: "No" }],
        custom: false,
      },
    ],
  },
})

const buttons = (m: { reply_markup?: any }): string[] =>
  (m.reply_markup?.inline_keyboard ?? [])
    .flat()
    .map((k: { text: string }) => k.text)

const files = (r: Awaited<ReturnType<typeof rig>>) =>
  r.tg.of("sendDocument").map((c) => c.body.fields.document as string)

describe("approve only what was shown in full", () => {
  it("sends a long permission whole, as a file, and then offers Allow", async () => {
    const r = await rig()
    await r.ev("permission.asked", perm(LONG))
    const card = await r.card()
    assert.ok(files(r).some((f) => f.includes(LONG)))
    assert.deepEqual(buttons(card), ["Allow once", "Always", "Deny"])
    await r.tap(`p:${r.store.list()[0].id}:o`)
    assert.deepEqual(r.seen.permissions, ["once"])
    await r.done()
  })

  it("shows what Always would save", async () => {
    const r = await rig()
    await r.ev("permission.asked", { ...perm("git status"), save: ["git *"] })
    assert.match((await r.card()).text, /git \*/)
    await r.done()
  })

  it("offers only Deny when the file could not be sent, and refuses a forged Allow", async () => {
    const r = await rig()
    r.tg.fail("sendDocument", 500)
    await r.ev("permission.asked", perm(LONG))
    const card = await r.card()
    assert.deepEqual(buttons(card), ["Deny"])
    assert.match(card.text, /Answer at the Mac/)
    const id = r.store.list()[0].id
    await r.tap(`p:${id}:o`)
    await r.tap(`p:${id}:a`)
    assert.deepEqual(r.seen.permissions, [])
    await r.tap(`p:${id}:r`)
    assert.deepEqual(r.seen.permissions, ["reject"])
    await r.done()
  })

  it("never offers Allow for a masked permission, from a tap or the app", async () => {
    const r = await rig()
    await r.ev("permission.asked", perm(`curl -H ${SECRET}`))
    const card = await r.card()
    assert.deepEqual(buttons(card), ["Deny"])
    assert.match(card.text, /masked/)
    const id = r.store.list()[0].id
    await r.tap(`p:${id}:o`)
    const out = await r.bridge.answerPermissionFromClient(id, "once")
    assert.equal(out.ok, false)
    assert.deepEqual(r.seen.permissions, [])
    assert.ok(!JSON.stringify([r.tg.calls, r.store.list()]).includes(SECRET))
    await r.done()
  })

  it("treats a redact setting that hides part of it as not approvable", async () => {
    const r = await rig({ redact: "head:10" })
    await r.ev("permission.asked", perm("rm -rf /srv/everything"))
    assert.deepEqual(buttons(await r.card()), ["Deny"])
    await r.done()
  })

  it("refuses a prompt kept by an older bridge", async () => {
    const r = await rig()
    await r.ev("permission.asked", perm("ls"))
    await r.card()
    const id = r.store.list()[0].id
    r.store.update(id, { request: undefined, shown: undefined })
    await r.tap(`p:${id}:o`)
    const out = await r.bridge.answerPermissionFromClient(id, "once")
    assert.equal(out.ok, false)
    assert.deepEqual(r.seen.permissions, [])
    await r.done()
  })

  it("refuses a tap when the message with the request did not get through", async () => {
    const r = await rig()
    r.tg.fail("sendMessage", 500)
    await r.ev("permission.asked", perm("ls"))
    await sleep(300)
    await r.tap(`p:${r.store.list()[0].id}:o`)
    assert.deepEqual(r.seen.permissions, [])
    await r.done()
  })

  it("gives a masked question no option buttons and takes no answer", async () => {
    const r = await rig()
    await r.ev("form.created", form(`Run with ${SECRET}?`))
    const card = await r.card()
    assert.deepEqual(buttons(card), [])
    assert.match(card.text, /Answer at the Mac/)
    const id = r.store.list()[0].id
    r.tg.message(CHAT, `#${id} 1`, undefined, THREAD)
    await sleep(300)
    const out = await r.bridge.answerFromClient(id, { choice: 1 })
    assert.equal(out.ok, false)
    assert.deepEqual(r.seen.forms, [])
    await r.done()
  })

  it("shows a long option detail whole before taking the answer", async () => {
    const r = await rig()
    const detail = "d".repeat(300) + " END-MARKER"
    await r.ev("form.created", form("Ship it?", detail))
    const card = await r.card()
    assert.ok(card.text.includes("END-MARKER"))
    const out = await r.bridge.answerFromClient(r.store.list()[0].id, {
      choice: 1,
    })
    assert.equal(out.ok, true)
    await r.done()
  })

  it("gives ntfy no buttons for a question too long for it", async () => {
    const published: Publish[] = []
    const r = await rig({ ntfy: published })
    await r.ev("form.created", form("y".repeat(5000)))
    await r.card()
    await sleep(100)
    assert.equal(published[0].actions, undefined)
    assert.match(published[0].message!, /Answer at the Mac/)
    await r.done()
  })

  it("does not offer Allow for what the scrubber masked", async () => {
    const r = await rig({
      wrap: (c) =>
        withScrub(
          c,
          async (t) => t.replaceAll("hunter2", "***"),
          () => {},
        ),
    })
    await r.ev("permission.asked", perm("login hunter2"))
    const card = await r.card()
    assert.deepEqual(buttons(card), ["Deny"])
    await r.tap(`p:${r.store.list()[0].id}:o`)
    const id = r.store.list()[0].id
    const out = await r.bridge.answerPermissionFromClient(id, "once")
    assert.equal(out.ok, false)
    assert.equal(r.store.get(id)!.request, undefined)
    assert.deepEqual(r.seen.permissions, [])
    await r.done()
  })
})

describe("sb mode: nothing proves what the chat showed", () => {
  const actions = () => {
    const calls: unknown[] = []
    return {
      calls,
      a: {
        replyPermission: async (...x: unknown[]) => void calls.push(x),
        answerForm: async (...x: unknown[]) => void calls.push(x),
      } as unknown as Parameters<typeof sbHost>[0],
    }
  }
  const by = "operator:telegram:1"

  it("offers only reject on a permission", async () => {
    const m = mapEvent(
      { type: "permission.asked", data: perm("ls") } as unknown as BridgeEvent,
      "all",
    )!
    assert.deepEqual(m.data.choices, ["reject"])
    const { a, calls } = actions()
    const host = sbHost(a, "all", new Map([["per_1", m.open!]]))
    for (const choice of ["once", "always"])
      await assert.rejects(
        host.answer({ session: "root", id: "per_1", choice, by }),
      )
    assert.deepEqual(calls, [])
    await host.answer({ session: "root", id: "per_1", choice: "reject", by })
    assert.equal(calls.length, 1)
  })

  it("offers nothing on a question and takes no answer", async () => {
    const m = mapEvent(
      { type: "form.created", data: form("Ship?") } as unknown as BridgeEvent,
      "all",
    )!
    assert.equal(m.data.options, undefined)
    assert.equal(m.data.free_text, false)
    assert.match(m.data.text as string, /Answer at the Mac/)
    const { a, calls } = actions()
    await assert.rejects(
      sbHost(a, "all", new Map([["frm_1", m.open!]])).answer({
        session: "root",
        id: "frm_1",
        choice: "Approve",
        by,
      }),
    )
    assert.deepEqual(calls, [])
  })
})

describe("a refused approval always arrives", () => {
  // Longer than any real reason, so the room is reserved and not merely left over.
  const why = "r".repeat(600)
  const sent = async (push: Parameters<Connector["send"]>[0]) => {
    let channel!: Connector
    const s = await rig({ wrap: (c) => (channel = c) })
    await channel.send(push)
    const [m] = s.sends()
    await s.done()
    return m.text as string
  }

  it("keeps a plain message under Telegram's limit", async () => {
    const text = await sent({ message: "x".repeat(9000), unshown: why })
    assert.ok(text.length <= 4096, String(text.length))
    assert.ok(text.includes(why))
  })

  it("keeps a many-question card under Telegram's limit", async () => {
    const q = { header: "h", text: "q".repeat(1200), options: [], details: [] }
    const text = await sent({
      message: "m",
      unshown: why,
      card: {
        kind: "question",
        agent: "a",
        project: "p",
        session: "s",
        questions: [q, q, q].map((x) => ({ ...x, multiple: false })),
      },
    })
    assert.ok(text.length <= 4096, String(text.length))
    assert.ok(text.includes(why))
  })
})
