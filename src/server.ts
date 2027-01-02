/**
 * The server half: the bridge runs once, inside the OpenCode server, and sees
 * every session. A TUI only pilots it (src/remote.ts).
 *
 * The server plugin API has no form-reply call, so a question answered from a
 * chat is handed to an attached TUI, which makes the reply.
 */
import { AgentSends } from "./sender.ts"
import { randomUUID } from "node:crypto"
import { access } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Plugin } from "@opencode/plugin"

import {
  Bridge,
  type BridgeEvent,
  type Host,
  type SessionInfo,
} from "./bridge.ts"
import { ApprovalService } from "./approvals/service.ts"
import { KeychainStore } from "./approvals/keystore.ts"
import { connectorTypes } from "./connectors/index.ts"
import type { Connector } from "./connectors/types.ts"
import { dataDir, loadConfig, type Config } from "./config.ts"
import { watchButtons } from "./buttonfile.ts"
import { buttonsPath } from "./paths.ts"
import { DigestLog } from "./digest.ts"
import { Control, sqliteProbe } from "./control.ts"
import { Core } from "./core/index.ts"
import { startSb } from "./sb.ts"
import { Deadman, selfCheck, urlProblem } from "./deadman.ts"
import type { LinkClient } from "./link/client.ts"
import { edgeAuth, startLink } from "./link/start.ts"
import { scrubClient, withScrub } from "./scrub.ts"
import { resolveToken } from "./token.ts"
import { acquire, read as readLock, type Lock } from "./lock.ts"
import { log } from "./logger.ts"
import { resolveOtel, Telemetry } from "./otel.ts"
import { serviceClient, type ServiceClient } from "./serviceclient.ts"
import { fileTool, type FileOutcome } from "./sendfile.ts"
import { traces } from "./trace.ts"
import { PendingStore } from "./pending.ts"
import { PERMISSION_HOLD_MS, permissionHold } from "./permhold.ts"
import { watchLock } from "./screenlock.ts"
import { definition, type FormRelay } from "./rpc.ts"
import { Router } from "./routing.ts"
import { OvernightStore } from "./overnight.ts"
import { UnsaidStore } from "./unsaid.ts"
import { SettingsStore } from "./settings.ts"
import { isObject, sleep, TimedOut, withTimeout } from "./util.ts"
import { startWatchdog } from "./watchdog.ts"
import { RUNNING } from "./version.ts"

type Context = Plugin.Context

export const EVENTS: BridgeEvent["type"][] = [
  "form.created",
  "form.replied",
  "form.cancelled",
  "permission.asked",
  "permission.replied",
  "session.inbox.enqueued",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.renamed",
  "session.model.selected",
  "session.agent.selected",
  "session.text.delta",
  "session.text.ended",
]
/** Read by the controller only: what leaves a session's inbox, and sessions that are gone. */
const WATCH = [
  "session.inbox.delivered",
  "session.inbox.cancelled",
  "session.deleted",
  "session.viewed",
]

/**
 * Read only to see that a turn is alive: not passed to the core API or the bridge. A turn stuck on
 * one call makes none of these; a long, healthy one makes some.
 */
const ACTIVITY = [
  "session.tool.called",
  "session.tool.progress",
  "session.tool.success",
  "session.tool.failed",
  "session.step.started",
  "session.step.ended",
  "session.reasoning.delta",
]

const RESUME_TEXT =
  "Continue from where you left off: messages are waiting in your inbox. This was started from the chat bridge."
const FORM_WAIT_MS = 10_000
const STANDBY_MS = 15_000
/** How long a call to the host may take before the bridge goes on without its answer; tests shorten it. */
export const timings: {
  sessionGetMs: number
  stallMs?: number
  watchMs?: number
  buttonsMs?: number
  permissionHoldMs: number
} = { sessionGetMs: 8_000, permissionHoldMs: PERMISSION_HOLD_MS }

type Info = {
  id: string
  parentID?: string
  agent?: string
  title?: string
  location?: { directory?: string }
  model?: { providerID: string; id: string; variant?: string }
  time?: { busy?: number; idle?: number; viewed?: number }
}

/** What the server has told us of each session, so the bridge can read it without waiting. */
export class Sessions {
  readonly info = new Map<string, Info>()
  readonly running = new Set<string>()
  private readonly get: (id: string) => Promise<Info | undefined>
  private readonly needAgent: boolean
  private readonly pending = new Map<string, Promise<Info | undefined>>()

  /** `needAgent`: a `chat.deny` rule reads the agent, so `load` asks again for one not known. */
  constructor(
    get: (id: string) => Promise<Info | undefined>,
    needAgent = false,
  ) {
    this.get = get
    this.needAgent = needAgent
  }

  /** One lookup of a session at a time: an older answer never lands after a newer one. */
  private lookup(id: string): Promise<Info | undefined> {
    let p = this.pending.get(id)
    if (!p) {
      p = this.get(id).finally(() => this.pending.delete(id))
      this.pending.set(id, p)
    }
    return p
  }

  /** Loads a session and its parents, once. */
  async ensure(id: string | undefined): Promise<void> {
    for (let i = 0; id && i < 8 && !this.info.has(id); i++) {
      const info = await this.lookup(id)
      if (!info) return
      this.info.set(id, info)
      const { busy, idle } = info.time ?? {}
      if (busy !== undefined && (idle === undefined || busy > idle))
        this.running.add(id)
      id = info.parentID
    }
  }

  /** `ensure`, and the agent of a session that had none when it was first read. */
  async load(id: string): Promise<Info | undefined> {
    await this.ensure(id)
    const info = this.info.get(id)
    if (this.needAgent && info && !info.agent) {
      const agent = (await this.lookup(id))?.agent
      // an event may have named it meanwhile
      if (agent && !info.agent) info.agent = agent
    }
    return info
  }

  root(id: string): string {
    let cur = id
    for (let i = 0; i < 8; i++) {
      const p = this.info.get(cur)?.parentID
      if (!p) break
      cur = p
    }
    return cur
  }

  /** Keeps the cache current from the events that change it. */
  apply(e: { type: string; data?: unknown }): void {
    const d = (isObject(e.data) ? e.data : {}) as Record<string, unknown>
    const id = typeof d.sessionID === "string" ? d.sessionID : undefined
    if (!id) return
    const info = this.info.get(id)
    switch (e.type) {
      case "session.execution.started":
        this.running.add(id)
        break
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
        this.running.delete(id)
        break
      case "session.renamed":
        if (info && typeof d.title === "string") info.title = d.title
        break
      case "session.viewed":
        if (info && typeof d.idle === "number")
          info.time = { ...info.time, viewed: d.idle }
        break
      case "session.agent.selected":
        if (info && typeof d.agent === "string") info.agent = d.agent
        break
      case "session.step.started":
        // the host stores no agent for a session that runs on the default one: only its steps name it
        if (
          this.needAgent &&
          info &&
          !info.agent &&
          typeof d.agent === "string"
        )
          info.agent = d.agent
        break
      case "session.model.selected":
        if (info && isObject(d.model)) info.model = d.model as Info["model"]
        break
      case "session.deleted":
        this.info.delete(id)
        this.running.delete(id)
        break
    }
  }
}

export const toSession = (i: Info): SessionInfo => ({
  id: i.id,
  parentID: i.parentID,
  agent: i.agent,
  directory: i.location?.directory,
  title: i.title,
  viewed: i.time && i.time.viewed !== undefined,
  activeAt: Math.max(i.time?.busy ?? 0, i.time?.idle ?? 0) || undefined,
  model: i.model?.id,
  modelRef: i.model && {
    providerID: i.model.providerID,
    id: i.model.id,
    variant: i.model.variant,
  },
})

const list = <T>(r: unknown): T[] =>
  Array.isArray(r)
    ? r
    : isObject(r) && Array.isArray(r.data)
      ? (r.data as T[])
      : []

/** Waits for a TUI to make a form reply the server cannot. */
class FormRelays {
  private readonly open = new Map<
    string,
    {
      ok: () => void
      fail: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  ask(
    emit: (r: FormRelay & { to?: string }) => void,
    r: Omit<FormRelay, "token">,
    to?: string,
  ): Promise<void> {
    if (!to)
      return Promise.reject(
        new Error(
          "No OpenCode window is open to deliver this answer. Answer it at the Mac.",
        ),
      )
    const token = randomUUID()
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.open.delete(token)
        fail(
          new Error(
            "No OpenCode window took the answer in time. Answer it at the Mac.",
          ),
        )
      }, FORM_WAIT_MS)
      timer.unref?.()
      this.open.set(token, { ok, fail, timer })
      emit({ ...r, token, to })
    })
  }

  done(token: string, ok: boolean, error?: string): boolean {
    const o = this.open.get(token)
    if (!o) return false
    clearTimeout(o.timer)
    this.open.delete(token)
    if (ok) o.ok()
    else o.fail(new Error(error || "The reply was refused"))
    return true
  }

  clear(): void {
    for (const [t, o] of this.open) {
      clearTimeout(o.timer)
      o.fail(new Error("The bridge restarted"))
      this.open.delete(t)
    }
  }
}

export function serverHost(
  ctx: Context,
  sessions: Sessions,
  forms: (r: Omit<FormRelay, "token">) => Promise<void>,
  canReplyForm?: () => boolean | Promise<boolean>,
  requestState?: Host["requestState"],
  openRequests?: Host["openRequests"],
  queued?: Host["queued"],
): Host {
  return {
    async session(id) {
      const i = await sessions.load(id)
      return i && toSession(i)
    },
    root: (id) => sessions.root(id),
    peek: (id) => {
      const i = sessions.info.get(id)
      return (
        i && {
          agent: i.agent,
          directory: i.location?.directory,
          title: i.title,
        }
      )
    },
    replyForm: (sessionID, formID, answer) =>
      forms({ sessionID, formID, answer }),
    canReplyForm,
    requestState,
    openRequests,
    queued,
    replyPermission: (sessionID, requestID, decision) =>
      ctx.permission.reply({ sessionID, requestID, decision } as never),
    prompt: async (sessionID, text, delivery, files) => {
      await ctx.session.prompt({
        sessionID,
        text,
        delivery,
        files: files?.map((f) => ({
          uri: "data:" + f.mime + ";base64," + f.data,
          source: { type: "inline" as const },
          name: f.name,
        })),
      })
    },
    busy: (id) => sessions.running.has(id),
    createSession: async ({ directory, agent, model }) => {
      const info = await ctx.session.create({
        location: { directory },
        agent,
        model,
      })
      return { id: info.id }
    },
    switchModel: (sessionID, model) =>
      ctx.session.switchModel({ sessionID, model }),
    switchAgent: (sessionID, agent) =>
      ctx.session.switchAgent({ sessionID, agent }),
    interrupt: async (sessionID) =>
      (await ctx.session.interrupt({ sessionID })).interrupted,
    compact: async (sessionID) => {
      await ctx.session.compact({ sessionID })
    },
    rename: (sessionID, title) => ctx.session.update({ sessionID, title }),
    // The one public way to wake a session: a synthetic message that resumes it.
    resume: async (sessionID) => {
      await ctx.session.synthetic({
        sessionID,
        text: RESUME_TEXT,
        description: "Resumed from the chat",
        resume: true,
      })
    },
    synthetic: async (sessionID, text, resume) => {
      await ctx.session.synthetic({
        sessionID,
        text,
        description: "Overnight scope",
        resume,
      })
    },
    undo: async (sessionID) => {
      const last = list<{ id?: string; type?: string }>(
        await ctx.session.context({ sessionID }),
      )
        .filter((m) => m.type === "user")
        .at(-1)
      if (!last?.id) return false
      await forms({
        sessionID,
        formID: "",
        answer: {},
        kind: "undo",
        messageID: last.id,
      })
      return true
    },
    messages: async (sessionID, limit) => {
      type Part = { type?: string; text?: string }
      type Msg = {
        type?: string
        text?: string
        content?: Part[]
        time?: { created?: number }
      }
      return list<Msg>(await ctx.session.context({ sessionID }))
        .flatMap((m) => {
          const at = m.time?.created ?? 0
          if (m.type === "user" || m.type === "synthetic")
            return typeof m.text === "string"
              ? [{ role: m.type, text: m.text, at }]
              : []
          if (m.type !== "assistant") return []
          const text = (m.content ?? [])
            .filter((c) => c.type === "text" && typeof c.text === "string")
            .map((c) => c.text)
            .join("\n")
          return text ? [{ role: "assistant", text, at }] : []
        })
        .slice(-limit)
    },
    diff: async (directory) =>
      list<{
        file: string
        status: string
        additions: number
        deletions: number
        patch: string
      }>(await ctx.vcs.diff({ location: { directory }, mode: "working" })),
    agents: async () =>
      list<{ id: string; name: string; mode: string; hidden?: boolean }>(
        await ctx.agent.list(),
      )
        .filter((a) => a.mode !== "subagent" && !a.hidden)
        .map((a) => ({ id: a.id, label: a.name })),
    models: async () =>
      list<{
        providerID: string
        id: string
        name: string
        enabled: boolean
        status: string
        type?: string
        variants: Array<{ id: string }>
      }>(await ctx.model.list())
        .filter(
          (m) =>
            m.enabled &&
            m.status !== "deprecated" &&
            (m.type === undefined || m.type === "chat"),
        )
        .map((m) => ({
          // `id`, not `modelID`: a Fast tier shares the upstream model of its base
          ref: m.providerID + "/" + m.id,
          name: m.name,
          variants: m.variants.map((v) => v.id),
        })),
  }
}

type Running = {
  control: Control
  sendFile: Bridge["sendFile"]
  stop(): Promise<void>
}

/** The answer the TUI's status call gives: JSON values only. */
const statusSnapshot = (control: Control, roots: string[]) =>
  plain(control.snapshot(roots))

/** Starts the heartbeat when `deadman.url` is set and usable; otherwise says why not and sends nothing. */
async function startDeadman(o: {
  cfg: Config
  dir: string
  version: string
  control: Control
  bridge: Bridge
  rpcRegistered: () => boolean
  link?: LinkClient
}): Promise<Deadman | undefined> {
  const d = o.cfg.deadman
  let url: string | undefined
  let token: string | undefined
  if (d.url) {
    const why = urlProblem(d.url)
    if (why) log("deadman_refused", { reason: why })
    else {
      token = await resolveToken(d.token).catch((err: Error) => {
        log("deadman_token_error", { message: err.message })
        return undefined
      })
      if (token) url = d.url
      else log("deadman_refused", { reason: "no token" })
    }
  }
  if (!url && !o.link) return undefined
  const lockFile = join(o.dir, "owner.lock")
  const dm = new Deadman({
    url,
    token,
    link: o.link,
    intervalMs: d.intervalSeconds * 1000,
    version: o.version,
    check: () =>
      selfCheck({
        snapshot: () => statusSnapshot(o.control, []),
        rpcRegistered: o.rpcRegistered,
        lockHeld: async () => (await readLock(lockFile))?.pid === process.pid,
        channels: () => o.bridge.status().channels,
      }),
  })
  dm.start()
  return dm
}

async function boot(
  ctx: Context,
  cfg: Config,
  lock: Extract<Lock, { held: true }>,
  forms: FormRelays,
  emit: (r: FormRelay & { to?: string }) => void,
  restart: () => Promise<void>,
  dir: string,
  rpcRegistered: () => boolean,
  instances = 1,
  service: ServiceClient = serviceClient(),
  sends = new AgentSends(),
): Promise<Running> {
  const tel = new Telemetry(resolveOtel(cfg.otel))
  traces.attach(tel, cfg.log.level)
  const settings = new SettingsStore(join(dir, "settings.json"))
  await settings.load()
  const nightStore = new OvernightStore(join(dir, "overnight.json"))
  await nightStore.load()
  let deadmanRef: Deadman | undefined
  // Under `sb` no channel runs here: the core's channel plugins own them, and a second poller would fight theirs.
  const connectors: Connector[] = (
    cfg.transport === "sb" ? [] : Object.entries(cfg.channels)
  ).map(([name, c]) => {
    const connector = connectorTypes[c.type].create(
      {
        name,
        dir,
        tel,
        settings: {
          get: () => settings.channel(name),
          set: (patch) => settings.set(name, patch),
        },
      },
      c.options,
    )
    connector.enabled = settings.channel(name).enabled ?? c.enabled
    return cfg.scrub
      ? withScrub(connector, scrubClient(cfg.scrub), log)
      : connector
  })
  const store = new PendingStore(join(dir, "pending.jsonl"))
  await store.load()
  const router = new Router(cfg)
  for (const [id, v] of Object.entries(settings.sessions()))
    router.set(id, v.on, v.channel, v.awayMinutes)
  const screen = cfg.away.lock ? watchLock() : undefined
  if (screen) router.setLocked(screen.locked)

  const needAgent = cfg.chat.deny.some((d) => d.agent)
  const sessions = new Sessions(async (id) => {
    try {
      return (await withTimeout(
        ctx.session.get({ sessionID: id }),
        timings.sessionGetMs,
        "session.get",
      )) as unknown as Info
    } catch (err) {
      if (err instanceof TimedOut)
        log("host_timeout", { call: "session.get", message: err.message })
      return undefined
    }
  }, needAgent)
  let control!: Control
  // The service answers a form with no window open; a TUI relays it only when the service cannot.
  const replyForm = async (r: Omit<FormRelay, "token">): Promise<void> => {
    if (await service.ready()) {
      try {
        return await service.reply(r)
      } catch (err) {
        log("form_reply_service_failed", { message: (err as Error).message })
        // A form the service does not have is not in a window either.
        if (/not found/i.test((err as Error).message)) throw err
        if (control.pickTui() === undefined)
          throw new Error(
            "The OpenCode service refused the answer (" +
              (err as Error).message +
              "). Answer it at the Mac.",
          )
      }
    }
    return forms.ask(emit, r, control.pickTui())
  }
  const host = serverHost(
    ctx,
    sessions,
    replyForm,
    async () => control.pickTui() !== undefined || (await service.ready()),
    (kind, sessionID, requestID) => service.state(kind, sessionID, requestID),
    (kind, sessionID) => service.open(kind, sessionID),
    (sessionID) => service.queued(sessionID),
  )
  host.agentSent = (from, to, text) => sends.take(from, to, text)
  const digest = new DigestLog(join(dir, "digest.jsonl"))
  await digest.load()
  const unsaid = new UnsaidStore(join(dir, "notices.json"))
  await unsaid.load()
  const bridge = new Bridge(
    cfg,
    host,
    connectors,
    store,
    router,
    Date.now,
    tel,
    digest,
    unsaid,
  )
  const db = join(dirname(dir), "opencode.db")
  const probe = await access(db).then(
    () => sqliteProbe(db),
    () => undefined,
  )
  control = new Control({
    bridge,
    router,
    settings,
    cfg,
    host,
    owner: lock.owner,
    version: RUNNING,
    restart,
    probe,
    overnight: nightStore,
    deadman: () =>
      !cfg.deadman.url && !cfg.link.url
        ? "unconfigured"
        : deadmanRef?.acknowledged()
          ? "ok"
          : "unacked",
  })
  const edge = edgeAuth(cfg, bridge)
  const core = new Core({
    cfg,
    dir,
    bridge,
    host,
    control,
    version: RUNNING,
    edge: edge.edge,
    sources: {
      tail: [
        ["server", host.messages && ((id, n) => host.messages!(id, n))],
        ["events", undefined],
      ],
      diff: [
        [
          "server",
          async (_id, d) => (d && host.diff ? host.diff(d) : undefined),
        ],
        ["tui", undefined],
      ],
      todos: [["server", undefined]],
    },
  })
  control.core = core
  const approvals = new ApprovalService({
    cfg: () => cfg.approvals,
    dir,
    keys: new KeychainStore(),
    connectors: () => bridge.connectors(),
    away: () => router.away(),
    app: () => cfg.miniApp.url,
  })
  const sb = await startSb({
    cfg,
    actions: bridge.actions,
    card: (session, what) => bridge.cardCommand(session, what),
    command: (m, ch) => bridge.sbCommand(m, ch),
    hold: (s, message, onto) => bridge.holdBehind(s, message, onto),
    release: (s, answered) => bridge.releaseHeld(s, answered),
    busy: (s) => host.busy(s),
    delivery: (s) => bridge.delivery(s),
    log,
    dir,
    chats: () => bridge.chatSessions(),
    excluded: (s, asked) => bridge.excluded(s, asked),
    gate: (action, decision) =>
      approvals.gate({ action, decision }).kind === "allow",
    canReply: () => host.canReplyForm?.() ?? true,
    quiet: (kind) => bridge.quietFor(kind),
    fields: () => bridge.cardFields(),
  })
  control.sb = sb
  bridge.onChat((root) => void sb?.chat(root, bridge.chatEnabled(root)))
  if (sb) bridge.onTurn((t) => sb.turn(t))
  if (sb) bridge.onInput((i) => void sb.input(i))
  if (sb) bridge.onStatus((s) => sb.status(s), sb.topics)
  if (sb) bridge.onFiles(sb.files)
  if (sb) bridge.onQuestions(sb.questions)
  await core.start()
  const link = startLink({ cfg, core, edge })
  control.link = link
  core.approvals = approvals
  bridge.setPermissionGate((o) => approvals.gate(o))
  control.approvals = approvals
  if (cfg.transport !== "sb") await approvals.start()
  const deadman = await startDeadman({
    cfg,
    dir,
    version: RUNNING,
    control,
    bridge,
    rpcRegistered,
    link,
  })
  deadmanRef = deadman
  for (const [id, v] of Object.entries(settings.sessions())) {
    if (v.chat) bridge.restoreChat(id)
    if (v.delivery === "queue" || v.delivery === "steer")
      bridge.restoreDelivery(id, v.delivery)
  }
  void sb?.republish()

  const ac = new AbortController()
  const handle = async (ev: { type: string; data?: unknown }, id?: string) => {
    await sessions.ensure(id)
    sessions.apply(ev)
    core.event(ev.type, id ? sessions.root(id) : undefined)
    // The session's own id: a deleted child must not end its parent's reader.
    if (ev.type === "session.deleted" && id) void sb?.deleted(id)
    if ((EVENTS as string[]).includes(ev.type)) {
      void bridge.onEvent(ev as unknown as BridgeEvent)
      void sb
        ?.onEvent(
          ev as unknown as BridgeEvent,
          id ? sessions.root(id) : undefined,
        )
        .catch((err) =>
          log("sb_event_error", { type: ev.type, message: err.message }),
        )
    }
  }
  // The stream is read at once and never waits for the host: events of one session run in order,
  // and a session the host does not answer for holds up no other.
  const lanes = new Map<string, Promise<void>>()
  const dispatch = (ev: { type: string; data?: unknown }, id?: string) => {
    const fail = (err: unknown) =>
      log("event_error", { type: ev.type, message: (err as Error).message })
    if (!id) return void handle(ev).catch(fail)
    const next = (lanes.get(id) ?? Promise.resolve())
      .then(() => handle(ev, id))
      .catch(fail)
      .finally(() => {
        if (lanes.get(id) === next) lanes.delete(id)
      })
    lanes.set(id, next)
  }
  // Before both transports, so that neither knows of a permission that is answered at once.
  const permissions = await permissionHold({
    ms: timings.permissionHoldMs,
    file: join(dir, "held-permissions.json"),
    open: (sessionID) => service.open("permission", sessionID),
    tell: (e) => dispatch(e, e.data.sessionID),
  })
  const feed = async () => {
    while (!ac.signal.aborted) {
      const opened = Date.now()
      let seen = 0
      try {
        for await (const e of ctx.event.subscribe({
          types: [...EVENTS, ...WATCH, ...ACTIVITY] as never,
          signal: ac.signal,
        })) {
          seen++
          const ev = e as unknown as { type: string; data?: unknown }
          const d = (isObject(ev.data) ? ev.data : {}) as Record<
            string,
            unknown
          >
          const form = isObject(d.form) ? d.form : {}
          const id =
            (typeof d.sessionID === "string" && d.sessionID) ||
            (typeof form.sessionID === "string" && form.sessionID) ||
            undefined
          if (id)
            void sessions
              .ensure(id)
              .then(() => {
                if (ev.type === "session.step.started") sessions.apply(ev)
                bridge.activity(sessions.root(id))
              })
              .catch(() => {})
          if ((ACTIVITY as string[]).includes(ev.type)) continue
          control.onEvent(ev)
          if (!permissions.take(ev as unknown as BridgeEvent))
            dispatch(ev, id || undefined)
        }
        if (!ac.signal.aborted)
          log("event_stream_ended", { events: seen, ms: Date.now() - opened })
      } catch (err) {
        if (!ac.signal.aborted)
          log("event_stream_error", { message: (err as Error).message })
      }
      await sleep(2000, ac.signal)
    }
  }
  // before the first event or tap; what it says waits for the channels
  let started = false
  const early: string[] = []
  const buttons = await watchButtons({
    path: buttonsPath(),
    dir,
    apply: (b) => bridge.setButtons(b),
    tell: (text) => void (started ? bridge.say(text) : early.push(text)),
    everyMs: timings.buttonsMs,
  })
  void feed()
  const unwatch = startWatchdog({
    channels: () => bridge.status().channels,
    restart,
    stallMs: timings.stallMs,
    everyMs: timings.watchMs,
  })
  bridge.start()
  permissions.resume()
  started = true
  for (const text of early) void bridge.say(text)
  control.buttons = buttons
  control.start()
  log("server_started", {
    version: RUNNING,
    otel: tel.enabled(),
    channels: connectors.map((c) => c.id),
    transport: cfg.transport,
    rules: cfg.rules.length,
    probe: probe !== undefined,
    instances,
    directory: (ctx.location as { directory?: string } | undefined)?.directory,
  })
  return {
    control,
    sendFile: (sessionID, input) => bridge.sendFile(sessionID, input),
    async stop() {
      unwatch()
      buttons.stop()
      await deadman?.stop()
      await link?.stop()
      ac.abort()
      await permissions.stop()
      await sb?.stop()
      await approvals.stop()
      await core.stop()
      control.stop()
      screen?.stop()
      forms.clear()
      await bridge.stop()
      await settings.flush()
      await tel.dispose()
    },
  }
}

/**
 * The host accepts only JSON values in an RPC answer or event: an object key
 * holding `undefined` is refused as `rpc.invalid_output`. A round trip drops those keys.
 */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T

/** Logs what a handler throws before the host turns it into `rpc.internal`. */
const guard =
  <A, R>(method: string, fn: (input: A) => Promise<R>) =>
  async (input: A): Promise<R> => {
    try {
      return plain(await fn(input))
    } catch (err) {
      log("rpc_error", { method, message: (err as Error).message })
      throw err
    }
  }

type Registration = {
  dispose(): Promise<void>
  events: { emit: (...a: never[]) => Promise<void> }
}

/** One plugin instance: OpenCode sets the plugin up once per location of the server, all in one process. */
type Member = {
  ctx: Context
  reg?: Registration
  tool?: { dispose(): Promise<void> }
  hooks?: Array<{ dispose(): Promise<void> }>
}

type Held = Extract<Lock, { held: true }>

/**
 * What every instance in this process shares. The RPC registry of the host is
 * per location, so each instance registers it; one of them, the owner, runs
 * the bridge, and every instance answers through it. The file lock only keeps
 * a second process out.
 */
class Hub {
  readonly members = new Set<Member>()
  readonly forms = new FormRelays()
  readonly sends = new AgentSends()
  cfg: Config | undefined
  /** Read once, when the first instance joins: a retry later must not look elsewhere. */
  private dir = ""
  private lock: Held | undefined
  private running: Running | undefined
  private owner: Member | undefined
  private foreign: number | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private chain: Promise<unknown> = Promise.resolve()

  private readonly standbyMs: number
  private readonly service: ServiceClient | undefined
  private readonly isService: () => boolean
  private notService = false

  constructor(
    standbyMs = STANDBY_MS,
    service?: ServiceClient,
    isService: () => boolean = runsAsService,
  ) {
    this.standbyMs = standbyMs
    this.service = service
    this.isService = isService
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => {})
    return next
  }

  /** Asks the instances' locations to relay a form reply: only the window it names acts. */
  readonly emit = (r: FormRelay & { to?: string }): void => {
    for (const m of this.members)
      void (
        m.reg?.events.emit as unknown as
          | ((n: string, d: unknown) => Promise<void>)
          | undefined
      )?.("form", plain(r)).catch((err: Error) =>
        log("form_relay_error", { message: err.message }),
      )
  }

  /** Notes each prompt an agent sends. Without the hooks such a prompt only says who it is from. */
  private async watchSends(
    ctx: Context,
  ): Promise<Array<{ dispose(): Promise<void> }>> {
    const { tool } = ctx as unknown as {
      tool?: {
        hook?(
          name: string,
          fn: (call: unknown) => void,
        ): Promise<{ dispose(): Promise<void> }>
      }
    }
    if (!tool?.hook) return []
    const made = await Promise.allSettled([
      tool.hook("execute.before", (c) => this.sends.before(c)),
      tool.hook("execute.after", (c) => this.sends.after(c)),
    ])
    return made.flatMap((h) => {
      if (h.status === "fulfilled") return [h.value]
      log("tool_hook_error", { message: String(h.reason) })
      return []
    })
  }

  /** The `oob_send_file` tool's work: the owner's bridge, or why there is none. */
  private async sendFile(
    sessionID: string,
    input: Record<string, unknown>,
  ): Promise<FileOutcome> {
    if (this.running) return this.running.sendFile(sessionID, input)
    return {
      ok: false,
      error:
        this.foreign && this.foreign > 0
          ? "the bridge runs in another OpenCode process"
          : "the bridge is starting",
    }
  }

  /** The controller, or why there is none. */
  control(): Control {
    if (this.running) return this.running.control
    throw new Error(
      this.notService
        ? "The bridge runs in the OpenCode service, not in this process"
        : this.foreign && this.foreign > 0
          ? "The bridge runs in another OpenCode process (pid " +
            this.foreign +
            ")"
          : "The bridge is starting",
    )
  }

  async join(ctx: Context, cfg: Config): Promise<() => Promise<void>> {
    this.cfg = cfg
    this.dir ||= dataDir()
    const member: Member = { ctx }
    this.members.add(member)
    const ctl = () => this.control()
    member.reg = (await ctx.rpc.register(definition, {
      status: guard("status", async (input: unknown) => {
        const i = (isObject(input) ? input : {}) as {
          tui?: string
          inputAt?: number
          roots?: unknown
          version?: unknown
        }
        const roots = Array.isArray(i.roots)
          ? i.roots.filter((r): r is string => typeof r === "string")
          : []
        ctl().heartbeat(
          String(i.tui ?? "tui"),
          i.inputAt,
          typeof i.version === "string" ? i.version : undefined,
        )
        ctl().watch(roots, String(i.tui ?? "tui"))
        return statusSnapshot(ctl(), roots) as never
      }),
      op: guard("op", async (input: unknown) => {
        const i = (isObject(input) ? input : {}) as {
          op?: string
          args?: Record<string, unknown>
        }
        return (await ctl().op(String(i.op ?? ""), i.args)) as never
      }),
      formDone: guard("formDone", async (input: unknown) => {
        const i = (isObject(input) ? input : {}) as {
          token?: string
          ok?: boolean
          error?: string
        }
        return {
          ok: this.forms.done(String(i.token ?? ""), i.ok === true, i.error),
        } as never
      }),
    } as never)) as unknown as Registration
    // Every instance offers the tool; the owner's bridge answers it.
    member.tool = await (
      ctx as unknown as {
        tool?: {
          transform(
            fn: (e: { add(t: never): void }) => void,
          ): Promise<{ dispose(): Promise<void> }>
        }
      }
    ).tool
      ?.transform((editor) =>
        editor.add(fileTool((id, input) => this.sendFile(id, input)) as never),
      )
      .catch((err: Error) => {
        log("tool_register_error", { message: err.message })
        return undefined
      })
    member.hooks = await this.watchSends(ctx)
    await this.serial(() => this.elect())
    return () => this.leave(member)
  }

  private async elect(): Promise<void> {
    const owner = [...this.members][0]
    if (this.running || !owner || !this.cfg) return
    if (this.cfg.owner === "service" && !this.isService()) {
      if (!this.notService) log("server_not_service", { pid: process.pid })
      this.notService = true
      return
    }
    if (!this.lock) {
      const l = await acquire(join(this.dir, "owner.lock"))
      if (!l.held) {
        if (this.foreign !== l.owner?.pid)
          log("server_standby", { owner: l.owner?.pid })
        this.foreign = l.owner?.pid ?? -1
        this.timer ??= setInterval(() => {
          void this.serial(() => this.elect())
        }, this.standbyMs)
        this.timer.unref?.()
        return
      }
      this.lock = l
    }
    this.foreign = undefined
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.owner = owner
    this.running = await boot(
      owner.ctx,
      this.cfg,
      this.lock,
      this.forms,
      this.emit,
      () => this.restart(),
      this.dir,
      () => [...this.members].some((m) => m.reg !== undefined),
      this.members.size,
      this.service,
      this.sends,
    )
  }

  /** Restarts the bridge only: the instances and the RPC stay. */
  private restart(): Promise<void> {
    return this.serial(async () => {
      await this.running?.stop()
      this.running = undefined
      this.owner = undefined
      await this.elect()
    })
  }

  private leave(member: Member): Promise<void> {
    return this.serial(async () => {
      if (!this.members.delete(member)) return
      await member.reg?.dispose().catch(() => {})
      await member.tool?.dispose().catch(() => {})
      for (const h of member.hooks ?? []) await h.dispose().catch(() => {})
      if (this.owner === member) {
        await this.running?.stop()
        this.running = undefined
        this.owner = undefined
      }
      if (this.members.size > 0) return this.elect()
      if (this.timer) clearInterval(this.timer)
      this.timer = undefined
      this.foreign = undefined
      this.dir = ""
      await this.lock?.release()
      this.lock = undefined
    })
  }
}

const HUB = Symbol.for("oob-bridge.hub.1")

/** Whether this process is `opencode serve --service`. */
const runsAsService = (): boolean =>
  process.argv.includes("serve") && process.argv.includes("--service")

/** Joins this instance to the bridge of the process, starting it if no instance has. */
export async function startServer(
  ctx: Context,
  o: {
    standbyMs?: number
    service?: ServiceClient
    isService?: () => boolean
  } = {},
): Promise<(() => Promise<void>) | undefined> {
  const cfg = await loadConfig()
  if (!cfg) return undefined
  if ("error" in cfg) {
    log("config_error", { message: cfg.error })
    return undefined
  }
  // On globalThis so a second copy of this module still finds the same hub.
  const g = globalThis as unknown as { [HUB]?: Hub }
  const hub = (g[HUB] ??= new Hub(o.standbyMs, o.service, o.isService))
  const leave = await hub.join(ctx, cfg)
  return async () => {
    await leave()
    if (hub.members.size === 0 && g[HUB] === hub) delete g[HUB]
  }
}
