/** Nothing can be approved from a place that did not show all of it, unmasked. */
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Bridge, type BridgeEvent, type Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { fakeTelegram } from "./connectors/fake-telegram.test-util.ts"
import { NtfyConnector, type Ntfy, type Publish } from "./connectors/ntfy.ts"
import { TelegramConnector } from "./connectors/telegram.ts"
import type { Connector } from "./connectors/types.ts"
import { PendingStore as OldPendingStore } from "./pending-v0540.test-util.ts"
import { Views } from "./core/views.ts"
import { type Pending, PendingStore } from "./pending.ts"
import { HIDDEN, WHOLE } from "./permission-cases.test-util.ts"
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
    file?: string
    /** A scrubber that replaces the connector's text. */
    scrub?: (text: string) => Promise<string>
    remote?: string
    permissions?: object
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
    permissions: o.permissions ?? {
      remote: o.remote ?? "all",
      notify: o.remote === "off" ? "digest" : "all",
    },
    scrub: o.scrub ? { socket: "/run/scrub.sock" } : undefined,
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
  const store = new PendingStore(o.file)
  const wrapped = o.scrub ? withScrub(channel, o.scrub, () => {}) : channel
  const channels: Connector[] = [o.wrap ? o.wrap(wrapped) : wrapped]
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
    cfg,
    host,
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
  action: "websearch",
  resources: [command],
  metadata: { query: command },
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
    await r.ev("permission.asked", { ...perm(LONG), save: ["*"] })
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

const views = (r: Awaited<ReturnType<typeof rig>>) =>
  new Views({
    control: {
      snapshot: () => ({
        sessions: [{ id: "root", prompts: [], chat: true }],
        stuck: [],
      }),
    } as never,
    bridge: r.bridge,
    host: r.host,
    cfg: r.cfg,
    sources: { tail: [], todos: [], diff: [] } as never,
  })

const scrubbers = {
  masks: async (t: string) => t.replaceAll("hunter2", "***"),
  "is down": async (): Promise<string> => {
    throw new Error("down")
  },
}

describe("what the scrubber has not passed", () => {
  const onDisk = async (
    o: Parameters<typeof rig>[0],
    type: string,
    data: Record<string, unknown>,
  ) => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-disk-"))
    const file = join(dir, "pending.jsonl")
    const r = await rig({ ...o, file })
    await r.ev(type, data)
    await sleep(300)
    await r.store.flush()
    const bytes = await readFile(file, "utf8")
    assert.equal(r.store.list().length, 1)
    await r.done()
    await rm(dir, { recursive: true })
    return bytes
  }
  const asked = [
    ["permission.asked", perm("login hunter2")],
    ["form.created", form("Run hunter2?")],
  ] as const

  for (const [type, data] of asked)
    for (const [how, scrub] of Object.entries(scrubbers))
      it(`stays off disk when the scrubber ${how} (${type})`, async () => {
        assert.doesNotMatch(await onDisk({ scrub }, type, data), /hunter2/)
      })

  it("stays off disk when a permission is sent nowhere", async () => {
    const bytes = await onDisk(
      { scrub: scrubbers.masks, remote: "off" },
      ...asked[0],
    )
    assert.doesNotMatch(bytes, /hunter2/)
  })

  it("keeps a request on disk once a chat showed it", async () => {
    for (const [type, data] of asked)
      assert.match(
        await onDisk({ scrub: scrubbers.masks }, type, {
          ...data,
          ...(type === "form.created" ? form("Ship it?") : perm("ls -la")),
        }),
        /"request":/,
      )
  })

  for (const [type, data] of asked)
    it(`is not served to the app (${type})`, async () => {
      for (const scrub of Object.values(scrubbers)) {
        const r = await rig({ scrub })
        await r.ev(type, data)
        await sleep(300)
        const id = r.store.list()[0].id
        const v = views(r)
        const one = v.prompt(id)!
        const d = (await v.detail("root"))!
        const all = [...d.questions, ...d.permissions]
        assert.equal(one.whole, false)
        assert.deepEqual(one.items, [])
        assert.notEqual((all[0] as { whole?: boolean }).whole, true)
        assert.doesNotMatch(JSON.stringify([one, all]), /hunter2/)
        await r.done()
      }
    })

  it("is served once a chat showed it", async () => {
    const r = await rig({ scrub: scrubbers.masks })
    await r.ev("form.created", form("Ship it?", "to prod"))
    await r.card()
    await sleep(100)
    const one = views(r).prompt(r.store.list()[0].id)!
    assert.equal(one.whole, true)
    assert.deepEqual(one.items[0].details, ["to prod", ""])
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

describe("an edit permission", () => {
  it("says the diff is not shown, in the chat, on ntfy and in the app", async () => {
    const published: Publish[] = []
    const r = await rig({ ntfy: published })
    await r.ev("permission.asked", {
      ...perm("src/a.ts"),
      action: "edit",
    })
    const note = /Diff not shown, only the file path\./
    assert.match((await r.card()).text, note)
    await r.tg.waitFor(() => published[0])
    assert.match(published[0].message, note)
    assert.match(r.store.list()[0].request ?? "", note)
    await r.done()
  })
})

describe("a tool's input", () => {
  const plainText = (m: { text: string }) =>
    m.text.replace(/&quot;/g, '"').replace(/&amp;/g, "&")
  const ask = async (
    r: Awaited<ReturnType<typeof rig>>,
    id: string,
    data: object,
  ) => {
    const before = r.sends().length
    await r.ev("permission.asked", {
      ...perm("ls"),
      ...("action" in data && { metadata: undefined }),
      ...data,
      id,
    })
    const card = await r.tg.waitFor(() =>
      r
        .sends()
        .slice(before)
        .find((m) => buttons(m).includes("Deny")),
    )
    await sleep(20)
    const p = r.store.list().find((x) => x.requestID === id)!
    const app = (await views(r).detail("root"))!.permissions.find(
      (x) => x.id === p.id,
    )!
    return { id: p.id, card, app }
  }

  it("is shown in the chat, on ntfy and in the app, and then allowed", async () => {
    const published: Publish[] = []
    const r = await rig({ ntfy: published })
    for (const [i, [name, data, lines]] of WHOLE.entries()) {
      published.length = 0
      const { id, card, app } = await ask(r, `per_w${i}`, data)
      const always = data.save !== undefined
      assert.deepEqual(
        buttons(card),
        ["Allow once", ...(always ? ["Always"] : []), "Deny"],
        name,
      )
      assert.equal(app.always, always, name)
      const texts = [plainText(card), published[0].message!, app.detail ?? ""]
      for (const t of texts) {
        for (const l of lines) assert.ok(t.includes(l), `${name}: ${t}`)
        if (always) assert.ok(t.includes("Always also allows: *"), name)
      }
      if (!always)
        assert.equal(
          (await r.bridge.answerPermissionFromClient(id, "always")).ok,
          false,
          name,
        )
      const out = await r.bridge.answerPermissionFromClient(id, "once")
      assert.equal(out.ok, true, name)
    }
    await r.done()
  })

  it("that is not known, cut or masked leaves Deny only", async () => {
    const published: Publish[] = []
    const r = await rig({ ntfy: published })
    for (const [i, [name, data, why, seen]] of HIDDEN.entries()) {
      const { id, card, app } = await ask(r, `per_h${i}`, data)
      assert.deepEqual(buttons(card), ["Deny"], name)
      assert.ok(card.text.includes(why), `${name}: ${card.text}`)
      assert.ok(published[i].message!.includes(why), name)
      assert.equal(published[i].actions, undefined, name)
      assert.equal(app.detail, undefined, name)
      assert.equal(app.why, why, name)
      for (const t of [plainText(card), published[i].message!]) {
        assert.match(t, /Answer at the Mac/, name)
        assert.ok(!seen || t.includes(seen), `${name}: ${t}`)
        assert.doesNotMatch(
          t,
          /[\u0301\u0307\u0335\u0338\u200b\u202e\u{e0061}]/u,
          name,
        )
      }
      for (const c of ["once", "always"] as const) {
        const out = await r.bridge.answerPermissionFromClient(id, c)
        assert.equal(out.ok, false, name)
        assert.equal(out.text, `#${id}: ${why}. Answer at the Mac.`, name)
        r.tg.callback(CHAT, r.tg.lastMessageId, `p:${id}:${c[0]}`, THREAD)
      }
      r.tg.message(CHAT, `#${id} once`, undefined, THREAD)
    }
    await sleep(500)
    assert.deepEqual(r.seen.permissions, [])
    assert.ok(
      !/aaaaaaaa|hunter22/.test(JSON.stringify([r.tg.calls, published])),
    )
    await r.done()
  })

  it("shows what its agent and session names hide", async () => {
    const r = await rig()
    r.host.session = async (id) => ({
      id,
      agent: "co\u202eord",
      directory: "/w/shop",
      title: "Fix\nit",
    })
    const { card } = await ask(r, "per_1", {})
    assert.match(card.text, /co\\u202eord/)
    assert.doesNotMatch(card.text, /\u202e|Fix\nit/)
    await r.done()
  })

  it("was not looked at when an older version stored the request", async () => {
    const r = await rig()
    const { id } = await ask(r, "per_1", { save: ["*"] })
    r.store.update(id, { allow: undefined })
    assert.ok(r.store.get(id)!.request && r.store.get(id)!.shown?.length)
    for (const c of ["o", "a"]) await r.tap(`p:${id}:${c}`)
    for (const c of ["once", "always"] as const)
      assert.equal((await r.bridge.answerPermissionFromClient(id, c)).ok, false)
    const [app] = (await views(r).detail("root"))!.permissions
    assert.equal(app.detail, undefined)
    assert.deepEqual(r.seen.permissions, [])
    await r.tap(`p:${id}:r`)
    assert.deepEqual(r.seen.permissions, ["reject"])
    await r.done()
  })

  it("is answered at the Mac with tier 3 alone", async () => {
    const published: Publish[] = []
    const r = await rig({ ntfy: published, permissions: { tier: 3 } })
    await r.ev("permission.asked", { ...perm("ls"), save: ["*"] })
    await sleep(100)
    const id = r.store.list()[0].id
    for (const c of ["o", "a", "r"]) await r.tap(`p:${id}:${c}`)
    for (const c of ["once", "always", "reject"] as const)
      assert.equal((await r.bridge.answerPermissionFromClient(id, c)).ok, false)
    assert.deepEqual(r.sends().flatMap(buttons), [])
    assert.ok(published.every((p) => p.actions === undefined))
    assert.deepEqual(r.seen.permissions, [])
    await r.done()
  })
})

describe("a rollback", () => {
  it("lets the v0.54.0 loader read what this version writes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-rollback-"))
    const file = join(dir, "pending.jsonl")
    const asked: Pending = {
      id: "a1",
      kind: "permission",
      requestID: "per_1",
      sessionID: "root",
      rootSessionID: "root",
      title: "Fix",
      action: "bash",
      refs: { telegram: "7" },
      askedAt: Date.now(),
      state: "pending",
    }
    const now = new PendingStore(file)
    now.put({ ...asked, request: "bash: ls" })
    now.update("a1", { shown: ["telegram"], allow: ["once"] })
    await now.flush()

    const before = new OldPendingStore(file)
    await before.load()
    const {
      request: _request,
      shown: _shown,
      allow: _allow,
      ...read
    } = before.get("a1") as Pending
    assert.deepEqual(read, asked)
    assert.equal(before.byRequest("per_1")?.id, "a1")
    before.update("a1", { state: "answered" })
    await before.flush()

    const again = new PendingStore(file)
    await again.load()
    assert.equal(again.get("a1")?.state, "answered")
    assert.equal(again.get("a1")?.request, "bash: ls")
    await rm(dir, { recursive: true })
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

  /** As Telegram counts: the text left after the markup is parsed, in UTF-16 units. */
  const visible = (html: string) =>
    html
      .replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&").length
  const fixed = "\n\n⚠️ Not approvable here: . Answer at the Mac.".length

  it("delivers a message of exactly 4096 untouched, though its markup is longer", async () => {
    const message = "&".repeat(500) + "x".repeat(500)
    const reason = "r".repeat(4096 - 1000 - fixed)
    const text = await sent({ message, unshown: reason })
    assert.equal(visible(text), 4096)
    assert.ok(text.includes("x".repeat(500) + "\n\n⚠️"))
  })

  it("delivers one over in reduced form", async () => {
    const reason = "r".repeat(4097 - 1000 - fixed)
    const text = await sent({ message: "x".repeat(1000), unshown: reason })
    assert.equal(visible(text), 4096)
    assert.ok(text.includes("x…\n\n⚠️"))
    assert.ok(text.includes(reason))
  })

  it("never cuts a character in two", async () => {
    const message = "😀".repeat(500)
    // Over by two, so the cut lands inside a pair.
    const reason = "r".repeat(4098 - 1000 - fixed)
    const text = await sent({ message, unshown: reason })
    assert.ok(visible(text) <= 4096, String(visible(text)))
    assert.ok(text.includes("…\n\n⚠️"))
    assert.ok(text.includes(reason))
    assert.doesNotMatch(text, /\p{Surrogate}/u)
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
