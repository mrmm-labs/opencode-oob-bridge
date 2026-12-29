import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { Bridge, type BridgeEvent, type Host } from "./bridge.ts"
import { parseConfig, type Config } from "./config.ts"
import { PendingStore } from "./pending.ts"
import { Router } from "./routing.ts"
import { startSb, type SbHost, type SbModule } from "./sb.ts"
import { SESSIONLESS } from "./sbchat.ts"

/** What the host itself throws: the core hands the event on again, and says it failed when that does not help. */
const HOST_DOWN = new Error("host is down")
/** The core has its own words for a session the host no longer has. */
const SESSION_GONE = Object.assign(new Error("no session"), { status: 404 })
/** The reasons of a refusal the core has words for; of any other it only says "not supported". */
const CODES = new Set(["chat_off"])

type Reader = {
  session: string
  host: SbHost
  applied?: { has(id: string): boolean; add(id: string): Promise<void> }
}
type Over = {
  remote?: "off" | "once"
  /** Without the bridge's command and card handlers. */
  bare?: boolean
  /** Of an OpenCode that takes no answer to a permission. */
  noPermissions?: boolean
  /** Of a bridge that has no way to send files or lines to the chat. */
  noOutlet?: boolean
  dir?: string
}

async function rig(o: Over = {}) {
  const cfg = parseConfig({
    chat: { deny: [{ agent: "^ops$" }] },
    channels: {
      ntfy: { server: "http://127.0.0.1:9", topics: { out: "o", in: "i" } },
    },
    permissions: { remote: o.remote ?? "once" },
    transport: "sb",
    sb: { module: "/m.ts", socketDir: "/s" },
  }) as Config
  const state = {
    agent: "build",
    fail: undefined as Error | undefined,
    noNotice: false,
  }
  const did: unknown[][] = []
  const note = async (...a: unknown[]) => {
    if (state.fail) throw state.fail
    did.push(a)
  }
  const host = {
    session: async (id: string) => ({
      id,
      agent: state.agent,
      directory: "/w/shop",
      title: "Fix",
    }),
    root: (id: string) => id,
    prompt: (...a: unknown[]) => note("prompt", ...a),
    replyForm: (...a: unknown[]) => note("replyForm", ...a),
    replyPermission: o.noPermissions
      ? undefined
      : (...a: unknown[]) => note("replyPermission", ...a),
    interrupt: async () => (await note("interrupt"), true),
    undo: async () => (await note("undo"), true),
    compact: () => note("compact"),
    rename: () => note("rename"),
    switchAgent: () => note("agent"),
    switchModel: () => note("model"),
    resume: async () => {},
    busy: () => false,
    agents: async () => [{ id: "build", label: "Build" }],
    models: async () => [],
    createSession: async () => ({ id: "new" }),
  } as unknown as Host
  const router = new Router(cfg, async () => true)
  router.setAfk("on", Infinity)
  router.set("root", true)
  const bridge = new Bridge(cfg, host, [], new PendingStore(), router)
  Object.assign(bridge, { resumeWatchMs: 20, resumePollMs: 5 })
  const published: [string, Record<string, unknown>][] = []
  const readers: Reader[] = []
  const mod = {
    socketCore: () => ({ state: async () => ({ features: ["if_whole"] }) }),
    startBridgeClient: () => ({
      publish: async (type: string, data: Record<string, unknown>) => {
        if (state.noNotice && type.endsWith("session.notice"))
          throw new Error("core is down")
        published.push([type.replace("local.opencode.", ""), data])
      },
      answered: async () => {},
      view: async () => [],
      stop: async () => {},
    }),
    BridgeReader: class {
      constructor(c: Reader) {
        readers.push(c)
      }
      async stop() {}
    },
  } as unknown as SbModule
  const sb = (await startSb({
    cfg,
    actions: bridge.actions,
    ...(o.bare
      ? {}
      : {
          card: (s, what) => bridge.cardCommand(s, what),
          command: (m, ch) => bridge.sbCommand(m, ch),
        }),
    chats: () => bridge.chatSessions(),
    log: () => {},
    load: async () => mod,
    excluded: (s, asked) => bridge.excluded(s, asked),
    schedule: () => () => {},
    dir: o.dir,
  }))!
  if (!o.noOutlet) bridge.onFiles(sb.files)
  bridge.onTurn((t) => sb.turn(t))
  assert.equal((await bridge.setChat("root", true)).ok, true)
  await sb.chat("root", true)
  const ask = (type: string, data: object) =>
    sb.onEvent({ type, data } as unknown as BridgeEvent, "root")
  await ask("form.created", {
    form: {
      id: "f1",
      sessionID: "root",
      metadata: { kind: "question" },
      fields: [
        {
          key: "q",
          type: "string",
          title: "Pick",
          custom: false,
          options: [{ value: "red", label: "red" }],
        },
      ],
    },
  })
  await ask("permission.asked", {
    id: "p1",
    sessionID: "root",
    action: "websearch",
    resources: ["ls"],
    metadata: { query: "ls" },
  })
  return { bridge, state, did, published, readers, host: readers[0]!.host }
}
type Rig = Awaited<ReturnType<typeof rig>>

/** Why the run ended without an effect and without a reason its sender can read, or undefined when it had one. */
async function silence(r: Rig, run: () => Promise<unknown>) {
  const effects = r.did.length
  const sent = r.published.length
  let err: (Error & { refused?: boolean; reason?: string }) | undefined
  try {
    await run()
  } catch (e) {
    err = e as Error
  }
  const said = r.published
    .slice(sent)
    .some(
      ([type, d]) =>
        type === "file.send" ||
        ((type === "command.reply" || type === "session.notice") &&
          String(d.text ?? "").trim() !== ""),
    )
  if (!err)
    return said || r.did.length > effects
      ? undefined
      : "it ended without a word"
  if (err === HOST_DOWN || err === SESSION_GONE) return undefined
  if (!err.refused) return `it only threw "${err.message}"`
  return said || CODES.has(err.reason ?? "")
    ? undefined
    : "it refused without a reason"
}

const by = "operator:1"
const message = (r: Rig, more: object = {}) =>
  r.host.message({
    session: "root",
    text: "hi",
    by,
    files: [],
    mode: "queue",
    id: "m1",
    ...more,
  })
const answer = (r: Rig, id: string, choice: string, who = by) =>
  r.host.answer({ session: "root", id, choice, by: who })
const command = (r: Rig, name: string, more: object = {}) =>
  r.host.command({ session: "root", name, args: [], by, ...more })

type Case = {
  /** It must reach the host: a refusal is not enough. */
  takes?: true
  over?: Over
  before?: (r: Rig) => unknown
  run: (r: Rig) => Promise<unknown>
}
const ops = (r: Rig) => void (r.state.agent = "ops")
const off = (r: Rig) => r.bridge.setChat("root", false)
const fails = (e: Error) => (r: Rig) => void (r.state.fail = e)
const lostFile = (r: Rig) => message(r, { by: "system:chat", id: undefined })

/** By handler of the host the core calls. A delivery state reaches the bridge as a message of `system:chat`. */
const CASES: Record<string, Record<string, Case>> = {
  message: {
    taken: { takes: true, run: (r) => message(r) },
    "chat is off": { before: off, run: (r) => message(r) },
    "blocked by chat.deny": { before: ops, run: (r) => message(r) },
    "the session is gone": {
      before: fails(SESSION_GONE),
      run: (r) => message(r),
    },
    "the host failed": { before: fails(HOST_DOWN), run: (r) => message(r) },
    "no session": { run: (r) => message(r, { session: SESSIONLESS }) },
    "no session, a reply to a menu that is gone": {
      run: (r) => message(r, { session: SESSIONLESS, reply_to: "old" }),
    },
    "delivery state": { takes: true, run: lostFile },
    "delivery state, chat is off": { takes: true, before: off, run: lostFile },
    "delivery state, blocked by chat.deny": { before: ops, run: lostFile },
  },
  answer: {
    "question taken": { takes: true, run: (r) => answer(r, "f1", "red") },
    "question, not offered": { run: (r) => answer(r, "f1", "green") },
    "question, too long": { run: (r) => answer(r, "f1", "x".repeat(201)) },
    "question, not the operator": {
      run: (r) => answer(r, "f1", "red", "system:chat"),
    },
    // as direct mode: only a permission needs chat on
    "question, chat is off": {
      takes: true,
      before: off,
      run: (r) => answer(r, "f1", "red"),
    },
    "question, chat is off, not offered": {
      before: off,
      run: (r) => answer(r, "f1", "green"),
    },
    "question, chat is off, not the operator": {
      before: off,
      run: (r) => answer(r, "f1", "red", "system:chat"),
    },
    "question, blocked by chat.deny": {
      before: ops,
      run: (r) => answer(r, "f1", "red"),
    },
    "question, the host failed": {
      before: fails(HOST_DOWN),
      run: (r) => answer(r, "f1", "red"),
    },
    "permission taken": { takes: true, run: (r) => answer(r, "p1", "once") },
    "permission rejected": {
      takes: true,
      run: (r) => answer(r, "p1", "reject"),
    },
    "permission, chat is off": {
      before: off,
      run: (r) => answer(r, "p1", "once"),
    },
    "permission rejected, chat is off": {
      takes: true,
      before: off,
      run: (r) => answer(r, "p1", "reject"),
    },
    "permission, not offered": { run: (r) => answer(r, "p1", "always") },
    "permission, OpenCode takes none": {
      over: { noPermissions: true },
      run: (r) => answer(r, "p1", "once"),
    },
  },
  command: {
    ...Object.fromEntries(
      (
        "stop interrupt resume steer model agent variant effort status undo compact rename qa update new sessions " +
        "afk back auto version night digest projects topics trace chat help frobnicate"
      )
        .split(" ")
        .flatMap((name) => [
          [name, { run: (r: Rig) => command(r, name) }],
          [
            `${name}, no session`,
            { run: (r: Rig) => command(r, name, { session: SESSIONLESS }) },
          ],
        ]),
    ),
    "too long": {
      run: (r) => command(r, "rename", { args: ["x".repeat(4001)] }),
    },
    "chat is off": { before: off, run: (r) => command(r, "compact") },
    "blocked by chat.deny": { before: ops, run: (r) => command(r, "compact") },
    "the host failed": {
      before: fails(HOST_DOWN),
      run: (r) => command(r, "compact"),
    },
    "card stop, blocked by chat.deny": {
      before: ops,
      run: (r) => command(r, "stop", { card: true }),
    },
    "no command handler": {
      over: { bare: true },
      run: (r) => command(r, "status"),
    },
    "card diff, no outlet": {
      over: { noOutlet: true },
      run: (r) => command(r, "diff", { card: true }),
    },
    ...Object.fromEntries(
      ["diff", "continue", "qa", "update", "stop"].flatMap((name) => [
        [`card ${name}`, { run: (r: Rig) => command(r, name, { card: true }) }],
        [
          `card ${name}, chat is off`,
          { before: off, run: (r: Rig) => command(r, name, { card: true }) },
        ],
      ]),
    ),
  },
}

/** The handlers and cases that end without an effect or a reason. */
async function silent(cases: typeof CASES, wrap = (r: Rig) => r) {
  const found: string[] = []
  for (const name of Object.keys((await rig()).host))
    if (!cases[name]) found.push(`${name}: a handler without a case here`)
  for (const [name, list] of Object.entries(cases))
    for (const [what, c] of Object.entries(list)) {
      const r = wrap(await rig(c.over))
      await c.before?.(r)
      const effects = r.did.length
      const why =
        (await silence(r, () => c.run(r))) ??
        (c.takes && r.did.length === effects ? "it was not taken" : undefined)
      if (why) found.push(`${name} (${what}): ${why}`)
    }
  return found
}

describe("sb: what the bridge cannot do is said", () => {
  it("ends every event from the core in an effect or a reason", async () => {
    assert.deepEqual(await silent(CASES), [])
  })

  it("names a handler that has no case, and one that says nothing", async () => {
    const { message: _, ...rest } = CASES
    assert.deepEqual(await silent({ ...rest, answer: {}, command: {} }), [
      "message: a handler without a case here",
    ])
    const mute = (r: Rig) => ({
      ...r,
      host: { ...r.host, message: async () => {} },
    })
    assert.deepEqual(
      await silent(
        { answer: {}, command: {}, message: { taken: CASES.message!.taken! } },
        mute,
      ),
      ["message (taken): it ended without a word"],
    )
  })

  it("answers what has no session by a command.reply without one", async () => {
    const r = await rig()
    const sent = r.published.length
    await message(r, { session: SESSIONLESS })
    await command(r, "compact", { session: SESSIONLESS })
    const replies = r.published.slice(sent)
    assert.equal(replies.length, 2)
    for (const [type, d] of replies) {
      assert.equal(type, "command.reply")
      assert.equal(d.ok, false)
      assert.equal("session" in d, false)
      assert.ok(d.text)
    }
  })

  it("marks a refusal as told only when its notice was delivered", async () => {
    const refused = {
      message: (r: Rig) => (ops(r), message(r)),
      "delivery state": (r: Rig) => (ops(r), lostFile(r)),
      "answer, not offered": (r: Rig) => answer(r, "f1", "green"),
      "answer, chat.deny": (r: Rig) => (ops(r), answer(r, "p1", "once")),
    }
    for (const [what, run] of Object.entries(refused))
      for (const noNotice of [false, true]) {
        const r = await rig()
        r.state.noNotice = noNotice
        await assert.rejects(run(r), (e: { refused?: boolean }) => {
          assert.equal(e.refused, true, what)
          assert.equal("told" in e && e.told, !noNotice, what)
          return true
        })
      }
  })

  it("does not speak of a refused delivery state as a message the operator typed", async () => {
    const r = await rig()
    ops(r)
    await assert.rejects(lostFile(r))
    const [type, d] = r.published.at(-1)!
    assert.equal(type, "session.notice")
    assert.doesNotMatch(String(d.text), /Not delivered/)
    assert.match(String(d.text), /session could not be told .*file.*chat\.deny/)
  })

  // The two silences on purpose.
  it("says nothing of an answer to a closed question: the core drops it", async () => {
    const r = await rig()
    const sent = r.published.length
    assert.equal(await answer(r, "closed", "red"), "gone")
    assert.deepEqual(r.did, [])
    assert.equal(r.published.length, sent)
  })

  it("gives the reader the ids already applied, so a repeat ends there in silence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sb-refusal-"))
    try {
      const { applied } = (await rig({ dir })).readers[0]!
      await applied!.add("e1")
      assert.equal(applied!.has("e1"), true)
      assert.equal((await rig({ dir })).readers[0]!.applied!.has("e1"), true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
