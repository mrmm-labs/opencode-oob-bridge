import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"

import type { BridgeEvent, Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { Actions } from "./core/actions.ts"
import { mapEvent, startSb, type SbHost, type SbModule } from "./sb.ts"

const ASKED = "local.opencode.question.asked"
const NOTE = "⚠ Answer at the Mac: "
type Asked = {
  id: string
  text: string
  if_whole?: { options?: string[]; free_text?: boolean }
}

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

/** The bridge with a core that closes a question at its first answer, as the real one does. */
async function rig(
  o: { dir?: string; redact?: string; chats?: string[] } = {},
) {
  const cfg = parseConfig({
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
    },
    transport: "sb",
    ...(o.redact ? { redact: o.redact } : {}),
    sb: { module: "/m.ts", socketDir: "/s" },
  }) as Config
  const replies: unknown[][] = []
  const asked: Asked[] = []
  const closed: string[] = []
  const state = { down: false }
  const hosts = new Map<
    string,
    { host: SbHost; onAnswered(a: object): unknown }
  >()
  const host = {
    replyForm: async (...a: unknown[]) => void replies.push(a),
  } as unknown as Host
  const no = async () => ({ ok: false, text: "" })
  const actions = new Actions({
    cfg,
    host,
    now: Date.now,
    denial: () => undefined,
    setChat: no,
    setWatch: no,
    resume: no,
    answer: no,
  })
  const mod = {
    socketCore: () => ({ state: async () => ({ features: ["if_whole"] }) }),
    startBridgeClient: () => ({
      publish: async (type: string, data: Asked) => {
        if (type !== ASKED) return
        if (state.down) throw new Error("down")
        assert.ok(data.text.length <= 4000)
        asked.push(data)
      },
      answered: async (_s: string, id: string) => void closed.push(id),
      view: async () => [],
      stop: async () => {},
    }),
    BridgeReader: class {
      constructor(c: {
        session: string
        host: SbHost
        onAnswered(a: object): unknown
      }) {
        hosts.set(c.session, c)
      }
      async stop() {}
    },
  } as unknown as SbModule
  const sb = (await startSb({
    cfg,
    actions,
    log: () => {},
    dir: o.dir,
    chats: () => o.chats ?? ["root"],
    load: async () => mod,
  }))!
  return {
    sb,
    replies,
    asked,
    closed,
    state,
    last: () => asked.at(-1)!,
    async ask(...fields: object[]) {
      await sb.onEvent(
        {
          type: "form.created",
          data: {
            form: {
              id: "f1",
              sessionID: "child",
              metadata: { kind: "question" },
              fields,
            },
          },
        } as BridgeEvent,
        "root",
      )
      return asked.at(-1)!
    },
    async answer(id: string, choice: string) {
      const by = "operator:telegram:1"
      const r = hosts.get("root")!
      const out = await r.host.answer({ session: "root", id, choice, by })
      if (out === "ok") await r.onAnswered({ session: "root", id, by })
      return out
    },
  }
}

const color = {
  key: "color",
  type: "string",
  title: "Color",
  options: ["red", "blue"],
  custom: false,
}
const why = { key: "why", type: "string", title: "Why" }
const parts = {
  key: "parts",
  type: "multiselect",
  title: "Parts",
  options: ["door", "wall", "roof", "floor"],
  custom: false,
}

describe("sb forms: several fields", () => {
  it("asks one field after the other and answers the host once", async () => {
    const r = await rig()
    const a = await r.ask(color, why, parts)
    assert.equal(a.text, "Question 1 of 3\nColor\n1. red\n2. blue")
    assert.deepEqual(a.if_whole, { options: ["red", "blue"] })
    assert.equal(await r.answer(a.id, "blue"), "ok")
    const b = r.last()
    assert.equal(b.text, "Question 2 of 3\nWhy")
    assert.deepEqual(b.if_whole, { free_text: true })
    assert.equal(await r.answer(b.id, "I like it"), "ok")
    const c = r.last()
    assert.match(c.text, /^Question 3 of 3\nParts\n1\. door/)
    assert.deepEqual(r.replies, [])
    assert.equal(await r.answer(c.id, "1,3"), "ok")
    assert.deepEqual(r.replies, [
      [
        "child",
        "f1",
        { color: "blue", why: "I like it", parts: ["door", "roof"] },
      ],
    ])
    assert.equal(r.asked.length, 3)
    assert.equal(new Set(["f1", a.id, b.id, c.id]).size, 4)
    assert.deepEqual(r.closed, [a.id, b.id, c.id])
  })

  it("asks and answers every step with chat off", async () => {
    const r = await rig({ chats: [] })
    const a = await r.ask(color, why)
    assert.deepEqual(a.if_whole, { options: ["red", "blue"] })
    assert.equal(await r.answer(a.id, "blue"), "ok")
    assert.deepEqual(r.last().if_whole, { free_text: true })
    assert.equal(await r.answer(r.last().id, "I like it"), "ok")
    assert.deepEqual(r.replies, [
      ["child", "f1", { color: "blue", why: "I like it" }],
    ])
  })

  for (const type of ["form.replied", "form.cancelled"] as const)
    it(`closes the open step when the terminal ends the form: ${type}`, async () => {
      const r = await rig()
      const a = await r.ask(color, why)
      await r.answer(a.id, "red")
      const b = r.last()
      await r.sb.onEvent(
        { type, data: { id: "f1", sessionID: "child" } } as BridgeEvent,
        "root",
      )
      assert.deepEqual(r.closed, [a.id, b.id])
      assert.equal(await r.answer(b.id, "late"), "gone")
      assert.equal(r.asked.length, 2)
      assert.deepEqual(r.replies, [])
    })

  it("keeps the first value over a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sb-forms-"))
    dirs.push(dir)
    const first = await rig({ dir })
    const a = await first.ask(color, why)
    await first.answer(a.id, "red")
    await first.sb.stop()
    const second = await rig({ dir })
    assert.equal(await second.answer(first.last().id, "because"), "ok")
    assert.deepEqual(second.replies, [
      ["child", "f1", { color: "red", why: "because" }],
    ])
    await second.sb.stop()
  })

  it("changes nothing on a late answer to an earlier step", async () => {
    const r = await rig()
    const a = await r.ask(color, why)
    await r.answer(a.id, "red")
    assert.equal(await r.answer(a.id, "blue"), "gone")
    assert.equal(r.asked.length, 2)
    await r.answer(r.last().id, "x")
    assert.deepEqual(r.replies, [["child", "f1", { color: "red", why: "x" }]])
  })

  it("keeps the step when the next one could not be published", async () => {
    const r = await rig()
    const a = await r.ask(color, why)
    const unhandled: unknown[] = []
    const note = (err: unknown) => unhandled.push(err)
    process.on("unhandledRejection", note)
    r.state.down = true
    await assert.rejects(r.answer(a.id, "red"))
    await new Promise((done) => setImmediate(done))
    process.off("unhandledRejection", note)
    assert.deepEqual(unhandled, [])
    r.state.down = false
    assert.equal(await r.answer(a.id, "red"), "ok")
    assert.equal(r.last().text, "Question 2 of 2\nWhy")
  })

  it("asks no step when one field cannot be shown", async () => {
    for (const [bad, reason] of [
      [{ ...why, title: "ghp_" + "a1B2".repeat(9) }, /secret|masked/i],
      [{ ...why, title: "x".repeat(4001) }, /the text was cut/],
      [{ ...why, title: "a\u200bb" }, /cannot be seen|hidden|character/i],
      [{ key: "n", type: "number", title: "How many" }, /cannot show/],
      [{ ...why, hidden: true }, /cannot show/],
      [{ ...why, when: [{ key: "color" }] }, /cannot show/],
      [{ ...why, key: "color" }, /cannot show/],
    ] as const) {
      const r = await rig()
      const q = await r.ask(color, bad)
      assert.equal(r.asked.length, 1)
      assert.equal(q.id, "f1")
      assert.equal(q.if_whole, undefined)
      assert.match(q.text.slice(q.text.lastIndexOf(NOTE)), reason)
      await assert.rejects(r.answer("f1", "red"))
      assert.deepEqual(r.replies, [])
    }
  })
})

describe("sb forms: several choices", () => {
  it("shows a numbered list without buttons and says how to answer", async () => {
    const r = await rig()
    const q = await r.ask(parts)
    assert.equal(
      q.text,
      "Parts\n1. door\n2. wall\n3. roof\n4. floor\n\nType the numbers of your choices, with commas between them.",
    )
    assert.deepEqual(q.if_whole, { free_text: true })
    await r.answer(q.id, "3, 1,3")
    assert.deepEqual(r.replies, [["child", "f1", { parts: ["roof", "door"] }]])
  })

  it("asks again under a new id when a number is not in the list", async () => {
    for (const custom of [false, true]) {
      const r = await rig()
      const a = await r.ask({ ...parts, custom })
      await r.answer(a.id, "1,9")
      const b = r.last()
      assert.notEqual(b.id, a.id)
      assert.match(b.text, /^⚠ .*did not fit/)
      assert.deepEqual(r.replies, [])
      assert.equal(await r.answer(a.id, "2"), "gone")
      await r.answer(b.id, "1,3")
      assert.deepEqual(r.replies, [
        ["child", "f1", { parts: ["door", "roof"] }],
      ])
    }
  })

  it("takes own text only where the field allows it", async () => {
    const r = await rig()
    const q = await r.ask({ ...parts, custom: true })
    await r.answer(q.id, "1,window")
    assert.deepEqual(r.replies, [
      ["child", "f1", { parts: ["door", "window"] }],
    ])
    const s = await rig()
    await s.answer((await s.ask(parts)).id, "1,window")
    assert.deepEqual(s.replies, [])
    assert.equal(s.asked.length, 2)
  })

  it("only ever chooses what was shown", async () => {
    let seed = 7
    const rnd = (n: number) =>
      ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % n
    const words = ["a", "b, c", "3", "x y", "12", "É", "0", "1,2", "last"]
    const bits = [
      "1",
      "2",
      "3",
      "9",
      "0",
      "-1",
      "1.5",
      "",
      " ",
      "a",
      "b, c",
      "é",
    ]
    let taken = 0
    for (let n = 0; n < 400; n++) {
      const options = words.filter(() => rnd(2))
      if (!options.length) continue
      const r = await rig()
      const q = await r.ask({ ...parts, options })
      const typed = Array.from(
        { length: 1 + rnd(3) },
        () => bits[rnd(bits.length)],
      ).join(",")
      await r.answer(q.id, typed)
      const got = (r.replies[0]?.[2] as { parts: string[] } | undefined)?.parts
      if (!got) {
        assert.equal(r.asked.length, 2, `${typed} is asked again`)
        continue
      }
      taken++
      assert.ok(got.length > 0)
      assert.equal(new Set(got).size, got.length)
      for (const v of got) assert.ok(options.includes(v), `${typed}: ${v}`)
    }
    assert.ok(taken > 50, `${taken} accepted`)
  })
})

describe("sb: what `redact` hides stays at the Mac", () => {
  const secretive = {
    ...color,
    title: "Colour of Atlas",
    options: ["crimson", "navy"],
  }
  const leaks = /Atlas|crimson|navy|Why|payroll|chmod/
  const form = (...fields: object[]) =>
    ({
      type: "form.created",
      data: {
        form: {
          id: "f1",
          sessionID: "child",
          title: "Atlas plan",
          metadata: { kind: "question" },
          fields,
        },
      },
    }) as BridgeEvent
  const permission = {
    type: "permission.asked",
    data: {
      id: "p1",
      sessionID: "child",
      action: "bash",
      resources: ["chmod 600 payroll.csv"],
      metadata: { command: "chmod 600 payroll.csv" },
    },
  } as unknown as BridgeEvent

  it("sends no detail with `title`, to any core", () => {
    for (const rules of [undefined, {}])
      for (const ev of [form(secretive), form(secretive, why), permission]) {
        const m = mapEvent(ev, "all", "root", rules, { mode: "title" })!
        assert.doesNotMatch(JSON.stringify(m.data), leaks)
        assert.match(JSON.stringify(m.data), /details hidden/)
        assert.equal(m.data.if_whole, undefined)
        assert.equal(m.open.offered, undefined)
      }
  })

  it("sends the head with `head:n` and offers no answer to the rest", () => {
    for (const ev of [form(secretive), permission]) {
      const m = mapEvent(ev, "all", "root", {}, { mode: "head", n: 6 })!
      assert.doesNotMatch(JSON.stringify(m.data), /crimson|navy|payroll/)
      assert.match(JSON.stringify(m.data), /…/)
      assert.match(JSON.stringify(m.data), /the redact setting hides/)
      assert.equal(m.data.if_whole, undefined)
    }
    const all = mapEvent(
      form(secretive),
      "all",
      "root",
      {},
      {
        mode: "head",
        n: 500,
      },
    )!
    assert.deepEqual(all.data.if_whole, { options: ["crimson", "navy"] })
  })

  it("counts the header of a single question, which is sent too", () => {
    const long = {
      ...color,
      title: `Colour of the ${"x".repeat(30)} Atlas`,
      description: "Go?",
    }
    const m = mapEvent(form(long), "all", "root", {}, { mode: "head", n: 20 })!
    assert.doesNotMatch(m.data.text as string, /x{30} Atlas/)
    assert.equal(m.data.if_whole, undefined)
  })

  it("follows the setting of the config, also for the next step after a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sb-forms-"))
    dirs.push(dir)
    const hidden = await rig({ redact: "title" })
    const q = await hidden.ask(secretive)
    assert.doesNotMatch(JSON.stringify(q), leaks)
    await assert.rejects(hidden.answer(q.id, "crimson"))
    assert.deepEqual(hidden.replies, [])

    const before = await rig({ dir })
    const a = await before.ask(color, why)
    const after = await rig({ dir, redact: "title" })
    await after.answer(a.id, "red")
    assert.doesNotMatch(JSON.stringify(after.last()), leaks)
    assert.equal(after.last().if_whole, undefined)
  })
})
