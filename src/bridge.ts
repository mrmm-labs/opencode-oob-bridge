/**
 * The bridge: OpenCode events in, pushes out to the enabled connectors, replies
 * back in from any of them. It reads connector capabilities, never their type.
 *
 * Questions (tier 1) can be answered from a channel. Permission prompts are
 * tier 3: push only. There is deliberately no code path that replies to one.
 */
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { basename, join } from "node:path"

import type {
  Card,
  CardQuestion,
  Connector,
  ConnectorStatus,
  Home,
  Inbound,
  InboundFile,
  NotClosed,
  Outcome,
  Pairing,
  Push,
  SendStats,
  SessionState,
  TurnCard,
} from "./connectors/types.ts"
import { phoneTables } from "./connectors/telegram-markdown.ts"
import {
  asks,
  DEFAULTS,
  lookup,
  sends,
  STALE,
  unmet,
  type Buttons,
  type Field,
} from "./buttons.ts"
import { buildMenu, NAMES } from "./commandmenu.ts"
import { parseDuration, type NightSource } from "./overnight.ts"
import { DigestLog, digestText } from "./digest.ts"
import { UnsaidStore } from "./unsaid.ts"
import { digestDue, isQuiet } from "./quiet.ts"
import type { AgentOption } from "./agents.ts"
import { Actions, Refused, type Result } from "./core/actions.ts"
import type { Config, Delivery, SidebarMode } from "./config.ts"
import {
  buildPatch,
  drawDiff,
  fileList,
  secretCheck,
  showable,
} from "./diffimage.ts"
import {
  agentSession,
  claimOf,
  promptLine,
  type Claim,
  type Sender,
} from "./sender.ts"
import { filterSecrets, redact } from "./filter.ts"
import { breakdown, permissionDigest } from "./permdigest.ts"
import {
  checkAnswers,
  resolveAnswer,
  type Answer,
  type Question,
  type Reply,
} from "./inbound.ts"
import { Commands } from "./commands.ts"
import { log } from "./logger.ts"
import { format, isCustomized, type Kind, type Vars } from "./messages.ts"
import { noTelemetry, type Telemetry } from "./otel.ts"
import type { Pending, PendingStore } from "./pending.ts"
import { permissionShown, visible } from "./permission-shown.ts"
import { globToRegExp, type Router, type SessionFacts } from "./routing.ts"
import { scrubClient } from "./scrub.ts"
import {
  isSilent,
  lookOf,
  sharesTopics,
  topicOptions,
  type Look,
} from "./topiclook.ts"
import {
  delta,
  lastParagraph,
  MAX_SUMMARY,
  plain,
  shouldCard,
  stats,
  type Stats,
} from "./turncard.ts"
import {
  CAPTION_MAX,
  prepareFile,
  scanContents,
  type FileOutcome,
} from "./sendfile.ts"
import {
  isFinal,
  lastLine,
  renderSub,
  subDescription,
  type SubStatus,
} from "./subcards.ts"
import { traces } from "./trace.ts"
import {
  STUCK_UNKNOWN,
  clock,
  formatDuration,
  sleep,
  truncate,
  withTimeout,
} from "./util.ts"
import type { Gate } from "./approvals/service.ts"

/** The repository a directory belongs to: a git worktree is named after its main checkout, so all its worktrees share one topic. */
export async function repoName(directory: string): Promise<string> {
  try {
    const m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(
      await readFile(join(directory, ".git"), "utf8"),
    )
    if (m) return basename(m[1])
  } catch {}
  return basename(directory)
}

export type SessionInfo = {
  id: string
  parentID?: string
  agent?: string
  directory?: string
  title?: string
  /** A viewer (a TUI) has marked an idle transition viewed: false is a headless session. Unset when the host does not say. */
  viewed?: boolean
  /** When the session was last busy or idle, in epoch ms. Unset when the host does not say. */
  activeAt?: number
  model?: string
  modelRef?: { providerID: string; id: string; variant?: string }
}

/** A model a chat may pick. */
export type ModelOption = {
  /** `provider/model`. */
  ref: string
  name: string
  variants: string[]
}

/** What the bridge needs from OpenCode. */
export interface Host {
  session(id: string): Promise<SessionInfo | undefined>
  root(id: string): string
  /** Whether the host was seen sending this prompt from one session to another. Counts once. */
  agentSent?(from: string, to: string, text: string): boolean
  replyForm(sessionID: string, formID: string, answer: Answer): Promise<void>
  /**
   * Sends a user prompt into a session; never refused for being busy. `queue`
   * waits behind a running turn. `steer` is injected into the running turn:
   * the types describe a steered prompt as part of the turn it joined.
   */
  prompt(
    sessionID: string,
    text: string,
    delivery: Delivery,
    files?: InboundFile[],
  ): Promise<void>
  /** Whether a turn is running in the session. */
  busy(sessionID: string): boolean
  /** What is known of a session right now, without asking: for views that must not wait. */
  peek?(
    sessionID: string,
  ): { agent?: string; directory?: string; title?: string } | undefined
  /** Starts a session in a folder; the caller has checked the folder against the allowlist. */
  createSession(o: {
    directory: string
    agent?: string
    model?: { providerID: string; id: string }
  }): Promise<{ id: string }>
  /** Changes what the session's next prompts use. */
  switchModel(
    sessionID: string,
    model: { providerID: string; id: string; variant?: string },
  ): Promise<void>
  switchAgent(sessionID: string, agent: string): Promise<void>
  /** Whether a turn was running and has been stopped. */
  interrupt(sessionID: string): Promise<boolean>
  /** How many messages wait in the session's inbox, not yet delivered. Unset when the host cannot say. */
  queued?(sessionID: string): Promise<number | undefined>
  compact(sessionID: string): Promise<void>
  rename(sessionID: string, title: string): Promise<void>
  /** Stages a revert of the session's last turn through a TUI. False when there is nothing to revert. */
  undo?(sessionID: string): Promise<boolean>
  /** Whether a form reply can be delivered now (the service answers, or a TUI is attached). Unset: assume it can. */
  canReplyForm?(): boolean | Promise<boolean>
  /**
   * What OpenCode says of a form or permission request the bridge is waiting on: still `open`,
   * `answered` or `cancelled` when it says so, or `gone` when it no longer holds a form and
   * does not say why. Undefined when it cannot say. Absent when the host cannot.
   */
  requestState?(
    kind: "question" | "permission",
    sessionID: string,
    requestID: string,
  ): Promise<"open" | "answered" | "cancelled" | "gone" | undefined>
  /**
   * The ids of the forms or permission requests OpenCode holds open for a session: the list is the
   * proof that something is still asked. Undefined when it cannot say. Absent when the host cannot.
   */
  openRequests?(
    kind: "question" | "permission",
    sessionID: string,
  ): Promise<Set<string> | undefined>
  /** Answers a permission request. Absent when the host cannot. */
  replyPermission?(
    sessionID: string,
    requestID: string,
    decision: "once" | "always" | "reject",
  ): Promise<void>
  /** Wakes a session that holds messages it is not working on. Absent when the host cannot. */
  resume?(sessionID: string): Promise<void>
  /** A message the session reads as an instruction; it wakes the session when `resume` is true. */
  synthetic?(sessionID: string, text: string, resume: boolean): Promise<void>
  /** The tail of a session's conversation, oldest first. Absent when the host cannot read it. */
  messages?(
    sessionID: string,
    limit: number,
  ): Promise<Array<{ role: string; text: string; at: number }>>
  /** The working-tree changes of a folder. Absent when the host cannot read them. */
  diff?(directory: string): Promise<
    Array<{
      file: string
      status: string
      additions: number
      deletions: number
      patch: string
    }>
  >
  /** Primary agents the session can switch to: the id OpenCode takes, and the name to show. */
  agents(): Promise<AgentOption[]>
  /** Chat models of the configured providers. */
  models(): Promise<ModelOption[]>
}

type FormOption =
  | string
  | {
      value?: unknown
      label?: unknown
      title?: unknown
      name?: unknown
      description?: unknown
      detail?: unknown
    }

/** OpenCode 2.3 sends options as { value, label, description }; older or other shapes are read too. */
export type FormField = {
  key?: string
  type?: string
  title?: string
  description?: string
  options?: FormOption[]
  choices?: FormOption[]
  enum?: FormOption[]
  multiple?: boolean
  custom?: boolean
  hidden?: boolean
  when?: unknown[]
}

/** The OpenCode 2 events the bridge reads; payloads per @opencode/client generated types. */
export type BridgeEvent =
  | {
      type: "form.created"
      data: {
        form: {
          id: string
          sessionID: string
          title?: string
          metadata?: { kind?: unknown }
          fields?: FormField[]
        }
      }
    }
  | {
      type: "form.replied" | "form.cancelled"
      data: {
        id: string
        sessionID: string
        /** The values given, on a reply. */
        answer?: Record<string, unknown>
      }
    }
  | {
      type: "permission.asked"
      data: {
        id: string
        sessionID: string
        action: string
        resources?: string[]
        /** The patterns "always" would keep allowing. */
        save?: string[]
        message?: string
      }
    }
  | {
      type: "permission.replied"
      data: {
        requestID: string
        sessionID: string
        reply?: "once" | "always" | "reject"
      }
    }
  | {
      type: "session.inbox.enqueued"
      data: {
        sessionID: string
        inboxID?: string
        item?: {
          type?: string
          payload?: { text?: string; metadata?: unknown }
        }
      }
    }
  | {
      type:
        | "session.execution.started"
        | "session.execution.succeeded"
        | "session.execution.failed"
        | "session.execution.interrupted"
      data: { sessionID: string }
    }
  | { type: "session.renamed"; data: { sessionID: string; title: string } }
  | {
      type: "session.text.delta"
      data: {
        sessionID: string
        assistantMessageID: string
        ordinal: number
        delta: string
      }
    }
  | {
      type: "session.text.ended"
      data: {
        sessionID: string
        assistantMessageID: string
        ordinal: number
        text: string
      }
    }
  | {
      type: "session.model.selected"
      data: { sessionID: string; model: { id: string; variant?: string } }
    }
  | {
      type: "session.agent.selected"
      data: { sessionID: string; agent: string }
    }

const THREAD_MAX = 40
const EXPIRY_MS = 24 * 60 * 60 * 1000

const str = (v: unknown) => (typeof v === "string" ? v : undefined)

function option(o: FormOption): { label: string; detail?: string } {
  if (typeof o === "string") return { label: o }
  return {
    label: str(o.label) ?? str(o.title) ?? str(o.name) ?? String(o.value ?? ""),
    detail: str(o.description) ?? str(o.detail),
  }
}

let shapeLogged = false

export function toQuestions(fields: FormField[] = []): Question[] {
  if (!shapeLogged && fields.length) {
    shapeLogged = true
    const first = fields.map((f) => f.options ?? f.choices ?? f.enum)[0]?.[0]
    log("form_shape", {
      fields: fields.map((f) => Object.keys(f ?? {})),
      option:
        first && typeof first === "object" ? Object.keys(first) : typeof first,
    })
  }
  return fields
    .filter((f) => {
      const list = f.options ?? f.choices ?? f.enum
      return (
        f.key &&
        (f.type === "string" ||
          f.type === "multiselect" ||
          (Array.isArray(list) && list.length > 0))
      )
    })
    .map((f) => {
      const opts = (f.options ?? f.choices ?? f.enum ?? []).map(option)
      return {
        key: f.key!,
        header: f.title ?? "",
        text: f.description ?? f.title ?? "",
        options: opts.map((o) => o.label),
        details: opts.map((o) => o.detail ?? ""),
        multiple: f.type === "multiselect" || f.multiple === true,
        custom: f.custom !== false,
      }
    })
}

export function questionBody(qs: Question[]): string {
  const block = (q: Question) => {
    const lines = [q.text]
    q.options.forEach((o, i) => {
      const d = q.details?.[i]
      lines.push(`${i + 1}. ${o}${d ? ` — ${d}` : ""}`)
    })
    return lines.join("\n")
  }
  if (qs.length === 1) return block(qs[0])
  return qs.map((q, i) => `${i + 1}) ${q.header}\n${block(q)}`).join("\n\n")
}

/** A title already in brackets is left as it is. */
const bracketed = (t: string) => (t.startsWith("[") ? t : `[${t}]`)

const no = (text: string): Outcome => ({ ok: false, text })
const yes = (text: string): Outcome => ({ ok: true, text })

export type BridgeStatus = {
  channels: Array<{ id: string; enabled: boolean } & ConnectorStatus>
  /** Events not sent while the person was present, and the digests sent when they went away. */
  quiet: { held: number; digests: number }
  pending: number
  /** Permissions waiting at the Mac, one line per session. */
  waiting?: string[]
}

type Patch = {
  title?: string
  model?: string
  /** "" when the variant was cleared. */
  variant?: string
  agent?: string
}

type Routed = NonNullable<Awaited<ReturnType<Bridge["routed"]>>>

/** What a session did while the person was present: sent as one digest when they go away. */
type Unsent = {
  name: string
  finished: number
  failed: number
  asks: Map<
    string,
    {
      kind: "question" | "permission"
      sessionID: string
      /** Sends the ask as it would have been, once the person is away. */
      replay?: () => Promise<void>
    }
  >
}
type UnsentKind = "finished" | "failed" | "question" | "permission"
const PRESENCE_TICK_MS = 2000
const TOPIC_TICK_MS = 10_000
/** How long a line about the bridge that no channel took waits for its next try. */
const SAY_AGAIN_MS = 60_000
/** How long a stop waits for such a line that is being sent. */
const SAY_STOP_MS = 3000
/** A card's change waits this long for more to ride on the same edit. */
const SUB_DEBOUNCE_MS = 2_000
/** Least time between two edits of one subagent card. */
const SUB_GAP_MS = 8_000
/** A card that could not be made (no topic of its own) is tried again no sooner than this. */
const SUB_RETRY_MS = 30_000
/** A finished card is forgotten by the bridge, not removed from the chat, after this long. */
const SUB_KEEP_MS = 60 * 60_000

/** One subagent's card: what it shows and where it was posted. */
type Sub = {
  root: string
  depth: number
  agent: string
  desc: string
  status: SubStatus
  startedAt: number
  endedAt?: number
  last?: string
  refs: Record<string, string>
  shown: Record<string, string>
  /** Connectors whose card could not be edited: left alone, never replaced by a new message. */
  lost: Set<string>
  editedAt: number
  tried: number
  /** Whether the last flush showed it waiting, and for how many whole minutes it had run. */
  waiting: boolean
  minute: number
  timer?: ReturnType<typeof setTimeout>
  job?: Promise<void>
}
const TOPIC_SETTLE_MS = 30 * 60_000
const SLEEP_GAP_MS = 30_000
/** How often the cards of working sessions are checked for a stuck turn, and the step of the minutes they show. */
const STUCK_CHECK_MS = 30_000
const STUCK_STEP_MS = 5 * 60_000
const MAX_UNSENT = 200

/** How long the buttons of a turn card stay. */
export const CARD_BUTTONS_MS = 60 * 60_000
const NO_WINDOW =
  "Answer this at the Mac: no OpenCode window is open to take a reply."
const DIGEST_TICK_MS = 30_000
const HINT_EVERY_MS = 60 * 60_000
const FEED_MS = 100
/** How often prompts the bridge waits on are checked against OpenCode. */
export const RECONCILE_MS = 60_000
/** A prompt this young is not checked: OpenCode may not list it yet. */
const RECONCILE_GRACE_MS = 10_000
/** A session that fails this soon after it was created never started. */
const UNSTARTED_MS = 60_000
const PERMISSION_LABEL = {
  once: "Allow once",
  always: "Always",
  reject: "Deny",
} as const
const SENT_TTL_MS = 2 * 60_000
const MAX_MAC_PROMPT = 500
/** The shortest time between two edits of a permission digest. */
export const PERM_DIGEST_GAP_MS = 10_000

/** What the message core is told of the operator at the Mac: it alone decides away under transport `sb`. */
export type InputSeen = {
  source: "tui" | "lock" | "unlock" | "sleep" | "wake" | "afk" | "back" | "auto"
  at: number
  until?: number
}
/** Input is told this often at most: well inside the core's grace for continuous input. */
const INPUT_SEEN_MS = 10_000

/** A finished turn as another transport reports it: the answer text and the card's numbers, either may be absent. */
/** The file side of a channel, for a transport that runs no channel here. */
export type Outlet = Required<
  Pick<Connector, "id" | "file" | "photos" | "document">
> & {
  /** Says one line in the session's topic, without a sound if `silent`; whether it was sent. Never throws. */
  notice(session: string, text: string, silent?: boolean): Promise<boolean>
  /** Says the daily digest where no session is; whether it was sent. Never throws. */
  digest(text: string): Promise<boolean>
  /** As `notice`, with a button that wakes the session. */
  alert(session: string, text: string, silent: boolean): Promise<boolean>
}

/** The open questions of a transport that asks them itself, as the bridge's own store does not hold them. */
export type Questions = {
  /** A form may be asked under several ids; `session` is the one OpenCode holds it in. */
  of(root: string): Array<{ id: string; form: string; session: string }>
  /** One OpenCode no longer holds. */
  closed(root: string, id: string): Promise<void>
  repost(root: string): Promise<Outcome>
}

/** Partial text of a running turn goes to the sink at most this often, per session. */
const PARTIAL_MS = 2000
/** What a partial may hold: one chat message, so nothing is split or made into a file while the reply still grows. */
const PARTIAL_MAX = 3000

/** The schema's bound of `turn.text`, in characters (code points, as the core counts them). */
export const TURN_MAX = 100_000

/** A reply with its tables made readable on a phone, or as it is when that fails or makes it too long to be sent whole. */
const forPhone = (text: string, open = false) => {
  try {
    const t = phoneTables(text, open)
    return t.length > TURN_MAX ? text : t
  } catch (err) {
    log("table_error", { message: (err as Error).message })
    return text
  }
}

const oneMessage = (text: string) => {
  const chars = Array.from(text)
  return chars.length <= PARTIAL_MAX
    ? text
    : chars.slice(0, PARTIAL_MAX).join("") + "\n…"
}

export type TurnReport = {
  session: string
  turn: string
  /** False while the turn still runs; a later report with the same turn replaces the text. */
  final?: boolean
  text?: string
  card?: {
    outcome: "done" | "failed"
    seconds: number
    files?: number
    added?: number
    removed?: number
    /** The end of the reply, only while chat is on. */
    summary?: string
    file_names?: string[]
    commands?: CardCommand[]
  }
}

export type CardCommand = "diff" | "continue" | "qa" | "update" | "stop"

/** What a session's topic shows now: its status card, name and whether it is closed. */
export type StatusReport = {
  state: SessionState
  title: string
  closed?: boolean
  /** How its topic looks, and whether it is a shared one. Never rejects. */
  look?: Promise<Look>
}

export class Bridge {
  private readonly controllers = new Map<string, AbortController>()

  private readonly cfg: Config
  private readonly host: Host
  private readonly channels: Connector[]
  private readonly store: PendingStore
  private readonly router: Router
  private readonly now: () => number
  private readonly tel: Telemetry
  /** The last state shown per top-level session, and when its run started. */
  /** Top-level sessions that may be chatted with from a connector. */
  private readonly chat = new Set<string>()
  /** The project of each headless root that posted to a shared topic: /topics reads their activity. */
  private readonly homed = new Map<string, string>()
  /** When a session last got the "chat is off" hint. */
  private readonly hinted = new Map<string, number>()
  /** The assistant text of the turn in progress, by top-level session. */
  /** The working tree when each running turn began. */
  private readonly digestLog: DigestLog
  private digestTimer: ReturnType<typeof setInterval> | undefined
  private readonly unsent = new Map<string, Unsent>()
  private readonly quiet = { held: 0, digests: 0 }
  private wasAway: boolean | undefined
  /** When each session's last event was read: the progress a stuck turn lacks. */
  private readonly lastActive = new Map<string, number>()
  private stuckCheckedAt = 0
  private wasWhy: string | undefined
  private afkListener: ((mode: "on" | "off", until: number) => void) | undefined
  private tickedAt = 0
  private presenceTimer: ReturnType<typeof setInterval> | undefined
  private topicTimer: ReturnType<typeof setInterval> | undefined
  private readonly subs = new Map<string, Sub>()
  /** Tests shorten these. */
  subDebounceMs = SUB_DEBOUNCE_MS
  subGapMs = SUB_GAP_MS
  private openSessions: (() => Set<string>) | undefined
  private startedAt = 0
  /** Overrides how long a session must be quiet before its topic is closed (else the connector's, else 30 minutes); tests shorten it. */
  topicSettleMs: number | undefined
  /** Shortest time between two edits of a permission digest; tests shorten it. */
  digestGapMs = PERM_DIGEST_GAP_MS
  private reconcileTimer: ReturnType<typeof setInterval> | undefined
  private reconcileChain: Promise<unknown> = Promise.resolve()
  /** When OpenCode last confirmed each pending prompt open. */
  private readonly confirmedOpen = new Map<string, number>()
  private readonly permDigests = new Map<
    string,
    {
      refs: Record<string, string>
      at: number
      timer?: ReturnType<typeof setTimeout>
      busy?: boolean
      again?: boolean
    }
  >()
  private readonly before = new Map<string, Promise<Stats | undefined>>()
  /** The latest turn card of a session on a connector, until its buttons are removed. */
  private readonly cards = new Map<
    string,
    { ch: Connector; ref: string; timer: ReturnType<typeof setTimeout> }
  >()
  private cardTtlMs = CARD_BUTTONS_MS
  private readonly turns = new Map<
    string,
    { msg?: string; parts: Map<number, string> }
  >()
  /** Prompts this bridge sent into a session, so that their inbox events are not taken for typing at the Mac. */
  private readonly sentPrompts = new Map<
    string,
    Array<{ text: string; at: number }>
  >()
  /** Inbox ids already handled, so a repeated event is not posted twice. */
  private readonly seenInbox = new Set<string>()
  /** Where the latest prompt of a session came from. */
  private readonly origins = new Map<string, "mac" | "telegram">()
  /** Sessions whose running turn began with a prompt from a connector. */
  private readonly remote = new Set<string>()
  /** The level a phone answer to a permission needs, once approvals are on. */
  private permissionGate:
    | ((o: {
        action: string | undefined
        decision: "once" | "always" | "reject"
        channel?: Connector
        userId?: string
      }) => Gate)
    | undefined
  /** Where a running turn is shown, and the pending stream update. */
  private readonly feeds = new Map<
    string,
    {
      r?: Routed
      timer?: ReturnType<typeof setTimeout>
      streamed?: boolean
      began?: boolean
    }
  >()
  /** Per session: how prompts are delivered, when it differs from `chat.delivery`. */
  private readonly deliveries = new Map<string, Delivery>()
  /** Messages for a busy session, kept here until it is free or `chat.queueSteerSeconds` pass: by session. */
  private readonly held = new Map<
    string,
    {
      ch: Connector
      at: number
      timer: ReturnType<typeof setTimeout>
      items: Array<{ text: string; files?: InboundFile[] }>
    }
  >()
  private readonly chatListeners: Array<(root: string) => void> = []
  private readonly listeners = new Set<() => void>()
  /** What a chat command chose, until OpenCode's own copy of the session catches up. */
  private readonly chosen = new Map<
    string,
    { model?: string; variant?: string; agent?: string }
  >()
  private readonly commands: Commands
  /** Every client acts on a session through this. */
  readonly actions: Actions
  private watchListener: ((root: string) => void) | undefined
  private waitingSource: ((id: string) => number | undefined) | undefined
  private versionSource: (() => Promise<string>) | undefined
  private night: NightSource | undefined
  private readonly tally = { pushes: 0, answered: 0, finished: 0, failed: 0 }
  private resumeListener: ((root: string, outcome: string) => void) | undefined
  /** The alert for each stuck session: whether it was sent, and whether its button was used. */
  private readonly alerts = new Map<
    string,
    { refs: Record<string, string>; used: boolean; sent: boolean }
  >()
  /** How long a Resume is watched, and how often; tests shorten both. */
  private resumeWatchMs = 30_000
  private resumePollMs = 500
  private readonly watchers = new Set<AbortController>()
  private stuckSource:
    | (() => Array<{ id: string; label: string; pending: number }>)
    | undefined
  private stuckUnknown: () => boolean = () => false
  /** What each connector was last told of a session, to show a change of watch state. */
  private readonly lastStates = new Map<string, SessionState>()
  /** When each session this process created was created, and which of them failed at once. */
  private readonly createdAt = new Map<string, number>()
  private readonly unstarted = new Set<string>()
  private readonly states = new Map<
    string,
    { state: SessionState["state"]; at: number; started?: number }
  >()

  constructor(
    cfg: Config,
    host: Host,
    channels: Connector[],
    store: PendingStore,
    router: Router,
    now: () => number = Date.now,
    tel: Telemetry = noTelemetry(),
    digest: DigestLog = new DigestLog(),
    unsaid: UnsaidStore = new UnsaidStore(),
  ) {
    this.unsaid = unsaid
    this.digestLog = digest
    this.tel = tel
    this.cfg = cfg
    this.host = host
    this.channels = channels
    this.store = store
    this.router = router
    this.now = now
    store.onChange = () => this.notify()
    store.scrubbed = cfg.scrub !== undefined
    const prompt = host.prompt
    const synthetic = host.synthetic
    const sent = (sessionID: string, text: string) => {
      const list = (this.sentPrompts.get(sessionID) ?? []).filter(
        (s) => now() - s.at < SENT_TTL_MS,
      )
      this.sentPrompts.set(sessionID, [...list, { text, at: now() }])
    }
    this.actions = new Actions({
      cfg,
      host: {
        ...host,
        prompt: (sessionID, text, delivery, files) => {
          sent(sessionID, text)
          return prompt.call(host, sessionID, text, delivery, files)
        },
        ...(synthetic
          ? {
              synthetic: (sessionID: string, text: string, resume: boolean) => {
                sent(sessionID, text)
                return synthetic.call(host, sessionID, text, resume)
              },
            }
          : {}),
      },
      now,
      denial: (facts) => this.denial(facts),
      chatOn: (root) => this.chat.has(root),
      created: (root) => void this.createdAt.set(root, this.now()),
      setChat: (root, on) => this.setChat(root, on),
      setWatch: async (root, mode, channel) => {
        this.setWatch(root, mode, channel)
        return { ok: true, text: "watch: " + mode }
      },
      resume: (root) => this.resume(root),
      answer: (id, a) => this.answerFromClient(id, a),
      permissions: () => this.permissionChoices().length > 0,
      permission: (id, decision) =>
        this.answerPermissionFromClient(id, decision),
    })
    this.commands = new Commands({
      cfg,
      host,
      actions: this.actions,
      tel: this.tel,
      now,
      chatEnabled: (root) => this.chat.has(root),
      denied: (facts) => this.denied(facts),
      setChat: (root, on) => this.setChat(root, on),
      startChat: (root, ch) => this.startChat(root, ch),
      show: (root, working) =>
        this.onState(root, working ? "working" : undefined),
      sessions: () => this.activeSessions(),
      afk: () => this.afkStatus(),
      autoAll: () => this.setAllWatch("auto"),
      interrupt: (root) => this.interruptTurn(root, "chat"),
      tidy: (o) => this.tidyTopics({ ...o, source: "chat" }),
      setAfk: (mode, span) => this.setAfkFromChat(mode, span),
      chosenCount: () => this.router.chosen().length,
      version: async () => (await this.versionSource?.()) ?? "Version: unknown",
      trace: (n) => traces.format(n),
      digest: () => this.digestNow(),
      stuck: () => this.stuckSource?.() ?? [],
      stuckUnknown: () => this.stuckUnknown(),
      resume: (root) => this.resume(root),
      night: () => this.night?.status() ?? "Overnight: not planned",
      endNight: async () =>
        (await this.night?.end("chat"))
          ? yes("The overnight plan is ended: nothing acts automatically now.")
          : no("There is no overnight plan running."),
      remote: (root) => void this.remote.add(root),
      listed: () =>
        (this.buttons.commands ?? [])
          .filter((id) => !NAMES.has(id))
          .map((id) => this.buttons.actions.get(id)!),
      press: (...a) => this.button(...a),
      repost: (root) => this.repostQuestion(root),
      open: async (root) => {
        if (this.questions) return (await this.asking(root)) > 0
        await this.reconcile(root, 0)
        return this.openPromptList(root).some((p) => p.kind === "question")
      },
    })
  }

  /** Mirrored sessions the plugin knows of: chat-enabled, or routed and seen working. */
  private async sessionCounts(): Promise<{
    running: number
    waiting: number
  }> {
    const waiting = new Set(
      this.store
        .list()
        .filter((p) => p.state === "pending")
        .map((p) => p.rootSessionID),
    )
    const sessions = await this.activeSessions()
    return {
      running: sessions.filter((s) => this.host.busy(s.id)).length,
      waiting: waiting.size,
    }
  }

  private async activeSessions(): Promise<
    Array<{ id: string; label: string }>
  > {
    const ids = new Set([
      ...this.chat,
      ...[...this.states.keys()].filter((id) => this.router.mode(id) === "on"),
    ])
    const out: Array<{ id: string; label: string }> = []
    for (const id of ids) {
      const s = await this.host.session(id)
      if (!s) continue
      const where = s.directory ? basename(s.directory) : "opencode"
      const title = this.cfg.redact.mode === "title" ? undefined : s.title
      out.push({
        id,
        label: truncate(
          redact(
            [where, title ?? s.agent].filter(Boolean).join(" · "),
            this.cfg.redact,
          ),
          80,
        ),
      })
    }
    return out
  }

  /** A session started from a chat: mirrored to that channel, with chat on. */
  private startChat(root: string, ch: Connector) {
    // under `sb` the chat's channel is the core's, so there is none to select
    if (ch !== this.sbChannel) this.router.set(root, undefined, ch.id)
    this.chat.add(root)
    this.changed(root)
  }

  /** Every connector, enabled or not. */
  connectors(): readonly Connector[] {
    return this.channels
  }

  /** Starts the reply subscription of every enabled channel; returns at once. */
  /** Sessions with messages they are not working on, for `/resume`, and whether some may be missing. */
  onStuck(
    fn: () => Array<{ id: string; label: string; pending: number }>,
    unknown: () => boolean = () => false,
  ): void {
    this.stuckSource = fn
    this.stuckUnknown = unknown
  }

  /** What the bridge has done so far, to tell what happened while the operator was away. */
  counts(): {
    pushes: number
    answered: number
    finished: number
    failed: number
  } {
    return { ...this.tally }
  }

  /** Hands the bridge the overnight plan: it quiets pushes and adds the night to the digest. */
  setNight(src: NightSource): void {
    this.night = src
  }

  /** Told how each resume ended (working, drained or no_effect). */
  onResume(fn: (root: string, outcome: string) => void): void {
    this.resumeListener = fn
  }

  private nightActive(): boolean {
    return (this.night?.until() ?? 0) > this.now()
  }

  /** One message in the session's topic about the night: silent unless loud. */
  async nightNote(
    root: string,
    kind: string,
    text: string,
    loud: boolean,
  ): Promise<void> {
    if (!(await this.sessionNotice(root, text, { silent: !loud }))) return
    log("overnight_note", { session: root, kind, loud })
  }

  /** Sends the night report as a digest once a plan has ended. */
  async nightDigest(): Promise<void> {
    if (!this.night?.pending()) return
    const text = this.digestNote(this.digestBody() || "Nothing to report.")
    this.digestLog.append({ k: "digest", at: this.now() })
    await this.dispatch(
      "notice",
      this.active().filter((c) => c.capabilities.inboundPrompt),
      () => ({ title: "Digest", message: text, tags: ["calendar"] }),
      {},
    )
  }

  /** How many messages wait on a session, to tell a resume that took them from one that did nothing. */
  onWaiting(fn: (id: string) => number | undefined): void {
    this.waitingSource = fn
  }

  /**
   * How many questions and permission requests are open, as OpenCode confirmed it within the last two
   * checks (or as just asked), and how many it could not confirm. A host that cannot be asked
   * confirms nothing, so everything pending counts as open.
   */
  drain(): { questions: number; permissions: number; unverified: number } {
    const pending = this.store.list().filter((p) => p.state === "pending")
    const now = this.now()
    const sure = (p: Pending) =>
      !this.host.requestState ||
      now - p.askedAt < RECONCILE_GRACE_MS ||
      now - (this.confirmedOpen.get(p.id) ?? -Infinity) <= 2 * RECONCILE_MS
    const open = pending.filter(sure)
    return {
      questions: open.filter((p) => p.kind === "question").length,
      permissions: open.filter((p) => p.kind === "permission").length,
      unverified: pending.length - open.length,
    }
  }

  /** The sessions some TUI shows right now. */
  onOpenSessions(fn: () => Set<string>): void {
    this.openSessions = fn
  }

  /** What `/version` answers in a chat. */
  onVersion(fn: () => Promise<string>): void {
    this.versionSource = fn
  }

  /** What `/afk status` answers in a chat: the state and why. */
  afkStatus(): string {
    return [
      `Routing: ${this.router.why()}`,
      this.night?.status() ?? "Overnight: not planned",
      "/afk [2h] makes you count as away, /back [2h] as here; both end by themselves.",
    ].join("\n")
  }

  /** Called after `/afk` or `/back` in a chat, to keep the mode across restarts. */
  onAfk(fn: (mode: "on" | "off", until: number) => void): void {
    this.afkListener = fn
  }

  /** `/afk` (away) or `/back` (here) from a chat, for `span` (8h, 90m) or the default time-box. */
  setAfkFromChat(mode: "on" | "off", span?: string): Outcome {
    const ms = span ? parseDuration(span) : this.router.overrideMs()
    if (!ms) return no("A time like 2h or 90m, or nothing for the default.")
    const until = this.now() + ms
    this.router.setAfk(mode, until)
    this.afkListener?.(mode, until)
    this.afkSaid(mode, until)
    this.notify()
    void this.presenceTick()
    return yes(`Routing: ${this.router.why()}`)
  }

  /** Gives the channels the list they show after "/". */
  private offerCommands(): void {
    const list = buildMenu(
      {
        undo: this.host.undo !== undefined,
        resume: this.host.resume !== undefined,
        digest: this.cfg.digest !== undefined,
        night: true,
        station: this.channels.some((ch) => ch.hasStation),
      },
      this.buttons.commands,
      (id) => this.buttons.actions.get(id)?.label,
    )
    for (const ch of this.channels) ch.menu?.(list)
  }

  start(): void {
    const app = this.cfg.miniApp
    if (app?.url)
      for (const ch of this.channels)
        ch.launch?.({ url: app.url, link: app.link })
    this.offerCommands()
    for (const ch of this.channels)
      ch.sessionCounts?.(() => this.sessionCounts())
    for (const ch of this.channels) ch.silence?.(() => this.quietNow())
    for (const ch of this.channels) ch.mute?.(() => !this.router.away())
    for (const ch of this.channels) ch.home?.((id) => this.homeOf(id))
    void this.sweepTopics()
    this.startedAt = this.now()
    if (!this.topicTimer) {
      this.topicTimer = setInterval(() => {
        void this.topicTick()
        this.subTick()
      }, TOPIC_TICK_MS)
      this.topicTimer.unref?.()
    }
    this.wasAway = this.router.away()
    this.wasWhy = this.router.state().reason
    this.tickedAt = this.now()
    if (!this.presenceTimer) {
      this.presenceTimer = setInterval(
        () => void this.presenceTick(),
        PRESENCE_TICK_MS,
      )
      this.presenceTimer.unref?.()
    }
    if (this.cfg.digest && !this.digestTimer) {
      this.digestTimer = setInterval(
        () => void this.digestTick(),
        DIGEST_TICK_MS,
      )
      this.digestTimer.unref?.()
    }
    for (const ch of this.channels) if (ch.enabled) this.run(ch)
    if (this.host.requestState && !this.reconcileTimer) {
      this.reconcileTimer = setInterval(
        () => void this.reconcile(),
        RECONCILE_MS,
      )
      this.reconcileTimer.unref?.()
      void this.reconcile()
    }
  }

  private run(ch: Connector): void {
    if (this.controllers.has(ch.id)) return
    const open = this.store.list().filter((p) => p.state === "pending")
    const ac = new AbortController()
    this.controllers.set(ch.id, ac)
    ch.start(
      (m) => this.onInbound(ch, m),
      ac.signal,
      open.length ? Math.min(...open.map((p) => p.askedAt)) : undefined,
    )
  }

  /** Turns a channel on or off now. False when there is no such channel. */
  setEnabled(id: string, on: boolean): boolean {
    const ch = this.channels.find((c) => c.id === id)
    if (!ch) return false
    ch.enabled = on
    if (on) this.run(ch)
    else {
      this.controllers.get(id)?.abort()
      this.controllers.delete(id)
    }
    return true
  }

  status(): BridgeStatus {
    return {
      channels: this.channels.map((c) => ({
        id: c.id,
        enabled: c.enabled,
        ...c.status(),
      })),
      quiet: { ...this.quiet },
      pending: this.store.list().filter((p) => p.state === "pending").length,
      waiting: this.waitingLines(),
    }
  }

  private waitingLines(): string[] {
    const roots = new Set(
      this.store
        .list()
        .filter((p) => p.kind === "permission" && p.state === "pending")
        .map((p) => p.rootSessionID),
    )
    return [...roots].map((root) => {
      const w = this.waitingPermissions(root)
      const name = this.lastStates.get(root)?.name ?? root
      return `${name}: ${w.length} permission${w.length === 1 ? "" : "s"} waiting (${breakdown(w)})`
    })
  }

  /** A notice to every enabled channel; which of them took it. */
  async test(): Promise<Array<{ id: string; ok: boolean }>> {
    const text = "Test push: this channel works."
    const f = this.fmt("notice", { text })
    const to = this.active()
    const { ok } = await this.dispatch(
      "notice",
      to,
      (ch) => ({
        ...f,
        explicit: true,
        ...this.card(ch, "notice", undefined, () => ({ kind: "notice", text })),
      }),
      {},
    )
    return to.map((c) => ({ id: c.id, ok: ok[c.id] === true }))
  }

  /** Starts pairing a connector; the span lasts until it is paired or the code expires. */
  async pair(c: Connector): Promise<Pairing | undefined> {
    if (!c.capabilities.pairing || !c.pair) return undefined
    const span = this.tel.begin("oob.pair", {
      attrs: { "connector.type": c.type },
    })
    try {
      const p = await c.pair()
      void p.done.then((ok) => span.end({ ok }, ok ? undefined : "expired"))
      return p
    } catch (err) {
      span.end({ ok: false }, (err as Error).name)
      log("pair_error", { channel: c.id, message: (err as Error).message })
      return undefined
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    clearInterval(this.presenceTimer)
    this.presenceTimer = undefined
    clearInterval(this.topicTimer)
    this.topicTimer = undefined
    for (const s of this.subs.values()) clearTimeout(s.timer)
    this.subs.clear()
    clearInterval(this.reconcileTimer)
    this.reconcileTimer = undefined
    for (const ac of this.controllers.values()) ac.abort()
    this.controllers.clear()
    // What waits here is handed to the session's own queue, never dropped.
    await Promise.allSettled(
      [...this.held.keys()].map((root) => this.release(root, "free")),
    )
    for (const f of this.feeds.values()) clearTimeout(f.timer)
    this.feeds.clear()
    for (const d of this.permDigests.values()) clearTimeout(d.timer)
    this.permDigests.clear()
    for (const c of this.cards.values()) clearTimeout(c.timer)
    this.cards.clear()
    for (const ac of this.watchers) ac.abort()
    this.watchers.clear()
    clearInterval(this.digestTimer)
    this.digestTimer = undefined
    await this.store.flush()
    await this.digestLog.flush()
    if (this.saying)
      await withTimeout(this.saying, SAY_STOP_MS, "notice").catch(() => {})
    await this.unsaid.close()
  }

  async onEvent(e: BridgeEvent): Promise<void> {
    try {
      switch (e.type) {
        case "form.created":
          return await this.onForm(e.data.form)
        case "form.replied":
        case "form.cancelled":
          return await this.closed(
            e.data.id,
            e.type === "form.replied" ? "Answered in the TUI" : "Cancelled",
            e.type === "form.replied"
              ? Object.values(e.data.answer ?? {})
                  .flat()
                  .join(" | ")
              : undefined,
          )
        case "permission.asked":
          return await this.onPermission(e.data)
        case "permission.replied":
          return await this.closed(
            e.data.requestID,
            "Answered in the TUI",
            e.data.reply && PERMISSION_LABEL[e.data.reply],
          )
        case "session.inbox.enqueued":
          // a synthetic message is the host's or a plugin's own note, unless it names who sent it
          if (
            e.data.item?.type === "user" ||
            (e.data.item?.type === "synthetic" &&
              claimOf(e.data.item.payload?.metadata))
          )
            return await this.onUserPrompt(e.data)
          return
        case "session.execution.started":
          this.sub(e.data.sessionID, { status: "running" })
          this.turns.delete(e.data.sessionID)
          this.watchTurn(e.data.sessionID)
          return await this.onState(e.data.sessionID, "working")
        case "session.execution.interrupted":
          this.sub(e.data.sessionID, { status: "idle" })
          void this.release(e.data.sessionID, "free")
          this.live.delete(e.data.sessionID)
          await this.endTurn(e.data.sessionID)
          await this.onState(e.data.sessionID, "idle")
          return void this.closeIdle(e.data.sessionID, "ended")
        case "session.text.delta":
          return await this.onText(e.data, e.data.delta)
        case "session.text.ended":
          if (e.data.text?.trim())
            this.sub(e.data.sessionID, { last: lastLine(e.data.text) })
          return await this.onText(e.data, undefined, e.data.text)
        case "session.execution.succeeded":
        case "session.execution.failed":
          this.sub(e.data.sessionID, {
            status: e.type === "session.execution.failed" ? "error" : "done",
          })
          void this.release(e.data.sessionID, "free")
          await this.onFinished(
            e.data.sessionID,
            e.type === "session.execution.failed",
          )
          return void this.closeIdle(e.data.sessionID, "ended")
        case "session.renamed":
          return await this.onState(e.data.sessionID, undefined, {
            title: e.data.title,
          })
        case "session.model.selected":
          return await this.onState(e.data.sessionID, undefined, {
            model: e.data.model.id,
            variant: e.data.model.variant ?? "",
          })
        case "session.agent.selected":
          return await this.onState(e.data.sessionID, undefined, {
            agent: e.data.agent,
          })
      }
    } catch (err) {
      log("event_error", { type: e.type, message: (err as Error).message })
    }
  }

  private active(): Connector[] {
    return this.channels.filter((c) => c.enabled)
  }

  /** A channel never throws by contract; a bug in one must not stop the others. */
  private async safely<T>(
    ch: { id: string },
    fn: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await fn()
    } catch (err) {
      log("channel_error", { channel: ch.id, message: (err as Error).message })
      return undefined
    }
  }

  /** An event of the session or of one of its subagents was read: the turn is making progress. */
  activity(root: string): void {
    this.lastActive.set(root, this.now())
  }

  /** The session is working and has had no event for `chat.stuckMinutes`; the times are rounded down to 5 minutes. */
  private stuckOf(root: string): SessionState["stuck"] {
    const limit = this.cfg.chat.stuckMinutes * 60_000
    const st = this.states.get(root)
    if (!limit || st?.state !== "working") return undefined
    const now = this.now()
    const quiet = now - Math.max(this.lastActive.get(root) ?? 0, st.at)
    if (quiet < limit) return undefined
    const down = (ms: number) => Math.floor(ms / STUCK_STEP_MS) * STUCK_STEP_MS
    return {
      busyMs: down(now - (st.started ?? st.at)),
      quietMs: down(quiet),
    }
  }

  /** Redraws the card of a session whose stuck flag appeared, went, or changed its minutes. */
  private async stuckTick(): Promise<void> {
    for (const [root, last] of this.lastStates) {
      const now = this.stuckOf(root)
      if (JSON.stringify(now) !== JSON.stringify(last.stuck))
        await this.retrack(root)
    }
  }

  private holdUnsent(
    root: string,
    name: string,
    kind: UnsentKind,
    ask?: {
      requestID: string
      sessionID: string
      replay?: () => Promise<void>
    },
  ): void {
    const u = this.unsent.get(root) ?? {
      name,
      finished: 0,
      failed: 0,
      asks: new Map(),
    }
    u.name = name
    if (kind === "finished" || kind === "failed") u[kind]++
    else if (ask)
      u.asks.set(ask.requestID, {
        kind,
        sessionID: ask.sessionID,
        replay: ask.replay,
      })
    this.unsent.delete(root)
    this.unsent.set(root, u)
    for (const old of this.unsent.keys()) {
      if (this.unsent.size <= MAX_UNSENT) break
      this.unsent.delete(old)
    }
    this.quiet.held++
  }

  /** Edge work when the person goes away (one digest) or comes back (drop what is queued). */
  async presenceTick(): Promise<void> {
    const now = this.now()
    // A gap far longer than the tick means the machine slept.
    if (this.tickedAt && now - this.tickedAt > SLEEP_GAP_MS) {
      this.router.slept(this.tickedAt)
      if (this.inputSink && this.cfg.away.sleep) {
        this.toldSleep = true
        this.inputSink({ source: "sleep", at: now })
      }
    }
    this.tellInput()
    this.tickedAt = now
    if (now - this.stuckCheckedAt >= STUCK_CHECK_MS) {
      this.stuckCheckedAt = now
      await this.stuckTick()
    }
    const st = this.router.state()
    const changed = st.away !== this.wasAway || st.reason !== this.wasWhy
    if (!changed) {
      if (now >= this.sayAgainAt) await this.sayKept()
      return
    }
    const was = this.wasAway
    this.wasAway = st.away
    this.wasWhy = st.reason
    log("presence_change", {
      away: st.away,
      reason: st.reason,
      source: st.source,
      ago_s: st.at === undefined ? undefined : Math.round((now - st.at) / 1000),
      why: this.router.why(),
    })
    if (!st.away) {
      for (const ch of this.channels) ch.hush?.()
      return
    }
    // One line says why routing is on; never sent while present.
    await this.stateLine()
    if (was !== true) await this.awayDigest()
  }

  private async stateLine(): Promise<void> {
    await this.notice(`📡 Routing on · ${this.router.why()}`)
    await this.sayKept()
  }

  /** What the buttons of the cards are and do now. */
  private buttons: Buttons = DEFAULTS

  /** Applies button settings; the cards of sessions with chat on are drawn again when they change. */
  setButtons(b: Buttons): void {
    this.buttons = b
    for (const ch of this.channels) ch.setButtons?.(b)
    this.offerCommands()
    for (const root of this.chat) void this.retrack(root)
  }

  /** The lines the pinned card shows. */
  cardFields(): readonly Field[] {
    return this.buttons.fields
  }

  /** What is to be said and no channel took yet. */
  private readonly unsaid: UnsaidStore
  private saying: Promise<void> | undefined
  private sayAgainAt = 0
  private stopping = false

  /** A line about the bridge itself, in General or the private chat; kept until the person is away and a channel took it. */
  async say(text: string): Promise<void> {
    if (!this.channels.some((c) => c.capabilities.inboundPrompt)) return
    this.unsaid.add(text)
    await this.sayKept()
  }

  /** One run at a time, so no line goes out twice; what is said meanwhile goes with it. */
  private sayKept(): Promise<void> {
    return (this.saying ??= this.sayAll().finally(() => {
      this.saying = undefined
    }))
  }

  /** Oldest first, up to the first that no channel takes. */
  private async sayAll(): Promise<void> {
    try {
      for (;;) {
        const [text] = this.unsaid.list()
        if (text === undefined || this.stopping || !this.router.away()) return
        if (!(await this.notice(text))) break
        this.unsaid.delete(text)
      }
    } catch (err) {
      log("notice_error", { message: (err as Error).message })
    }
    this.sayAgainAt = this.now() + SAY_AGAIN_MS
  }

  /** False when no channel took it. */
  private async notice(text: string): Promise<boolean> {
    const f = this.fmt("notice", { text })
    const { ok } = await this.dispatch(
      "notice",
      this.active().filter((c) => c.capabilities.inboundPrompt),
      (ch) => ({
        ...f,
        ...this.card(ch, "notice", undefined, () => ({ kind: "notice", text })),
      }),
      {},
    )
    return Object.values(ok).some(Boolean)
  }

  /** What was held while present, one message per topic (one in all for channels without topics). */
  private async awayDigest(): Promise<void> {
    const held = [...this.unsent]
    this.unsent.clear()
    for (const [, u] of held) await this.replayHeld(u)
    const noTopics = new Map<string, Connector>()
    const lines: string[] = []
    for (const [root, u] of held) {
      const open = await this.stillOpen(u)
      const waiting = [
        open.question &&
          `❓ ${open.question} question${open.question === 1 ? "" : "s"} waiting`,
        open.permission &&
          `🔐 ${open.permission} approval${open.permission === 1 ? "" : "s"} waiting`,
      ].filter(Boolean)
      const ended = [
        u.finished && `✅ ${u.finished} finished`,
        u.failed && `❌ ${u.failed} failed`,
      ].filter(Boolean)
      if (ended.length + waiting.length === 0) continue
      const all = await this.routed(root)
      // what a session asks goes out though `chat.deny` holds back the rest
      const r =
        all ??
        (waiting.length > 0
          ? await this.routed(root, undefined, true)
          : undefined)
      if (!r) continue
      const text = (all ? [...ended, ...waiting] : waiting).join(" · ")
      const note = "While you were at the Mac: " + text
      const f = this.fmt("notice", { text: note })
      const threaded = r.to.filter((c) => c.capabilities.threads)
      for (const c of r.to) if (!c.capabilities.threads) noTopics.set(c.id, c)
      lines.push(`${u.name}: ${text}`)
      await this.dispatch(
        "notice",
        threaded,
        (ch) => ({
          ...f,
          ...this.shape(ch, r.session),
          ...this.card(ch, "notice", r.facts, () => ({
            kind: "notice",
            text: note,
          })),
        }),
        { root },
      )
      if (threaded.length > 0) this.quiet.digests++
    }
    if (noTopics.size === 0 || lines.length === 0) return
    const text = "While you were at the Mac:\n" + lines.join("\n")
    const f = this.fmt("notice", { text })
    await this.dispatch(
      "notice",
      [...noTopics.values()],
      (ch) => ({
        ...f,
        ...this.card(ch, "notice", undefined, () => ({ kind: "notice", text })),
      }),
      {},
    )
    this.quiet.digests++
  }

  /**
   * Sends the questions and permissions held while the person counted as here, now that they are away:
   * the ones OpenCode still lists as open and that nothing has been sent for. What is sent leaves the digest.
   */
  private async replayHeld(u: Unsent): Promise<void> {
    const listed = new Map<string, Set<string> | undefined>()
    for (const [requestID, a] of u.asks) {
      if (!a.replay || this.store.byRequest(requestID)) continue
      const k = `${a.kind}\0${a.sessionID}`
      if (!listed.has(k))
        listed.set(
          k,
          await this.host
            .openRequests?.(a.kind, a.sessionID)
            .catch(() => undefined),
        )
      const ids = listed.get(k)
      if (ids && !ids.has(requestID)) continue
      u.asks.delete(requestID)
      try {
        await a.replay()
      } catch (err) {
        log("held_replay_error", {
          kind: a.kind,
          message: (err as Error).message,
        })
      }
    }
  }

  /** The questions and approvals held for a session that OpenCode still lists as open. */
  private async stillOpen(u: Unsent) {
    const out = { question: 0, permission: 0 }
    const listed = new Map<string, Set<string> | undefined>()
    for (const [requestID, a] of u.asks) {
      const k = `${a.kind}\0${a.sessionID}`
      if (!listed.has(k))
        listed.set(
          k,
          await this.host
            .openRequests?.(a.kind, a.sessionID)
            .catch(() => undefined),
        )
      const ids = listed.get(k)
      if (ids && !ids.has(requestID)) continue
      out[a.kind]++
    }
    return out
  }

  /** Root facts when the session routes, else undefined. */
  private async routed(
    sessionID: string,
    held?: {
      kind: UnsentKind
      requestID?: string
      replay?: () => Promise<void>
    },
    asked = held?.requestID !== undefined,
  ) {
    const rootID = this.host.root(sessionID)
    const [root, asking] = await Promise.all([
      this.host.session(rootID),
      rootID === sessionID ? undefined : this.host.session(sessionID),
    ])
    const facts = {
      id: rootID,
      agent: root?.agent,
      directory: root?.directory,
      // what a session asks goes out as before, denied or not
      chat: this.chat.has(rootID) && (asked || !this.withheld(root)),
    }
    const decision = await this.router.decide(facts)
    const to = decision.routes ? this.targets(rootID) : []
    this.tel
      .begin("oob.route", {
        session: rootID,
        attrs: {
          mode: decision.mode,
          reason: decision.reason,
          routes: decision.routes,
          channel: this.router.channel(rootID) ?? this.cfg.defaultChannel,
          targets: to.length,
        },
      })
      .end()
    const project = root?.directory ? basename(root.directory) : "opencode"
    // Under `sb` the core decides away: what a session asks is kept for the app even while the operator is here,
    // and a failure is told to the core.
    const kept =
      this.cfg.transport === "sb" &&
      (held?.requestID !== undefined || held?.kind === "failed") &&
      decision.reason === "present" &&
      !(await this.router.excluded(facts))
    if (!decision.routes && !kept) {
      if (held && decision.reason === "present")
        this.holdUnsent(
          rootID,
          this.cfg.redact.mode === "title"
            ? project
            : `${project} · ${redact(root?.title ?? rootID, this.cfg.redact)}`,
          held.kind,
          held.requestID === undefined
            ? undefined
            : { requestID: held.requestID, sessionID, replay: held.replay },
        )
      return undefined
    }
    const who = asking ?? root
    const vars: Vars = {
      project,
      agent: who?.agent ?? "agent",
      subagent: rootID === sessionID ? "" : (who?.agent ?? "agent"),
      session: redact(root?.title ?? rootID, this.cfg.redact),
      sessionID: rootID,
      directory: root?.directory ?? "",
    }
    const session = {
      id: rootID,
      project,
      agent: root?.agent,
      name:
        this.cfg.redact.mode === "title"
          ? project
          : `${project} · ${vars.session}`,
    }
    const title =
      this.cfg.redact.mode === "title"
        ? undefined
        : redact(root?.title ?? "", this.cfg.redact)
    return { rootID, root, facts, vars, session, to, project, title, kept }
  }

  /**
   * Where a headless session posts instead of a topic of its own: a top-level
   * session no TUI has viewed and that has no chat. Nothing for any other.
   */
  private async homeOf(sessionID: string): Promise<Home | undefined> {
    const rootID = this.host.root(sessionID)
    if (this.chat.has(rootID)) return undefined
    const root = await this.host.session(rootID)
    if (!root || root.parentID || root.viewed !== false) return undefined
    const project = root.directory ? await repoName(root.directory) : "opencode"
    const title =
      this.cfg.redact.mode === "title"
        ? ""
        : redact(root.title ?? "", this.cfg.redact)
    this.homed.set(rootID, project)
    return {
      key: project,
      name: `${project} · agents`,
      tag: title || rootID.slice(-6),
    }
  }

  /** Whether a session is headless and idle: no parent, never viewed, no chat, not working, nothing waiting on it. */
  private async idleHeadless(root: string): Promise<boolean> {
    if (this.chat.has(root)) return false
    if (
      this.store
        .list()
        .some((p) => p.state === "pending" && p.rootSessionID === root)
    )
      return false
    const info = await this.host.session(root)
    if (!info || info.parentID || info.viewed !== false) return false
    return !this.host.busy(root)
  }

  /** Closes the topic of a headless session that is idle, on every channel that keeps one. Never throws. */
  private async closeIdle(id: string, why: "start" | "ended"): Promise<void> {
    try {
      const root = this.host.root(id)
      if (root !== id && why === "start") return
      const last = this.lastStates.get(root)
      if (
        !(this.statusSink && last) &&
        !this.active().some((c) => c.closeTopic)
      )
        return
      if (!(await this.idleHeadless(root))) return
      if (last) this.reportStatus(last, true)
      for (const c of this.active())
        await this.safely(c, async () => c.closeTopic?.(root, why))
    } catch (err) {
      log("topic_close_error", {
        session: id,
        message: filterSecrets((err as Error).message),
      })
    }
  }

  /** Records what happened to a subagent for its card. Never throws; a root session has no card. */
  private sub(id: string, c: { status?: SubStatus; last?: string }): void {
    this.subTouch(id, c).catch((err) =>
      log("subcard_error", {
        session: id,
        message: filterSecrets((err as Error).message),
      }),
    )
  }

  private async subTouch(
    id: string,
    c: { status?: SubStatus; last?: string },
  ): Promise<Sub | undefined> {
    if (!this.cfg.cards.enabled) return undefined
    const root = this.host.root(id)
    if (root === id) return undefined
    let sub = this.subs.get(id)
    if (!sub) {
      const info = await this.host.session(id)
      if (!info?.parentID) return undefined
      let depth = 1
      for (
        let up: string | undefined = info.parentID;
        up && up !== root && depth < 8;
        depth++
      )
        up = (await this.host.session(up))?.parentID
      sub = this.subs.get(id) ?? {
        root,
        depth,
        agent: info.agent ?? "agent",
        desc: redact(subDescription(info.title), this.cfg.redact),
        status: "running",
        startedAt: this.now(),
        refs: {},
        shown: {},
        lost: new Set(),
        editedAt: 0,
        tried: 0,
        waiting: false,
        minute: 0,
      }
      this.subs.set(id, sub)
    }
    if (c.status) {
      if (isFinal(c.status)) {
        if (!isFinal(sub.status)) sub.endedAt = this.now()
      } else {
        if (isFinal(sub.status)) sub.startedAt = this.now()
        sub.endedAt = undefined
      }
      sub.status = c.status
    }
    if (c.last) sub.last = redact(c.last, this.cfg.redact)
    this.subSchedule(id, sub)
    return sub
  }

  /** One edit per card at a time: after the debounce, and not sooner than the gap since the last edit. */
  private subSchedule(id: string, sub: Sub): void {
    if (sub.timer) return
    const made = Object.keys(sub.refs).length > 0
    const wait = made
      ? Math.max(this.subDebounceMs, sub.editedAt + this.subGapMs - this.now())
      : Math.max(0, sub.tried + SUB_RETRY_MS - this.now())
    sub.timer = setTimeout(() => {
      sub.timer = undefined
      void this.subFlush(id, sub)
    }, wait)
    sub.timer.unref?.()
  }

  private subStatus(id: string, sub: Sub): SubStatus {
    return this.store
      .list()
      .some((p) => p.state === "pending" && p.sessionID === id)
      ? "waiting"
      : sub.status
  }

  /** Posts the card, or edits it to what it should show now. Flushes of one card run one after the other. */
  private subFlush(id: string, sub: Sub): Promise<void> {
    const run = async () => {
      try {
        // An edit never comes sooner than the gap after the last one, whatever queued it.
        if (
          Object.keys(sub.refs).length > 0 &&
          this.now() < sub.editedAt + this.subGapMs
        )
          return this.subSchedule(id, sub)
        const r = await this.routed(id)
        if (!r || this.barred(r)) return
        const status = this.subStatus(id, sub)
        const ms =
          (isFinal(status) ? (sub.endedAt ?? this.now()) : this.now()) -
          sub.startedAt
        const view = renderSub({
          agent: sub.agent,
          desc: sub.desc,
          depth: sub.depth,
          status,
          ms,
          last: sub.last,
        })
        const text = `${view.title}\n${view.message}`
        for (const ch of r.to) {
          const cap = ch.capabilities
          if (!cap.threads || !cap.edit || !ch.update) continue
          if (sub.lost.has(ch.id) || sub.shown[ch.id] === text) continue
          const push = {
            title: view.title,
            message: view.message,
            session: r.session,
            silent: true,
            own: true,
          }
          const ref = sub.refs[ch.id]
          if (ref === undefined) {
            const sent = await this.safely(ch, async () => ch.send(push))
            if (sent === undefined) {
              sub.tried = this.now()
              continue
            }
            sub.refs[ch.id] = sent
            this.tally.pushes++
          } else if (
            !(await this.safely(ch, async () => ch.update!(ref, push)))
          ) {
            log("subcard_edit_failed", { channel: ch.id, session: id })
            sub.lost.add(ch.id)
            continue
          }
          sub.shown[ch.id] = text
          sub.editedAt = this.now()
        }
        sub.waiting = status === "waiting"
        sub.minute = Math.floor(ms / 60_000)
      } catch (err) {
        log("subcard_error", {
          session: id,
          message: filterSecrets((err as Error).message),
        })
      }
    }
    sub.job = (sub.job ?? Promise.resolve()).then(run)
    return sub.job
  }

  /** The messages of the subagent's card, made now if it has none, so a prompt has something to reply to. */
  private async subCard(id: string): Promise<Record<string, string>> {
    try {
      const sub = await this.subTouch(id, {})
      if (!sub) return {}
      if (Object.keys(sub.refs).length === 0) await this.subFlush(id, sub)
      return sub.refs
    } catch {
      return {}
    }
  }

  /** A prompt was put or changed: cards whose waiting state changed are refreshed. */
  private subsDirty(): void {
    for (const [id, sub] of this.subs)
      if (
        Object.keys(sub.refs).length > 0 &&
        (this.subStatus(id, sub) === "waiting") !== sub.waiting
      )
        this.subSchedule(id, sub)
  }

  /** Once per topic tick: running cards whose whole minutes changed are refreshed; old finished ones are forgotten. */
  private subTick(): void {
    for (const [id, sub] of this.subs) {
      if (isFinal(sub.status)) {
        if (this.now() - (sub.endedAt ?? this.now()) > SUB_KEEP_MS) {
          clearTimeout(sub.timer)
          this.subs.delete(id)
        }
        continue
      }
      if (
        Object.keys(sub.refs).length > 0 &&
        Math.floor((this.now() - sub.startedAt) / 60_000) !== sub.minute
      )
        this.subSchedule(id, sub)
    }
  }

  /**
   * Closes the topic of every session that is not open in a TUI, not working, has no chat and nothing
   * waiting, and has been quiet for the settle time. Never throws; reopening is the connector's.
   */
  async topicTick(): Promise<void> {
    try {
      const open = this.openSessions?.() ?? new Set<string>()
      for (const c of this.topicChannels())
        await this.safely(c, async () => c.markOpen?.(open))
      const waiting = new Set(
        this.store
          .list()
          .filter((p) => p.state === "pending")
          .map((p) => p.rootSessionID),
      )
      for (const c of this.topicChannels()) {
        if (!c.closeTopic) continue
        const ids = await this.safely(c, async () => c.topicSessions?.())
        for (const id of ids ?? []) {
          if (open.has(id) || waiting.has(id) || this.chat.has(id)) continue
          if (this.host.busy(id)) continue
          const last = Math.max(
            this.lastActive.get(id) ?? 0,
            this.states.get(id)?.at ?? 0,
            this.startedAt,
          )
          if (
            this.now() - last <
            (this.topicSettleMs ?? c.settleMs?.() ?? TOPIC_SETTLE_MS)
          )
            continue
          const info = await this.host.session(id)
          if (!info || info.parentID) continue
          const why = info.viewed === false ? "ended" : "idle"
          await this.safely(c, async () => c.closeTopic?.(id, why))
        }
      }
    } catch (err) {
      log("topic_tick_error", {
        message: filterSecrets((err as Error).message),
      })
    }
  }

  /**
   * Tidies the topics on request: lists every open topic with a verdict, and with `apply` closes the
   * `close` ones through the connector's own close. Never deletes a topic or touches a message.
   */
  async tidyTopics(o: {
    apply: boolean
    idleHours: number
    current?: string
    source: "chat" | "rpc"
  }): Promise<Outcome> {
    const trace = traces.current()?.id
    const limit = o.idleHours * 3_600_000
    const age = (ms: number) =>
      ms < 3_600_000
        ? `${Math.max(1, Math.round(ms / 60_000))} min`
        : ms < 48 * 3_600_000
          ? `${Math.round(ms / 3_600_000)} h`
          : `${Math.round(ms / 86_400_000)} d`
    type Row = {
      ch: Connector
      id: string
      name: string
      verdict: "close" | "keep"
      why: string
      gone: boolean
    }
    const rows: Row[] = []
    const earlier: Array<{ ch: Connector; id: string }> = []
    let checked = 0
    let unknown = 0
    const shown = this.openSessions?.() ?? new Set<string>()
    const guarded = (id: string) =>
      shown.has(id) ||
      this.chat.has(id) ||
      this.host.busy(id) ||
      this.store
        .list()
        .some((p) => p.state === "pending" && p.rootSessionID === id)
    for (const ch of this.topicChannels()) {
      const entries = await this.safely(ch, async () => ch.topicEntries?.())
      for (const e of entries ?? []) {
        const name = e.name ?? e.id.slice(-6)
        if (e.kind === "shared" && !e.closed) {
          // The connector keys a shared topic `agents/<project>`.
          const roots = [...this.homed]
            .filter(([, p]) => "agents/" + p === e.id)
            .map(([id]) => id)
          const infos = await Promise.all(
            roots.map((id) => this.host.session(id).catch(() => undefined)),
          )
          const last = Math.max(...infos.map((i) => i?.activeAt ?? -Infinity))
          const row = (verdict: "close" | "keep", why: string): Row => ({
            ch,
            id: e.id,
            name,
            verdict,
            why,
            gone: false,
          })
          if (roots.some(guarded))
            rows.push(row("keep", "an agent is working or waits"))
          else if (!infos.some(Boolean))
            rows.push(row("close", "no live agent"))
          else if (last === -Infinity) rows.push(row("keep", "age unknown"))
          else if (this.now() - last > limit)
            rows.push(row("close", `agents idle ${age(this.now() - last)}`))
          else rows.push(row("keep", `active ${age(this.now() - last)} ago`))
          continue
        }
        if (e.kind !== "session") {
          if (!e.closed && e.kind !== "other")
            rows.push({
              ch,
              id: e.id,
              name,
              verdict: "keep",
              why: e.kind === "approvals" ? "approvals topic" : "shared topic",
              gone: false,
            })
          continue
        }
        let info: Awaited<ReturnType<Host["session"]>>
        let answered = true
        try {
          info = await this.host.session(e.id)
        } catch {
          info = undefined
          answered = false
        }
        if (!e.closed) {
          checked++
          if (!info && answered) unknown++
        }
        if (e.closed) {
          if (!info && answered && !guarded(e.id))
            earlier.push({ ch, id: e.id })
          continue
        }
        const row = (verdict: "close" | "keep", why: string): Row => ({
          ch,
          id: e.id,
          name,
          verdict,
          why,
          gone: !info && answered,
        })
        if (e.id === o.current) rows.push(row("keep", "this topic"))
        else if (
          this.store
            .list()
            .some((p) => p.state === "pending" && p.rootSessionID === e.id)
        )
          rows.push(row("keep", "a question or permission waits"))
        else if (this.host.busy(e.id)) rows.push(row("keep", "working"))
        else if (shown.has(e.id)) rows.push(row("keep", "open in a TUI"))
        else if (this.chat.has(e.id)) rows.push(row("keep", "chat is on"))
        else if (!answered) rows.push(row("keep", "the host did not answer"))
        else if (!info) rows.push(row("close", "session gone"))
        else if (info.activeAt === undefined)
          rows.push(row("keep", "age unknown"))
        else if (this.now() - info.activeAt > limit)
          rows.push(row("close", `idle ${age(this.now() - info.activeAt)}`))
        else
          rows.push(
            row("keep", `active ${age(this.now() - info.activeAt)} ago`),
          )
      }
    }
    const closing = rows.filter((r) => r.verdict === "close")
    const keeping = rows.filter((r) => r.verdict === "keep")
    const list = (rs: Row[]) => {
      const lines = rs
        .slice(0, 12)
        .map((r) => `• ${truncate(r.name, 60)}: ${r.why}`)
      if (rs.length > 12) lines.push(`… and ${rs.length - 12} more`)
      return lines
    }
    const silent = checked >= 3 && unknown === checked
    if (o.apply && silent) {
      log("topics_tidy", {
        apply: true,
        source: o.source,
        trace,
        outcome: "host-silent",
        checked,
      })
      return no(
        "The host knows none of the sessions: it is probably not answering. Nothing was closed. Try again later.",
      )
    }
    if (!o.apply) {
      log("topics_tidy", {
        apply: false,
        idleHours: o.idleHours,
        source: o.source,
        trace,
        close: closing.length,
        keep: keeping.length,
      })
      return yes(
        [
          `Dry run (idle limit ${o.idleHours} h): ${closing.length} to close, ${keeping.length} kept.`,
          silent
            ? "Warning: the host knows none of the sessions, so apply would be refused."
            : "",
          closing.length ? "close:" : "",
          ...list(closing),
          keeping.length ? "keep:" : "",
          ...list(keeping),
          closing.length || earlier.length
            ? "Send /topics apply to close them."
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
      )
    }
    const topics = (n: number) => `${n} topic${n === 1 ? "" : "s"}`
    let closed = 0
    let sent = 0
    const done: Row[] = []
    const left = new Map<NotClosed, string[]>()
    for (const r of closing) {
      const res = await this.safely(r.ch, async () =>
        r.ch.closeTopic?.(r.id, "tidy"),
      )
      if (res?.ok) {
        if (res.sent) sent++
        else closed++
        done.push(r)
        continue
      }
      const why = res?.reason ?? "an error in the bridge"
      if (!res) log("topic_close_error", { session: r.id, reason: why })
      left.set(why, [...(left.get(why) ?? []), truncate(r.name, 60)])
    }
    const failed = closing.length - done.length
    let forgot = 0
    for (const ch of new Set(earlier.map((x) => x.ch)))
      forgot +=
        (await this.safely(ch, async () =>
          ch.forgetTopics?.(
            earlier.filter((x) => x.ch === ch).map((x) => x.id),
          ),
        )) ?? 0
    log("topics_tidy", {
      apply: true,
      idleHours: o.idleHours,
      source: o.source,
      trace,
      closed,
      sent,
      failed,
      reasons: Object.fromEntries([...left].map(([why, l]) => [why, l.length])),
      kept: keeping.length,
      forgot,
    })
    return yes(
      [
        [
          closed || !sent ? `Closed ${topics(closed)}` : "",
          sent ? `Asked the message core to close ${topics(sent)}` : "",
          `kept ${keeping.length}.`,
        ]
          .filter(Boolean)
          .join(", ") +
          (sent ? " It does not say back whether they closed." : "") +
          (failed ? ` ${failed} could not be closed:` : ""),
        ...[...left].map(
          ([why, names]) =>
            `• ${why} (${names.length}): ${names.slice(0, 12).join(", ")}` +
            (names.length > 12 ? ` and ${names.length - 12} more` : ""),
        ),
        ...list(done),
        forgot
          ? `Forgot ${forgot} closed topic${forgot === 1 ? "" : "s"} of deleted sessions (the map was backed up).`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    )
  }

  /** Once at start: closes the topics already kept whose session is headless and idle. */
  async sweepTopics(): Promise<void> {
    for (const c of this.active()) {
      const ids = await this.safely(c, async () => c.topicSessions?.())
      for (const id of ids ?? []) await this.closeIdle(id, "start")
    }
  }

  /** Enabled channels a session's pushes go to: its own choice, else the default. */
  private targets(rootID: string): Connector[] {
    const pick = this.router.channel(rootID) ?? this.cfg.defaultChannel
    return this.active().filter((c) => pick === "all" || c.id === pick)
  }

  /** What a connector can use of the session and the question: the rest is dropped, so it degrades to plain text. */
  private shape(
    ch: Connector,
    session: NonNullable<Push["session"]>,
    prompt?: NonNullable<Push["prompt"]>,
  ): Pick<Push, "session" | "prompt"> {
    const cap = ch.capabilities
    const buttons =
      prompt &&
      cap.buttons &&
      prompt.questions.every((q) => !q.multiple || cap.multiselect)
    return {
      session: cap.threads ? session : undefined,
      prompt: buttons ? prompt : undefined,
    }
  }

  /**
   * Sends one push to the given connectors under an `oob.push` span, one child
   * span per connector. With `refs` it marks earlier messages instead: edited
   * where the connector can, a follow-up message where it cannot.
   */
  private async dispatch(
    kind: Kind,
    to: Connector[],
    build: (ch: Connector) => Push,
    o: {
      root?: string
      pending?: string
      refs?: Record<string, string>
      /** Overrides quiet hours: silent, or with sound. */
      silent?: boolean
      /** Where a follow-up goes when an edit fails. */
      session?: { id: string; name: string }
    },
  ): Promise<{ refs: Record<string, string>; ok: Record<string, boolean> }> {
    const span = this.tel.begin("oob.push", {
      session: o.root,
      attrs: { "push.kind": kind, "pending.id": o.pending },
    })
    const refs: Record<string, string> = {}
    const ok: Record<string, boolean> = {}
    await Promise.all(
      to.map(async (ch) => {
        const old = o.refs?.[ch.id]
        // Nothing reached that connector, so there is nothing to mark.
        if (o.refs && old === undefined) return
        const edit = old !== undefined && ch.capabilities.edit && ch.update
        const stats: SendStats = {}
        const attrs = { "connector.type": ch.type, "push.kind": kind }
        const child = this.tel.begin(edit ? "oob.update" : "oob.send", {
          session: o.root,
          parent: span.id,
          attrs: { ...attrs, "pending.id": o.pending },
        })
        const push = {
          ...build(ch),
          stats,
          ...(o.silent !== undefined
            ? { silent: o.silent }
            : this.silence(kind)),
        }
        let res = await traces.out(
          `push:${kind}`,
          { session: o.root },
          () =>
            this.safely(ch, async () =>
              edit ? ch.update!(old, push) : ch.send(push),
            ),
          (v) => (v === undefined || v === false ? "failed" : "sent"),
        )
        if (edit && res === false) {
          // The message could not be rewritten: say it in a new one.
          log("edit_failed", { channel: ch.id, pending: o.pending })
          res = await this.safely(ch, () =>
            ch.send({
              ...push,
              session: ch.capabilities.threads ? o.session : undefined,
            }),
          )
        }
        const sent = res !== undefined && res !== false
        // The app reads the stored request and no scrubber: keep nothing it masked.
        if (stats.masked && o.pending)
          this.store.update(o.pending, { request: undefined })
        const was = stats.whole && o.pending && this.store.get(o.pending)
        if (was)
          this.store.update(was.id, {
            shown: [...new Set([...(was.shown ?? []), ch.id])],
          })
        if (sent) this.tally.pushes++
        ok[ch.id] = sent
        if (typeof res === "string") refs[ch.id] = res
        this.tel.count(sent ? "oob.pushes" : "oob.push.errors", attrs)
        child.end(
          { ok: sent, http_status: stats.httpStatus, retries: stats.retries },
          sent ? undefined : "send-failed",
        )
      }),
    )
    span.end({ targets: to.length })
    return { refs, ok }
  }

  /** Records where a prompt's messages went. */
  private remember(p: Pending, refs: Record<string, string>) {
    if (Object.keys(refs).length)
      this.store.update(p.id, {
        refs: { ...this.store.get(p.id)?.refs, ...refs },
      })
  }

  private pendingGauge() {
    this.subsDirty()
    this.tel.gauge(
      "oob.pending",
      {},
      this.store.list().filter((p) => p.state === "pending").length,
    )
  }

  /** Structured content for a connector that can render it itself, unless the user wrote that kind's text. */
  private card(
    ch: Connector,
    kind: Kind,
    facts: SessionFacts | undefined,
    build: () => Card,
  ): Pick<Push, "card"> {
    if (
      !ch.capabilities.rich ||
      isCustomized(kind, this.cfg.messages, this.cfg.profiles, facts)
    )
      return {}
    return { card: build() }
  }

  /**
   * The whole of what an approval covers, for a connector to show; or, when
   * any of it would be hidden, why it cannot be approved away from the Mac.
   */
  private whole(
    full: string,
    parts: string[],
  ): { full?: string; unshown?: string } {
    return [full, ...parts].every((s) => redact(s, this.cfg.redact) === s)
      ? { full }
      : {
          unshown:
            this.cfg.redact.mode === "full"
              ? "part of it is masked as a secret"
              : "the redact setting hides part of it",
        }
  }

  private wholeQuestions(qs: Question[]) {
    return this.whole(
      questionBody(qs),
      qs.flatMap((q) => [q.header, q.text, ...q.options, ...(q.details ?? [])]),
    )
  }

  /** The refusal of an answer from `via` when the request was not shown whole there. The API's own views show all of a stored request. */
  private notShown(
    id: string,
    via: string,
    decision?: "once" | "always",
  ): Outcome | undefined {
    const p = this.store.get(id)
    if (p?.kind === "permission" && !p.allow?.includes(decision ?? "once"))
      return no(
        `#${id}: ${
          p.why ??
          (p.allow?.length
            ? "what Always would allow is not known"
            : "not all of it is shown, or it was asked before this version")
        }. Answer at the Mac.`,
      )
    // With a scrubber, the app may answer only what a chat has passed through it.
    const app = via === "api" && (!this.cfg.scrub || p?.shown?.length)
    if (p?.request !== undefined && (app || p.shown?.includes(via))) return
    const why =
      p?.request === undefined
        ? "part of it was hidden, or it was asked before this version"
        : "it has not reached this chat in full (if it was only just sent, answer again)"
    log("not_approvable", {
      id,
      via,
      whole: p?.request !== undefined,
      shown: p?.shown,
    })
    return no(`#${id}: not approvable from here, ${why}. Answer at the Mac.`)
  }

  private cardQuestions(qs: Question[]): CardQuestion[] {
    const hidden = this.cfg.redact.mode === "title"
    const r = (t: string) => redact(t, this.cfg.redact)
    return qs.map((q) => ({
      header: q.header ? r(q.header) : undefined,
      text: r(q.text),
      options: hidden
        ? []
        : q.options.map((label, i) => ({
            label,
            detail: q.details?.[i] ? r(q.details[i]) : undefined,
          })),
      multiple: q.multiple,
      custom: q.custom,
    }))
  }

  private async onForm(
    form: Extract<BridgeEvent, { type: "form.created" }>["data"]["form"],
  ) {
    if (form.metadata?.kind !== "question") return
    const questions = toQuestions(form.fields)
    if (questions.length === 0) return
    const r = await this.routed(form.sessionID, {
      kind: "question",
      requestID: form.id,
      replay: () => this.onForm(form),
    })
    if (!r) return
    const reachable = (await this.host.canReplyForm?.()) ?? true
    const id = this.store.newId()
    const qvars = (hint: string): Vars => ({
      ...r.vars,
      id,
      thread: r.title ? `${bracketed(truncate(r.title, THREAD_MAX))}\n` : "",
      body: redact(questionBody(questions), this.cfg.redact),
      hint,
    })
    const whole = this.wholeQuestions(questions)
    const p = this.store.put({
      id,
      request: whole.full,
      kind: "question",
      requestID: form.id,
      sessionID: form.sessionID,
      rootSessionID: r.rootID,
      title: this.fmt("question", qvars(""), r.facts).title,
      questions,
      askedAt: this.now(),
      state: "pending",
    })
    this.pendingGauge()
    await this.pushQuestion(p, r, qvars, reachable)
    // Answered in the TUI while the message was still being sent.
    const now = this.store.get(id)
    if (now && now.state !== "pending" && now.answeredBy === "tui")
      await this.markAnswered(now, {
        outcome: now.state === "cancelled" ? "cancelled" : "answered",
        via: "TUI",
      })
  }

  private async pushQuestion(
    p: Pending,
    r: NonNullable<Awaited<ReturnType<Bridge["routed"]>>>,
    qvars: (hint: string) => Vars,
    reachable: boolean,
  ) {
    const questions = p.questions ?? []
    const card = await this.subCard(p.sessionID)
    const sent = await this.dispatch(
      "question",
      r.to,
      (ch) => ({
        ...(card[ch.id] && ch.capabilities.threads
          ? { replyTo: card[ch.id] }
          : {}),
        ...this.wholeQuestions(questions),
        ...this.fmt(
          "question",
          qvars(reachable ? ch.hint(p.id, questions) : NO_WINDOW),
          r.facts,
        ),
        ...this.shape(
          ch,
          r.session,
          reachable ? { id: p.id, questions } : undefined,
        ),
        ...this.card(ch, "question", r.facts, () => ({
          kind: "question",
          agent: r.vars.agent ?? "agent",
          project: r.project,
          session: r.title,
          questions: this.cardQuestions(questions),
          note: reachable ? undefined : NO_WINDOW,
        })),
      }),
      { root: r.rootID, pending: p.id },
    )
    this.remember(p, sent.refs)
  }

  /**
   * Checks the prompts this bridge waits on against OpenCode, for one session or all. One OpenCode no
   * longer holds (answered or cancelled while the bridge was away or not told) is closed here the way an
   * answer at the Mac is, and what waited behind a question is sent. Returns how many it closed.
   */
  reconcile(root?: string, graceMs = RECONCILE_GRACE_MS): Promise<number> {
    if (!this.host.requestState) return Promise.resolve(0)
    const run = async (): Promise<number> => {
      let closed = 0
      let checked = 0
      let open = 0
      let withdrawn = 0
      let unverified = 0
      const listed = new Map<string, Set<string> | undefined>()
      const list = async (kind: Pending["kind"], sessionID: string) => {
        const k = kind + ":" + sessionID
        if (!listed.has(k))
          listed.set(
            k,
            await this.host
              .openRequests?.(kind, sessionID)
              .catch(() => undefined),
          )
        return listed.get(k)
      }
      try {
        for (const p of this.store.list()) {
          if (p.state !== "pending") continue
          if (root !== undefined && p.rootSessionID !== root) continue
          if (this.now() - p.askedAt < graceMs) continue
          checked++
          let s = await this.host.requestState!(
            p.kind,
            p.sessionID,
            p.requestID,
          ).catch(() => undefined)
          // What OpenCode lists as open is the proof: a request it does not list is not asked.
          const ids = await list(p.kind, p.sessionID)
          if (ids && !ids.has(p.requestID) && (s === undefined || s === "open"))
            s = "gone"
          if (s === undefined) {
            unverified++
            continue
          }
          if (s === "open") {
            open++
            this.confirmedOpen.set(p.id, this.now())
            continue
          }
          // An answer may have arrived while OpenCode was asked.
          const now = this.store.get(p.id)
          if (now?.state !== "pending") continue
          await this.settleStale(now, s === "gone" ? "withdrawn" : s)
          if (s === "gone") withdrawn++
          closed++
        }
        if (checked > 0)
          log("reconcile", { checked, open, closed, withdrawn, unverified })
      } catch (err) {
        log("reconcile_error", { message: (err as Error).message })
      }
      return closed
    }
    const next = this.reconcileChain.then(run, run)
    this.reconcileChain = next.catch(() => undefined)
    return next
  }

  /**
   * Closes a prompt OpenCode no longer holds. One it says was answered or cancelled is closed as an
   * answer at the Mac; a form it dropped without saying is withdrawn.
   */
  private async settleStale(
    p: Pending,
    state: "answered" | "cancelled" | "withdrawn",
  ) {
    this.confirmedOpen.delete(p.id)
    this.store.update(p.id, {
      state,
      answeredBy: state === "withdrawn" ? undefined : "unknown (reconciled)",
      answeredAt: this.now(),
    })
    this.pendingGauge()
    log("prompt_reconciled", {
      id: p.id,
      kind: p.kind,
      session: p.rootSessionID,
      state,
    })
    await this.markAnswered(p, {
      outcome: state,
      via: "TUI",
      reconciled: true,
    })
  }

  /** Sends what waited behind a question that is no longer open, and says so on its messages. */
  async releaseHeld(root: string, answered: boolean): Promise<void> {
    const waiting = this.commands.takeHeld(root)
    for (const { id } of waiting) this.sbChannel?.heldSending?.(id)
    for (const { id, held } of waiting) {
      const busy = this.host.busy(root)
      const delivery: Delivery =
        busy && this.delivery(root) === "steer" ? "steer" : "queue"
      let shown: Parameters<NonNullable<Connector["heldReleased"]>>[1]
      try {
        await this.actions.prompt(root, held.text, delivery, held.files)
        this.remote.add(root)
        shown = {
          how: !busy ? "sent" : delivery === "steer" ? "steered" : "queued",
          agent: (await this.host.session(root))?.agent,
          text: `✅ Question ${answered ? "answered" : "closed"}, your message was sent.`,
        }
      } catch (err) {
        log("held_send_error", {
          session: root,
          message: (err as Error).message,
        })
        shown = {
          how: "failed",
          text:
            "⚠ Could not send your waiting message: " +
            truncate((err as Error).message || "unknown error", 120),
        }
      }
      for (const ch of [
        ...this.channels,
        ...(this.sbChannel ? [this.sbChannel] : []),
      ])
        if (ch.heldReleased)
          await this.safely(ch, () => ch.heldReleased!(id, shown))
    }
  }

  /** The oldest open question of a session, posted again with its buttons. */
  async repostQuestion(root: string): Promise<Outcome> {
    if (this.questions) return this.questions.repost(root)
    // Only a question OpenCode still holds is posted again.
    await this.reconcile(root, 0)
    const p = this.openPromptList(root).find((x) => x.kind === "question")
    if (!p)
      return no(
        "That question was answered meanwhile: send your message again.",
      )
    const r = await this.routed(root, undefined, true)
    if (!r) return no("This session is not routed to a channel.")
    const reachable = (await this.host.canReplyForm?.()) ?? true
    const questions = p.questions ?? []
    await this.pushQuestion(
      p,
      r,
      (hint) => ({
        ...r.vars,
        id: p.id,
        thread: r.title ? `${bracketed(truncate(r.title, THREAD_MAX))}\n` : "",
        body: redact(questionBody(questions), this.cfg.redact),
        hint,
      }),
      reachable,
    )
    return yes("Question posted again below. Your message was not sent.")
  }

  private async onPermission(
    d: Extract<BridgeEvent, { type: "permission.asked" }>["data"],
  ) {
    const r = await this.routed(d.sessionID, {
      kind: "permission",
      requestID: d.id,
      replay: () => this.onPermission(d),
    })
    if (!r) return
    const id = this.store.newId()
    const { action, resources, message, input, always, why } =
      permissionShown(d)
    // names stand next to the request, so nothing in them may pass as a part of it
    const vars = Object.fromEntries(
      Object.entries(r.vars).map(([k, v]) => [k, v && visible(v)]),
    ) as Vars
    const detail = [
      `${action}: ${resources.join(", ")}`,
      action === "edit" && "Diff not shown, only the file path.",
      message,
      ...input,
      always.length && `Always also allows: ${always.join(", ")}`,
    ]
      .filter(Boolean)
      .join("\n")
    const { full, unshown: hidden } = this.whole(detail, [
      action,
      ...resources,
      ...always,
      message ?? "",
      ...input,
    ])
    const unshown = why ?? hidden
    const allow: Pending["allow"] = unshown
      ? []
      : always.length
        ? ["once", "always"]
        : ["once"]
    const choices = this.permissionChoices().filter(
      (c) => c === "reject" || allow.includes(c),
    )
    const f = this.fmt(
      "permission",
      {
        ...vars,
        id,
        action,
        resources: resources.join(", "),
        detail: redact(detail, this.cfg.redact),
      },
      r.facts,
    )
    const p = this.store.put({
      id,
      kind: "permission",
      request: full,
      allow,
      why: unshown,
      requestID: d.id,
      sessionID: d.sessionID,
      rootSessionID: r.rootID,
      title: f.title,
      action,
      agent: vars.agent,
      askedAt: this.now(),
      state: "pending",
    })
    this.pendingGauge()
    // A permission a chat can answer is always posted with its buttons; the rest follow `permissions.notify`.
    const mode = choices.length ? "all" : this.cfg.permissions.notify
    const to =
      mode === "all" ? r.to : r.to.filter((c) => !c.capabilities.inboundPrompt)
    const card = to.length ? await this.subCard(d.sessionID) : {}
    const sent =
      to.length === 0
        ? { refs: {} }
        : await this.dispatch(
            "permission",
            to,
            (ch) => ({
              ...f,
              ...(unshown ? { unshown } : { full }),
              ...(card[ch.id] && ch.capabilities.threads
                ? { replyTo: card[ch.id] }
                : {}),
              ...this.shape(ch, r.session),
              permission:
                ch.capabilities.buttons && choices.length
                  ? { id, choices }
                  : undefined,
              ...this.card(ch, "permission", r.facts, () => ({
                kind: "permission",
                agent: vars.agent ?? "agent",
                project: visible(r.project),
                session: r.title && visible(r.title),
                detail: redact(detail, this.cfg.redact),
              })),
            }),
            { root: r.rootID, pending: id },
          )
    this.remember(p, sent.refs)
    if (mode === "digest") this.permDigestTouch(r.rootID)
  }

  private waitingPermissions(root: string): Pending[] {
    return this.store
      .list()
      .filter(
        (p) =>
          p.kind === "permission" &&
          p.state === "pending" &&
          p.rootSessionID === root,
      )
  }

  /** Schedules the session's digest: the first goes out at once, later edits at most one per `digestGapMs`. */
  private permDigestTouch(root: string) {
    const d = this.permDigests.get(root) ?? { refs: {}, at: 0 }
    this.permDigests.set(root, d)
    if (d.timer) return
    const wait = Math.max(0, d.at + this.digestGapMs - this.now())
    d.timer = setTimeout(() => {
      d.timer = undefined
      void this.permDigestFlush(root)
    }, wait)
    d.timer.unref?.()
  }

  private async permDigestFlush(root: string) {
    const d = this.permDigests.get(root)
    if (!d) return
    if (d.busy) {
      d.again = true
      return
    }
    d.busy = true
    try {
      d.at = this.now()
      const waiting = this.waitingPermissions(root)
      const first = Object.keys(d.refs).length === 0
      if (waiting.length === 0 && first)
        return void this.permDigests.delete(root)
      const r = await this.routed(root, undefined, true)
      if (!r) return
      const text = permissionDigest(waiting)
      const to = r.to.filter((c) => c.capabilities.inboundPrompt)
      const { refs } = await this.dispatch(
        "permission",
        to,
        (ch) => ({ ...text, ...this.shape(ch, r.session) }),
        {
          root,
          refs: first ? undefined : d.refs,
          session: r.session,
        },
      )
      Object.assign(d.refs, refs)
      if (waiting.length === 0) this.permDigests.delete(root)
    } catch (err) {
      log("permission_digest_error", { message: (err as Error).message })
    } finally {
      d.busy = false
      if (d.again) {
        d.again = false
        this.permDigestTouch(root)
      }
    }
  }

  /** Shows a session's state on the connectors that keep a live view of it. */
  private async track(
    r: NonNullable<Awaited<ReturnType<Bridge["routed"]>>>,
    state: SessionState["state"] | undefined,
    patch: Patch = {},
  ) {
    const prev = this.states.get(r.rootID)
    const now = this.now()
    if (state === "working") this.unstarted.delete(r.rootID)
    const next = {
      state: state ?? prev?.state ?? "idle",
      at: state ? now : (prev?.at ?? now),
      started: state === "working" ? now : prev?.started,
    }
    this.states.set(r.rootID, next)
    const { title: _title, ...chose } = patch
    const pick = { ...this.chosen.get(r.rootID), ...chose }
    if (Object.keys(chose).length) this.chosen.set(r.rootID, pick)
    const title =
      patch.title === undefined
        ? r.title
        : this.cfg.redact.mode === "title"
          ? undefined
          : redact(patch.title, this.cfg.redact)
    const s: SessionState = {
      id: r.rootID,
      name: title ? `${r.project} · ${title}` : r.session.name,
      project: r.project,
      title,
      agent: pick.agent ?? r.root?.agent,
      model: pick.model ?? r.root?.model,
      variant: (pick.variant ?? r.root?.modelRef?.variant) || undefined,
      state: next.state,
      ...(this.unstarted.has(r.rootID) ? { unstarted: true } : {}),
      at: next.at,
      chat: this.chat.has(r.rootID),
      stuck: this.stuckOf(r.rootID),
      watch: this.watchOf(r.rootID),
    }
    this.lastStates.set(r.rootID, s)
    this.reportStatus(s)
    await Promise.all(
      r.to.map((c) =>
        c.track ? this.safely(c, () => c.track!(s)) : undefined,
      ),
    )
    return next
  }

  /**
   * Turned off or left out by the rules (`Router.excluded`), from what the host knows of the session now.
   * One that `chat.deny` holds back (`withheld`) is left out too, except for what it asks (`asked`).
   */
  async excluded(root: string, asked = false): Promise<boolean> {
    const s = await this.host.session(root)
    if (!asked && this.withheld(s)) return true
    return this.router.excluded({
      id: root,
      agent: s?.agent,
      directory: s?.directory,
      chat: this.chat.has(root),
    })
  }

  private sbChannel?: Connector

  /** Who keeps topics: the channels run here, and under `sb` the core. */
  private topicChannels(): Connector[] {
    return [...this.active(), ...(this.sbChannel ? [this.sbChannel] : [])]
  }

  /** A chat command, pick or follow-up under `sb`: the guard path of the connectors (`Commands.run`). */
  sbCommand(m: Inbound, ch: Connector): Promise<Outcome | undefined> {
    return m.kind === "control"
      ? this.sbResume(m)
      : this.commands.run(ch, m, { outcome: "" })
  }

  /** The Resume button under `sb`, behind the checks of a typed `/resume`. */
  private async sbResume(m: Inbound): Promise<Outcome | undefined> {
    const root = m.sessionKey
    if (!root || m.text !== "resume") return undefined
    return (
      (await this.commands.gate(root, { outcome: "" })) ??
      this.resume(root, "button")
    )
  }

  private questions?: Questions

  onQuestions(q: Questions): void {
    this.questions = q
  }

  /** How many questions wait under `sb`, once OpenCode was asked: as `reconcile`, what it no longer holds is closed. */
  private async asking(root: string): Promise<number> {
    const { host, questions } = this
    for (const q of questions?.of(root) ?? []) {
      const [state, ids] = await Promise.all([
        host
          .requestState?.("question", q.session, q.form)
          .catch(() => undefined),
        host.openRequests?.("question", q.session).catch(() => undefined),
      ])
      if ((state && state !== "open") || (ids && !ids.has(q.form)))
        await questions!
          .closed(root, q.id)
          .catch((err) =>
            log("sb_close_failed", { message: (err as Error).message }),
          )
    }
    return new Set(questions?.of(root).map((q) => q.form)).size
  }

  /**
   * Keeps a message for a session that waits on a question, as `prompt` does for a channel, and returns the menu to
   * show. Undefined when it is not held: nothing is open, or the session takes no message from the chat. A reply to the
   * menu of a message that is still kept, `onto`, is added to that message and gets no menu of its own.
   */
  async holdBehind(
    root: string,
    message: () => Promise<{ text: string; files?: InboundFile[] }>,
    onto?: string,
  ): Promise<Outcome | "added" | undefined> {
    if (!this.questions?.of(root).length) return undefined
    if (this.denied(await this.host.session(root))) return undefined
    if (!(await this.asking(root))) return undefined
    const held = await message()
    // looked up last: it may have been answered during the wait
    const open = new Set(this.questions.of(root).map((q) => q.form)).size
    if (!open) return undefined
    if (onto && this.commands.addHeld(root, onto, held)) return "added"
    return this.commands.hold(root, held, open, Infinity)
  }

  private statusSink?: (s: StatusReport) => Promise<void>

  /** Hands every change of a session's status to `fn` (the `sb` transport keeps the status card and topic, in `topics`). */
  onStatus(fn: (s: StatusReport) => Promise<void>, topics?: Connector): void {
    this.statusSink = fn
    this.sbChannel = topics
  }

  private reportStatus(state: SessionState, closed?: boolean): void {
    const mark =
      topicOptions(this.cfg.channels).topics?.markOpen !== false &&
      this.openSessions?.().has(state.id)
        ? "🟢 "
        : ""
    const name = (state.unstarted ? "⚪ " : "") + filterSecrets(state.name)
    // Not waited for, as a turn's report is not.
    void this.statusSink?.({
      state,
      look: this.look(state),
      title: truncate(mark + name, 128),
      closed: closed ?? (state.state === "working" ? false : undefined),
    })
  }

  /** How a session's topic looks to a core that keeps it. */
  private async look(state: SessionState): Promise<Look> {
    const o = topicOptions(this.cfg.channels)
    let home: Home | undefined
    try {
      if (sharesTopics(o)) home = await this.homeOf(state.id)
    } catch (err) {
      log("topic_home_error", {
        session: state.id,
        message: filterSecrets((err as Error).message),
      })
    }
    return lookOf(state, o, home)
  }

  /** How a session is watched: forced on through a channel, by the away rule, or not at all. */
  watchOf(root: string): NonNullable<SessionState["watch"]> {
    return {
      mode: this.router.mode(root),
      channel: this.channelOf(root),
      minutes: this.cfg.away.minutes,
    }
  }

  /**
   * Routing or chat changed: tells the connectors that already show the session
   * (a topic, a card). A session never shown has nothing to update.
   */
  async retrack(root: string): Promise<void> {
    const last = this.lastStates.get(root)
    if (!last) return
    const s: SessionState = {
      ...last,
      chat: this.chat.has(root),
      stuck: this.stuckOf(root),
      watch: this.watchOf(root),
    }
    this.lastStates.set(root, s)
    this.reportStatus(s)
    await Promise.all(
      this.targets(root).map((c) =>
        c.track ? this.safely(c, () => c.track!(s)) : undefined,
      ),
    )
  }

  chatEnabled(root: string): boolean {
    return this.chat.has(root)
  }

  chatSessions(): string[] {
    return [...this.chat]
  }

  /** Called after the watch mode of a session changes, to keep it across restarts. */
  onWatch(fn: (root: string) => void): void {
    this.watchListener = fn
  }

  /** Sets whether a session is mirrored, and through which channel. */
  setWatch(
    root: string,
    mode: "on" | "off" | "auto",
    channel?: string,
    awayMinutes?: number,
  ): void {
    this.router.set(
      root,
      mode === "auto" ? undefined : mode === "on",
      channel,
      awayMinutes ?? this.router.awayMinutesOf(root),
    )
    if (mode === "off") this.unstream(root)
    this.watchListener?.(root)
    void this.retrack(root)
    this.notify()
  }

  /** Sets the mode of every known top-level session; the sessions it reached. */
  setAllWatch(mode: "on" | "off" | "auto"): number {
    const roots = new Set([...this.router.chosen(), ...this.lastStates.keys()])
    for (const root of roots)
      this.setWatch(root, mode, this.router.channel(root))
    return roots.size
  }

  /** Called after chat is switched on or off for a session, to keep it across restarts. */
  onChat(fn: (root: string) => void): void {
    this.chatListeners.push(fn)
  }

  /** How a prompt from a connector reaches the session: its own choice, or `chat.delivery`. */
  delivery(root: string): Delivery {
    return this.deliveries.get(root) ?? this.cfg.chat.delivery
  }

  /** The session's own choice, if it has one. */
  deliveryOverride(root: string): Delivery | undefined {
    return this.deliveries.get(root)
  }

  /** `undefined` goes back to `chat.delivery`. */
  setDelivery(root: string, d: Delivery | undefined): void {
    if (d === undefined) this.deliveries.delete(root)
    else this.deliveries.set(root, d)
    void this.onState(root)
    this.changed(root)
  }

  restoreDelivery(root: string, d: Delivery): void {
    this.deliveries.set(root, d)
  }

  /** Puts chat back on for a session from the stored settings. Whether it is allowed is checked at each prompt and each send. */
  restoreChat(root: string): void {
    this.chat.add(root)
  }

  /** A choice for the session changed: stored by the listener, and shown by the views. */
  private changed(root: string): void {
    for (const fn of this.chatListeners) fn(root)
    this.notify()
  }

  /** Calls `fn` when what a view of a session shows may have changed. Returns the way to stop. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  notify(): void {
    for (const fn of this.listeners) {
      try {
        fn()
      } catch (err) {
        log("listener_error", { message: (err as Error).message })
      }
    }
  }

  /** The channel a session mirrors through: its own choice, or the default. */
  channelOf(root: string): string {
    return this.router.channel(root) ?? this.cfg.defaultChannel
  }

  /** Whether a channel that can carry a chat is selected for the session. */
  canChat(root: string): boolean {
    return this.targets(root).some((c) => c.capabilities.inboundPrompt)
  }

  defaultChannel(): string {
    return this.cfg.defaultChannel
  }

  awayMinutes(): number {
    return this.cfg.away.minutes
  }

  defaultSidebar(): SidebarMode {
    return this.cfg.sidebar
  }

  defaultDelivery(): Delivery {
    return this.cfg.chat.delivery
  }

  /** Prompts of the session that wait for an answer, oldest first. */
  /** One pending entry in any state, by its short id or by OpenCode's, which a chat under `sb` got. */
  promptEntry(id: string): Pending | undefined {
    return this.store.get(id) ?? this.store.byRequest(id)
  }

  openPromptList(root: string): Pending[] {
    return this.store
      .list()
      .filter((p) => p.state === "pending" && p.rootSessionID === root)
      .sort((a, b) => a.askedAt - b.askedAt)
  }

  openPrompts(root: string): number {
    return this.openPromptList(root).length
  }

  /** The `chat.deny` rule that blocks chat, in words, or undefined. */
  private denial(
    facts: { agent?: string; directory?: string } | undefined,
  ): string | undefined {
    for (const d of this.cfg.chat.deny)
      if (
        (!d.agent || d.agent.test(facts?.agent ?? "")) &&
        (!d.directory || globToRegExp(d.directory).test(facts?.directory ?? ""))
      )
        return [
          d.agent && `agent ${d.agent.source}`,
          d.directory && `directory ${d.directory}`,
        ]
          .filter(Boolean)
          .join(" and ")
    return undefined
  }

  private denied(facts: { agent?: string; directory?: string } | undefined) {
    return this.denial(facts) !== undefined
  }

  /** Whether `chat.deny` holds back what a session says: it blocks it, or the host has not said what the rules read. */
  private withheld(
    facts: { agent?: string; directory?: string } | undefined,
  ): boolean {
    const rules = this.cfg.chat.deny
    if (rules.length === 0) return false
    return (
      !facts ||
      (!facts.agent && rules.some((d) => d.agent)) ||
      this.denied(facts)
    )
  }

  /** Whether `chat.deny` holds the session back as it is now: its agent may have changed since it was routed. */
  private barred(r: Routed): boolean {
    return this.withheld(this.host.peek?.(r.rootID) ?? r.root)
  }

  /** Why chat is blocked for the session by `chat.deny`, from what is known without asking. */
  chatBlocked(root: string): string | undefined {
    return this.denial(this.host.peek?.(root))
  }

  /** Switches chat from a connector on or off for a top-level session. */
  /**
   * Stops the session's running turn through the host, as Esc does in the TUI, once the caller
   * has asked whoever needs asking. Says what became of the messages waiting behind it and logs
   * the attempt with the trace id.
   */
  async interruptTurn(root: string, source: "chat" | "rpc"): Promise<Outcome> {
    const trace = traces.current()?.id
    const audit = (outcome: string, extra: Record<string, unknown> = {}) =>
      log("interrupt", { session: root, source, trace, outcome, ...extra })
    if (!this.host.busy(root)) {
      audit("idle")
      return no("This session is idle: nothing to interrupt.")
    }
    // Counted before the abort: what the host holds then is what stays parked, and the bridge's own
    // held messages go out when the interrupt event arrives.
    const held = this.held.get(root)?.items.length ?? 0
    const parked = await this.host.queued?.(root).catch(() => undefined)
    let stopped: boolean
    try {
      stopped = await this.actions.stop(root)
    } catch (err) {
      const why = truncate(
        filterSecrets((err as Error).message || "unknown error"),
        120,
      )
      audit("error", { message: why })
      return no(
        `Could not interrupt: ${why}. Try again, or press Esc in the OpenCode window.`,
      )
    }
    if (!stopped) {
      audit("not-stopped", { held, parked })
      return no(
        "The server stopped nothing: the turn may be running in another OpenCode process. Press Esc in that window.",
      )
    }
    audit("interrupted", { held, parked })
    const n = (k: number, what: string) => `${k} ${what}${k === 1 ? "" : "s"}`
    return yes(
      [
        "⏹ Interrupted; send a message to continue.",
        held > 0
          ? `${n(held, "message")} waiting in the bridge go on as a new turn.`
          : "",
        parked
          ? `${n(parked, "message")} wait in the session: they run with your next message, or tap ▶ Resume (/resume).`
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    )
  }

  async setChat(root: string, on: boolean): Promise<Outcome> {
    if (!on) {
      this.chat.delete(root)
      this.unstream(root)
      await this.onState(root)
      this.changed(root)
      return { ok: true, text: "Chat is off for this session." }
    }
    const s = await this.host.session(root)
    const why = this.denial(s)
    if (why)
      return no(
        `Chat is blocked for this session by chat.deny in the config (${why}).`,
      )
    if (!s && this.cfg.chat.deny.length > 0)
      return no(
        "Chat was not switched on: OpenCode did not say what this session is, so chat.deny cannot be checked. Try again.",
      )
    // With a turn sink the chat's channel is the core's, so there is none to select here.
    if (
      !this.turnSink &&
      !this.targets(root).some((c) => c.capabilities.inboundPrompt)
    )
      return no(
        "No channel that can chat is selected for this session: use /oob on telegram first.",
      )
    // The session's topic is where the chat happens: with chat on it routes when away, whatever the rules say.
    this.chat.add(root)
    await this.onState(root)
    this.changed(root)
    return {
      ok: true,
      text: this.withheld(s)
        ? "Chat is on for this session. Its agent is not known yet: chat.deny holds back what it says until a turn starts."
        : "Chat is on for this session.",
    }
  }

  private joined(root: string): string {
    const parts = this.turns.get(root)?.parts
    return parts
      ? [...parts.entries()]
          .sort((a, b) => a[0] - b[0])
          .map((e) => e[1])
          .join("\n\n")
      : ""
  }

  /** Text of the turn's assistant message, as it arrives. */
  private async onText(
    d: { sessionID: string; assistantMessageID: string; ordinal: number },
    delta?: string,
    full?: string,
  ) {
    const root = this.host.root(d.sessionID)
    if (root !== d.sessionID || !this.chat.has(root)) return
    let buf = this.turns.get(root)
    if (!buf) this.turns.set(root, (buf = { parts: new Map() }))
    // A new assistant message (a later step) replaces what was shown.
    if (buf.msg !== d.assistantMessageID) {
      this.settle(root)
      buf.msg = d.assistantMessageID
      buf.parts = new Map()
    }
    buf.parts.set(
      d.ordinal,
      full ?? (buf.parts.get(d.ordinal) ?? "") + (delta ?? ""),
    )
    if (!this.cfg.chat.stream) return
    if (this.cfg.chat.mirror === "remote-only" && !this.remote.has(root)) return
    if (this.turnSink) return this.partial(root)
    const feed = this.feeds.get(root) ?? {}
    this.feeds.set(root, feed)
    // The first text of a turn is shown at once; later text is coalesced briefly.
    if (!feed.began) {
      feed.began = true
      void this.feed(root)
      return
    }
    if (feed.timer) return
    feed.timer = setTimeout(() => {
      feed.timer = undefined
      void this.feed(root)
    }, FEED_MS)
    ;(feed.timer as { unref?: () => void }).unref?.()
  }

  private unstream(root: string): void {
    for (const c of this.connectors()) c.unstream?.(root)
  }

  /** Asked again at each send, as a turn keeps the route of its start. With chat on, only "off" and `chat.deny` leave a session out. */
  private chatting(r: Routed): boolean {
    return (
      this.chat.has(r.rootID) &&
      this.router.mode(r.rootID) !== "off" &&
      !this.barred(r)
    )
  }

  private async feed(root: string) {
    try {
      const feed = this.feeds.get(root)
      if (!feed || !this.chat.has(root)) return
      const r = (feed.r ??= await this.routed(root))
      if (!r || !this.chatting(r)) return
      const text = this.joined(root).trim()
      if (!text) return
      feed.streamed = true
      const clean = redact(text, this.cfg.chat.redact)
      for (const c of r.to)
        if (c.capabilities.inboundPrompt && c.stream)
          c.stream(
            r.session,
            clean,
            this.cfg.chat.streamMs,
            this.cfg.chat.streamBudget,
            this.turns.get(root)?.msg,
          )
    } catch (err) {
      log("stream_error", { message: (err as Error).message })
    }
  }

  /**
   * A turn ended. Posts its final assistant text when chat is on, or settles a
   * stream that was cut short (`final` false: nothing is posted unless one ran).
   */
  private turnSink?: (t: TurnReport) => Promise<void>
  /** Turns running now, only kept while something takes turn reports. */
  private readonly live = new Map<
    string,
    { started: number; before: Promise<Stats | undefined> }
  >()

  /** Hands every finished turn to `fn`, whatever connectors there are (the `sb` transport has none). */
  onTurn(fn: (t: TurnReport) => Promise<void>): void {
    this.turnSink = fn
  }

  /** Running turns whose text went to the sink: when last, and of which assistant message. */
  private readonly partials = new Map<
    string,
    { at: number; msg?: string; timer?: ReturnType<typeof setTimeout> }
  >()

  private inputSink?: (i: InputSeen) => void
  private toldInput = -Infinity
  private toldLocked = false
  /** When the screen was last seen locked. */
  private lockedAt = -Infinity
  private toldSleep = false

  /** Hands the operator's input, lock, sleep and afk to `fn` (the `sb` transport publishes them). */
  onInput(fn: (i: InputSeen) => void): void {
    this.inputSink = fn
  }

  /** The operator forced away or here, or gave the choice back. */
  afkSaid(mode: "on" | "off" | "auto", until?: number): void {
    const source = mode === "on" ? "afk" : mode === "off" ? "back" : "auto"
    this.inputSink?.({ source, at: this.now(), until })
  }

  private tellInput(): void {
    const tell = this.inputSink
    if (!tell) return
    const at = this.router.lastTuiAt()
    let locked = this.router.isLocked()
    if (locked) this.lockedAt = this.now()
    // Unknown is no unlock: what was told stands until there is input at the Mac.
    locked ??= this.toldLocked && !(at !== undefined && at > this.lockedAt)
    if (locked !== this.toldLocked) {
      this.toldLocked = locked
      tell({ source: locked ? "lock" : "unlock", at: this.now() })
    }
    if (at === undefined || at - this.toldInput < INPUT_SEEN_MS) return
    if (this.toldSleep) {
      // The input from before the sleep does not end it.
      if (at <= this.toldInput) return
      this.toldSleep = false
      tell({ source: "wake", at })
    }
    this.toldInput = at
    tell({ source: "tui", at })
  }

  private partial(root: string): void {
    let st = this.partials.get(root)
    if (!st) this.partials.set(root, (st = { at: -Infinity }))
    const wait = st.at + PARTIAL_MS - this.now()
    if (wait <= 0) {
      clearTimeout(st.timer)
      st.timer = undefined
      void this.sendPartial(root, st)
      return
    }
    if (st.timer) return
    st.timer = setTimeout(() => {
      st.timer = undefined
      void this.sendPartial(root, st)
    }, wait)
    ;(st.timer as { unref?: () => void }).unref?.()
  }

  private async sendPartial(
    root: string,
    st: { at: number; msg?: string },
  ): Promise<void> {
    try {
      st.at = this.now()
      const excluded = await this.excluded(root)
      const buf = this.turns.get(root)
      const text = this.joined(root).trim()
      // Settled while this waited: the whole text has gone already.
      if (this.partials.get(root) !== st || !this.chat.has(root)) return
      // The core alone decides away; only an excluded session stays silent.
      if (excluded || !buf?.msg || !text) return
      const shown = forPhone(redact(text, this.cfg.chat.redact), true).trimEnd()
      // Also when all of it is held back: a turn that fails now still sends it.
      st.msg = buf.msg
      if (!shown) return
      void this.turnSink!({
        session: root,
        turn: buf.msg,
        text: oneMessage(shown),
        final: false,
      })
    } catch (err) {
      log("stream_error", { message: (err as Error).message })
    }
  }

  /** Ends the partials of a turn that gets no report of its own: the message shown takes all the text there is. */
  private settle(root: string): void {
    const st = this.partials.get(root)
    if (!st) return
    clearTimeout(st.timer)
    this.partials.delete(root)
    const text = this.joined(root).trim()
    if (!st.msg || !this.chat.has(root) || !text) return
    void this.turnSink!({
      session: root,
      turn: st.msg,
      text: forPhone(redact(text, this.cfg.chat.redact)),
      final: true,
    })
  }

  private watchTurn(root: string): void {
    if (!this.turnSink || this.host.root(root) !== root) return
    this.live.set(root, {
      started: this.now(),
      before: this.host
        .session(root)
        .then(async (s) =>
          this.cfg.turnCard.enabled && s?.directory && this.host.diff
            ? stats(await this.host.diff(s.directory))
            : undefined,
        )
        .catch(() => undefined),
    })
  }

  /** The finished turn for the sink, under the same rules direct mode posts a reply and a card by. It takes the turn's text. */
  private async report(root: string, failed: boolean): Promise<void> {
    const sink = this.turnSink
    if (!sink) return
    const turn = this.live.get(root)
    this.live.delete(root)
    const text = this.joined(root).trim()
    // A message already shown takes the whole text, of a failed turn too.
    const st = this.partials.get(root)
    clearTimeout(st?.timer)
    this.partials.delete(root)
    const streamed =
      st?.msg !== undefined && st.msg === this.turns.get(root)?.msg
    this.turns.delete(root)
    const remote = this.remote.delete(root)
    const chat = this.chat.has(root)
    const s = await this.host.session(root)
    // `chat` is what it was when the turn ended
    const facts = { id: root, agent: s?.agent, directory: s?.directory, chat }
    if (await this.router.excluded(facts)) return
    // nothing made from the answer leaves a session with chat off
    if (!chat) return
    const reply =
      (!failed || streamed) &&
      text &&
      (this.cfg.chat.mirror !== "remote-only" || remote)
        ? forPhone(redact(text, this.cfg.chat.redact))
        : undefined
    let card: TurnReport["card"]
    const cfg = this.cfg.turnCard
    if (turn && cfg.enabled) {
      const before = await turn.before
      const after =
        s?.directory && this.host.diff
          ? await this.host.diff(s.directory).catch(() => undefined)
          : undefined
      const d = delta(before, after)
      const seconds = (this.now() - turn.started) / 1000
      if (
        shouldCard({
          minSeconds: cfg.minSeconds,
          seconds,
          changed: d?.files.length,
        })
      )
        card = {
          outcome: failed ? "failed" : "done",
          seconds: Math.round(seconds),
          ...(d && d.files.length > 0
            ? { files: d.files.length, added: d.added, removed: d.removed }
            : {}),
          ...(text
            ? {
                summary: redact(
                  lastParagraph(forPhone(text), MAX_SUMMARY),
                  this.cfg.chat.redact,
                ),
              }
            : {}),
          ...(d && d.files.length > 0 && this.cfg.chat.redact.mode !== "title"
            ? {
                file_names: d.files
                  .slice(0, 15)
                  .map((f) => filterSecrets(f).slice(0, 200)),
              }
            : {}),
          commands: ["diff", "continue", "qa", "update", "stop"],
        }
    }
    if (!reply && !card) return
    // Not waited for: a core that is slow or down must not hold up the end of the turn.
    void sink({
      session: root,
      turn: streamed ? st.msg! : randomUUID(),
      ...(reply ? { text: reply } : {}),
      ...(card ? { card } : {}),
    })
  }

  private async endTurn(sessionID: string, r?: Routed, final = false) {
    if (this.host.root(sessionID) !== sessionID) return
    this.settle(sessionID)
    const feed = this.feeds.get(sessionID)
    clearTimeout(feed?.timer)
    this.feeds.delete(sessionID)
    const remote = this.remote.delete(sessionID)
    const text = this.joined(sessionID).trim()
    this.turns.delete(sessionID)
    if (!this.chat.has(sessionID) || !text) return
    if (!final && !feed?.streamed) return
    if (this.cfg.chat.mirror === "remote-only" && !remote) return
    r ??= feed?.r ?? (await this.routed(sessionID))
    if (r && this.chatting(r)) await this.postReply(r, text)
  }

  /**
   * The `oob_send_file` tool: sends a local file to the Telegram topic the calling session's root already has.
   * The caption is redacted like a chat reply. Contents and file names are never logged.
   */
  async sendFile(
    sessionID: string,
    input: { path?: unknown; caption?: unknown; as?: unknown },
  ): Promise<FileOutcome> {
    const r = await this.routed(sessionID)
    if (!r) return { ok: false, error: "this session is not routed to a chat" }
    const denied: FileOutcome = {
      ok: false,
      error: "chat.deny blocks chat for this session",
    }
    if (this.barred(r)) return denied
    const ch = this.outlet ?? r.to.find((c) => c.file)
    if (!ch)
      return { ok: false, error: "no chat channel of this session takes files" }
    const prep = await prepareFile({
      path: input.path,
      as: input.as,
      cwd: r.root?.directory,
      secret: secretCheck(
        this.cfg.diff.exclude,
        r.root?.directory ?? process.cwd(),
      ).path,
    })
    const refused = async (error: string): Promise<FileOutcome> => {
      if (this.barred(r)) return denied
      // the caller gets the error; the topic is told here, under transport `sb` only
      await this.outlet?.notice(
        r.rootID,
        "A file from this session was not sent: " + error,
      )
      return { ok: false, error }
    }
    if (!prep.ok) return refused(prep.error)
    const file = prep.file
    const scan = await scanContents(
      await file.read(),
      this.cfg.scrub && scrubClient(this.cfg.scrub),
      file.name,
    )
    if (scan.error) return refused(`${file.name} ${scan.error}`)
    // the agent may have changed while the file was read and scanned
    if (this.barred(r)) return denied
    const note = scan.note ?? ""
    const said =
      typeof input.caption === "string"
        ? redact(input.caption, this.cfg.chat.redact)
        : ""
    // the note is never what the limit cuts off
    const caption = [
      said.slice(0, CAPTION_MAX - (note ? note.length + 1 : 0)),
      note,
    ]
      .filter(Boolean)
      .join("\n")
    const res = await traces.out(
      "file",
      { session: r.rootID, agent: r.facts?.agent },
      async () => {
        const out = await this.safely(ch, () =>
          ch.file!(r.session, file, caption),
        )
        const id = traces.current()?.id
        if (out?.ok)
          log("file_sent", {
            size: file.size,
            kind: file.kind,
            session: r.rootID,
            trace_id: id,
          })
        else
          log("file_failed", {
            size: file.size,
            kind: file.kind,
            session: r.rootID,
            trace_id: id,
            reason: out?.error,
          })
        return out
      },
      (v) => (v?.ok ? "sent" : "failed"),
    )
    return res?.ok
      ? {
          ok: true,
          message: this.outlet
            ? `queued the ${file.kind} for the chat`
            : `sent ${file.kind} to the Telegram topic`,
        }
      : refused(res?.error ?? "could not send the file")
  }

  private async postReply(r: Routed, text: string) {
    const clean = redact(text, this.cfg.chat.redact)
    await Promise.all(
      r.to
        .filter((c) => c.capabilities.inboundPrompt && c.reply)
        .map(async (c) => {
          const attrs = { "connector.type": c.type }
          const span = this.tel.begin("oob.reply", {
            session: r.rootID,
            attrs,
          })
          const res = await traces.out(
            "reply",
            { session: r.rootID, agent: r.facts?.agent },
            () => this.safely(c, () => c.reply!(r.session, clean)),
            (v) => (v ? "sent" : "failed"),
          )
          this.tel.count(res ? "oob.replies" : "oob.reply.errors", attrs)
          span.end(
            {
              ok: res !== undefined,
              parts: res?.parts,
              chars: clean.length,
              documents: res?.documents,
            },
            res ? undefined : "send-failed",
          )
        }),
    )
  }

  private async onState(
    sessionID: string,
    state?: SessionState["state"],
    patch?: Patch,
  ) {
    if (this.host.root(sessionID) !== sessionID) return
    const r = await this.routed(sessionID)
    if (!r) return
    if (state === "working") {
      this.feeds.set(sessionID, { r })
      this.snapshot(r)
    }
    await this.track(r, state, patch)
  }

  private async onFinished(sessionID: string, failed: boolean) {
    if (this.host.root(sessionID) !== sessionID) return
    await this.report(sessionID, failed)
    const kind = failed ? "failed" : "finished"
    const r = await this.routed(sessionID, { kind })
    if (!r) return
    if (r.kept) return this.tellFailed(r)
    const final = this.joined(sessionID).trim()
    const born = this.createdAt.get(sessionID)
    if (failed && born !== undefined && this.now() - born < UNSTARTED_MS) {
      this.unstarted.add(sessionID)
      log("session_unstarted", { session: sessionID })
    }
    const st = await this.track(r, failed ? "failed" : "idle")
    await this.endTurn(sessionID, r, !failed)
    const duration =
      st.started === undefined
        ? undefined
        : formatDuration(this.now() - st.started)
    const f = this.fmt(kind, r.vars, r.facts)
    this.record(failed ? "failed" : "finished", r.session.name)
    if (failed) await this.tellFailed(r)
    await this.postTurnCard(r, failed, st.started, final)
    await this.dispatch(
      kind,
      r.to.filter((c) => c.notify?.[kind] ?? true),
      (c) => ({
        ...f,
        ...this.shape(c, r.session),
        ...this.card(c, kind, r.facts, () => ({
          kind,
          project: r.project,
          session: r.title,
          duration,
        })),
      }),
      { root: r.rootID },
    )
  }

  /** Under `sb` no channel runs here, so a failed turn goes to the core as a notice, with chat on or off. */
  private async tellFailed(r: Routed): Promise<void> {
    if (
      !this.outlet ||
      topicOptions(this.cfg.channels).notify?.failed === false ||
      this.barred(r) ||
      (await this.excluded(r.rootID))
    )
      return
    const f = this.fmt("failed", r.vars, r.facts)
    await this.outlet.notice(
      r.rootID,
      [f.title, f.message].filter(Boolean).join("\n"),
      this.silence("failed").silent,
    )
  }

  quietFor(kind: Kind): boolean {
    return this.silence(kind).silent === true
  }

  private quietNow(): boolean {
    return (
      this.nightActive() ||
      (this.cfg.quiet !== undefined && isQuiet(this.cfg.quiet, this.now()))
    )
  }

  /** Quiet hours: every push is silent unless its kind is on the break-through list. */
  private silence(kind: Kind): { silent?: boolean } {
    if (this.nightActive())
      return { silent: !(this.cfg.overnight.wake as string[]).includes(kind) }
    const q = this.cfg.quiet
    if (!q || !this.quietNow()) return {}
    return { silent: !(q.breakthrough as string[]).includes(kind) }
  }

  private record(k: "finished" | "failed", title: string) {
    this.tally[k]++
    if (this.cfg.digest || this.nightActive())
      this.digestLog.append({ k, at: this.now(), title })
  }

  /** The digest for the period since the last one, and whether it holds anything. */
  private digestBody(peek = false): string {
    const waiting = [
      ...this.store
        .list()
        .filter((p) => p.state === "pending")
        .map((p) => p.kind + ": " + redact(p.title, this.cfg.redact)),
      ...(this.stuckSource?.() ?? []).map(
        (s) =>
          "stuck: " +
          redact(s.label, this.cfg.redact) +
          " (" +
          s.pending +
          " waiting)",
      ),
    ]
    const night = this.night?.pending() ? this.night.report() : []
    if (night.length && !peek) void this.night?.done()
    return digestText({ records: this.digestLog.pending(), waiting, night })
  }

  /** The text of a digest, which says when its list of stuck sessions may miss some. */
  private digestNote(text: string): string {
    return this.stuckUnknown()
      ? (text ? text + "\n" : "") + STUCK_UNKNOWN
      : text
  }

  /** The digest as it would be sent now, without covering its period. */
  digestPreview(): { enabled: boolean; text: string } {
    return {
      enabled: this.cfg.digest !== undefined,
      text: this.digestNote(this.digestBody(true)),
    }
  }

  /** `/digest`: the text now, and the period counts as covered. */
  async digestNow(): Promise<Outcome> {
    if (!this.cfg.digest) return no("The digest is not enabled.")
    const body = this.digestBody()
    this.digestLog.append({ k: "digest", at: this.now() })
    return yes(
      this.digestNote(
        body ? "Digest\n" + body : "Nothing to report since the last digest.",
      ),
    )
  }

  /** A digest is on its way to the outlet. */
  private digesting = false

  /** Sends the day's digest once, when the clock passes `digest.at`. */
  async digestTick(): Promise<void> {
    const d = this.cfg.digest
    if (!d || this.digesting) return
    if (
      !digestDue({
        at: d.at,
        timezone: this.cfg.quiet?.timezone,
        last: this.digestLog.lastDigest(),
        now: this.now(),
      })
    )
      return
    const at = this.now()
    const night = this.night?.pending()
    const body = this.digestBody(true)
    const text = this.digestNote(body || "Nothing to report.")
    if (this.outlet && (body || d.empty)) {
      this.digesting = true
      const sent = await this.outlet.digest("Digest\n" + text)
      this.digesting = false
      // the next tick tries again
      if (!sent) return
    }
    if (night) void this.night?.done()
    this.digestLog.append({ k: "digest", at })
    if (!body && !d.empty) return
    await this.dispatch(
      "notice",
      this.active().filter((c) => c.capabilities.inboundPrompt),
      () => ({
        title: "Digest",
        message: text,
        tags: ["calendar"],
      }),
      {},
    )
  }

  /** Notes the working tree as a turn begins, to tell later what the turn changed. */
  private snapshot(r: Routed) {
    const dir = r.facts.directory
    if (!this.cfg.turnCard.enabled || !dir || !this.host.diff) return
    this.before.set(
      r.rootID,
      this.host
        .diff(dir)
        .then(stats)
        .catch(() => undefined),
    )
  }

  /** One card for a turn that changed files or ran long; the previous card loses its buttons. */
  private async postTurnCard(
    r: Routed,
    failed: boolean,
    started: number | undefined,
    final: string,
  ) {
    const cfg = this.cfg.turnCard
    const before = await this.before.get(r.rootID)
    this.before.delete(r.rootID)
    if (!cfg.enabled) return
    const dir = r.facts.directory
    const after = dir
      ? await this.host.diff?.(dir).catch(() => undefined)
      : undefined
    const d = delta(before, after)
    const barred = this.barred(r)
    const seconds = started === undefined ? 0 : (this.now() - started) / 1000
    if (
      !shouldCard({
        minSeconds: cfg.minSeconds,
        seconds,
        changed: d?.files.length,
      })
    )
      return
    const hide = this.cfg.chat.redact.mode === "title"
    const card: TurnCard = {
      failed,
      origin: this.origins.get(r.rootID),
      duration:
        started === undefined
          ? undefined
          : formatDuration(this.now() - started),
      changes:
        d && d.files.length > 0
          ? { files: d.files.length, added: d.added, removed: d.removed }
          : undefined,
      summary:
        final && !barred
          ? redact(lastParagraph(final, MAX_SUMMARY), this.cfg.chat.redact)
          : undefined,
      files: hide || barred ? [] : (d?.files ?? []).map(filterSecrets),
    }
    await Promise.all(
      r.to
        .filter((c) => c.capabilities.threads)
        .map(async (c) => {
          const k = r.rootID + "|" + c.id
          const prev = this.cards.get(k)
          if (prev) {
            clearTimeout(prev.timer)
            this.cards.delete(k)
            await this.safely(c, async () => c.unbutton?.(prev.ref))
          }
          const ref =
            c.capabilities.foldable && c.turnCard
              ? await this.safely(c, () =>
                  c.turnCard!(r.session, card, {
                    chat: this.chat.has(r.rootID),
                    busy: this.host.busy(r.rootID),
                    stuck: !!this.stuckOf(r.rootID),
                  }),
                )
              : await this.safely(c, () =>
                  c.send({
                    message: plain(card),
                    session: r.session,
                    priority: 2,
                  }),
                )
          if (!ref || !c.unbutton) return
          const timer = setTimeout(() => {
            this.cards.delete(k)
            void this.safely(c, async () => c.unbutton!(ref))
          }, this.cardTtlMs)
          timer.unref?.()
          this.cards.set(k, { ch: c, ref, timer })
        }),
    )
  }

  /** Where files go when no channel runs here (transport `sb`); it stands in for the session's channel. */
  private outlet?: Outlet

  onFiles(o: Outlet): void {
    this.outlet = o
  }

  /** The diff of a session's changes, as its card button sends it, through the file outlet. */
  async sendDiff(root: string): Promise<Outcome> {
    if (!this.outlet) return no("Could not send the diff.")
    return this.cardButton(this.outlet, root, "diff")
  }

  /** Draws the diff; a test replaces it to force a failure. */
  private drawer: typeof drawDiff = drawDiff

  /** A card button tapped in a chat under `sb`: what came of it is a file, or a line in the session's topic. */
  async cardCommand(root: string, what: CardCommand): Promise<void> {
    const out = this.outlet
    if (!out) throw new Refused("This button cannot answer in the chat.")
    // with chat off only Diff and Stop run, as in direct mode
    if ((what === "qa" || what === "update") && !this.chat.has(root))
      return void (await out.notice(root, "Chat is off for this session."))
    let said = false
    const r = await this.cardButton(out, root, what, {
      ...out,
      notice: async (session, text) => {
        said = true
        return out.notice(session, text)
      },
    })
    if (!said && !(what === "diff" && r.ok)) await out.notice(root, r.text)
  }

  /** Sends the text of a button as a new message of the session; it never answers an open question. */
  private async sendPrompt(
    root: string,
    text: string,
    delivery = this.delivery(root),
  ): Promise<Outcome> {
    if (!this.chat.has(root)) return no("Chat is off for this session.")
    const busy = this.host.busy(root)
    await this.actions.prompt(root, text, delivery)
    return {
      ...yes(`Sent: ${truncate(text, 60)}.`),
      sent: true,
      delivered: {
        how: busy ? (delivery === "steer" ? "steered" : "queued") : "sent",
      },
    }
  }

  /** A turn card's button: Diff, Continue, QA, Update or Stop. */
  private async cardButton(
    ch: Connector | Outlet,
    root: string,
    what: string,
    outlet = this.outlet,
  ): Promise<Outcome> {
    try {
      if (what === "stop")
        return (await this.actions.stop(root))
          ? yes("⏹ Stopped the running turn.")
          : no("Nothing is running.")
      if (what === "continue") return await this.sendPrompt(root, "continue")
      if (what === "qa" || what === "update") {
        const busy = this.host.busy(root)
        const r = await this.actions.run(what, root, {})
        if (!r.ok) return no(r.text)
        this.remote.add(root)
        return {
          ...yes(r.text),
          sent: true,
          delivered: { how: busy ? "steered" : "sent" },
        }
      }
      const changed = await this.actions.diffFiles(root)
      if (changed === undefined)
        return no("This OpenCode cannot read the changes from here.")
      if (!changed.some((f) => f.patch.trim() || f.additions || f.deletions))
        return no("No changes to show.")
      const r = await this.routed(root)
      if (!r) return no("Could not send the diff.")
      const denied = no("Blocked by chat.deny: the diff was not sent.")
      const mode = this.cfg.chat.redact
      let files: Awaited<ReturnType<typeof showable>>
      try {
        files = await showable(
          changed,
          this.cfg.diff.exclude,
          this.cfg.scrub && scrubClient(this.cfg.scrub),
          r.root?.directory,
        )
      } catch {
        log("diff_scrub_failed", { session: r.rootID })
        if (this.barred(r)) return denied
        const why = "The secret scrubber is unavailable: the diff was not sent."
        await outlet?.notice(r.rootID, why)
        return no(why)
      }
      const o = {
        exclude: this.cfg.diff.exclude,
        theme: this.cfg.diff.theme,
        name: (f: string) => redact(f, mode),
      }
      const out = outlet ?? (ch as Connector)
      let drawn: Awaited<ReturnType<typeof drawDiff>> | undefined
      if (out.photos && mode.mode !== "title")
        try {
          drawn = await this.drawer(files, o)
        } catch (err) {
          log("diff_draw_failed", {
            message: filterSecrets((err as Error).message),
          })
        }
      const total = files.reduce(
        (n, f) => ({ a: n.a + f.additions, d: n.d + f.deletions }),
        { a: 0, d: 0 },
      )
      const head = `📄 Diff · ${files.length} file${files.length === 1 ? "" : "s"} +${total.a} -${total.d}`
      let photos: boolean | undefined = true
      // asked again before each send: scrubbing, drawing and uploading take time
      if (this.barred(r)) return denied
      if (drawn?.images.length)
        photos = await this.safely(out, async () =>
          out.photos?.(
            r.session,
            drawn.images,
            drawn.omitted
              ? `${head}\n${drawn.omitted} more lines are only in the patch.`
              : head,
          ),
        )
      const patch =
        mode.mode === "title"
          ? redact(files.map((f) => f.patch).join("\n"), mode)
          : buildPatch(files, o)
      const caption =
        out.photos && !drawn && mode.mode !== "title"
          ? truncate(
              `${head}, images unavailable: ${fileList(files, o).join(", ")}`,
              900,
            )
          : drawn
            ? "📄 Patch"
            : head
      if (this.barred(r)) return denied
      const sent = await this.safely(out, async () =>
        out.document?.(r.session, "changes.patch", patch, caption),
      )
      if ((!sent || !photos) && !this.barred(r))
        await outlet?.notice(r.rootID, "The diff was not sent in full.")
      return sent ? yes("Diff sent.") : no("Could not send the diff.")
    } catch (err) {
      if (err instanceof Refused) return no(err.message)
      throw err
    }
  }

  /** A prompt was answered or cancelled in OpenCode. */
  private async closed(requestID: string, note: string, choice?: string) {
    for (const u of this.unsent.values()) u.asks.delete(requestID)
    const p = this.store.byRequest(requestID)
    if (!p || p.state !== "pending") return
    const cancelled = note === "Cancelled"
    this.store.update(p.id, {
      state: cancelled ? "cancelled" : "answered",
      answeredBy: "tui",
      answeredAt: this.now(),
    })
    this.pendingGauge()
    if (!cancelled) this.answered(p, "tui")
    await this.markAnswered(p, {
      outcome: cancelled ? "cancelled" : "answered",
      via: "TUI",
      answer: choice
        ? truncate(redact(choice, this.cfg.redact), 200)
        : undefined,
    })
  }

  /**
   * A prompt the bridge did not send reached a top-level session. It is the person at the Mac only
   * when a TUI is attached and has viewed the session; a script or an agent prompts unviewed ones.
   */
  private async typedAtMac(root: string): Promise<void> {
    const info = await this.host.session(root).catch(() => undefined)
    const typed = this.router.attached() && info?.viewed !== false
    this.router.input(typed ? "tui" : "agent")
  }

  /** Who a prompt says it is from, and whether the host was seen sending it. */
  private async senderOf(
    claim: Claim,
    root: string,
    text: string,
  ): Promise<Sender> {
    if (!("sessionID" in claim)) return { ...claim, proven: false }
    const proven = this.host.agentSent?.(claim.sessionID, root, text) ?? false
    const from = await this.host.session(claim.sessionID).catch(() => undefined)
    // what `chat.deny` holds back includes the title, which may tell what the session is about
    const title = this.withheld(from) ? "private session" : from?.title
    return agentSession(title, from !== undefined, proven)
  }

  /** A prompt entered a session: one this bridge did not send is shown in the topic, with its sender. */
  private async onUserPrompt(
    d: Extract<BridgeEvent, { type: "session.inbox.enqueued" }>["data"],
  ) {
    const root = this.host.root(d.sessionID)
    if (d.inboxID) {
      if (this.seenInbox.has(d.inboxID)) return
      this.seenInbox.add(d.inboxID)
      if (this.seenInbox.size > 500)
        this.seenInbox.delete(this.seenInbox.values().next().value!)
    }
    if (root !== d.sessionID) return this.router.input("agent")
    const text = d.item?.payload?.text ?? ""
    const claim = claimOf(d.item?.payload?.metadata)
    const list = this.sentPrompts.get(root) ?? []
    // this bridge names no sender, so a prompt that does is another's, even with the same words
    const at = claim
      ? -1
      : list.findIndex(
          (s) => s.text === text && this.now() - s.at < SENT_TTL_MS,
        )
    if (at >= 0) {
      list.splice(at, 1)
      this.origins.set(root, "telegram")
      return
    }
    const sender = claim && (await this.senderOf(claim, root, text))
    if (sender) {
      this.origins.delete(root)
      this.router.input("agent")
    } else {
      this.origins.set(root, "mac")
      await this.typedAtMac(root)
    }
    if (!text.trim() || this.cfg.chat.mirror === "remote-only") return
    const message = promptLine(
      sender,
      truncate(redact(text, this.cfg.chat.redact), MAX_MAC_PROMPT),
    )
    await this.sessionNotice(root, message, { silent: true, prompt: true })
  }

  /** Counts an answer and how long the prompt waited for it. */
  private answered(p: Pending, by: "phone" | "tui", ch?: Connector) {
    if (by === "phone") this.tally.answered++
    const attrs = { answered_by: by, "connector.type": ch?.type }
    this.tel.count("oob.answers", attrs)
    this.tel.record("oob.answer.latency_ms", attrs, this.now() - p.askedAt)
  }

  /** Marks the prompt's message on every connector that carries it. */
  private async markAnswered(
    p: Pending,
    o: {
      outcome: "answered" | "cancelled" | "withdrawn"
      via: string
      answer?: string
      reconciled?: boolean
    },
  ) {
    const note =
      o.outcome === "withdrawn"
        ? "Withdrawn: the session stopped asking"
        : o.outcome === "cancelled"
          ? "Cancelled"
          : o.reconciled
            ? "Already answered at the Mac"
            : o.via === "TUI"
              ? "Answered in the TUI"
              : `Answered from ${o.via}: ${o.answer}`
    if (p.kind === "permission" && this.cfg.permissions.notify === "digest")
      this.permDigestTouch(p.rootSessionID)
    const f = this.fmt("closed", { id: p.id, title: p.title, note })
    const time = clock(this.now())
    const quote = redact(
      (p.questions ?? []).map((q) => q.text).join(" / ") || p.title,
      this.cfg.redact,
    )
    await this.dispatch(
      "closed",
      this.active(),
      (ch) => ({
        ...f,
        ...this.card(ch, "closed", undefined, () => ({
          kind: "closed",
          outcome: o.outcome,
          answer: o.answer,
          via: o.via,
          reconciled: o.reconciled,
          origin:
            o.via === "TUI"
              ? "mac"
              : o.via === "api"
                ? "app"
                : this.channels.find((c) => c.id === o.via)?.type === "telegram"
                  ? "telegram"
                  : undefined,
          time,
          quote,
        })),
      }),
      {
        root: p.rootSessionID,
        pending: p.id,
        refs: p.refs ?? {},
        session: { id: p.rootSessionID, name: p.title },
      },
    )
    // However the question closed (phone, TUI, reconciled), what waited behind it goes now.
    if (
      p.kind === "question" &&
      !this.openPromptList(p.rootSessionID).some((x) => x.kind === "question")
    )
      await this.releaseHeld(p.rootSessionID, o.outcome === "answered")
  }

  private fmt(kind: Kind, vars: Vars, facts?: SessionFacts) {
    return format(kind, vars, this.cfg.messages, this.cfg.profiles, facts)
  }

  private async onInbound(
    ch: Connector,
    m: Inbound,
  ): Promise<Outcome | undefined> {
    const kind = this.inboundKind(ch, m)
    this.router.input("telegram")
    const span = this.tel.begin("oob.inbound", {
      attrs: { kind, "connector.type": ch.type },
    })
    const info: { outcome: string; pending?: Pending; root?: string } = {
      outcome: "ignored",
    }
    try {
      const out = await this.apply(ch, m, info)
      // A connector answers its own commands.
      if (out && !out.ok && !out.retry && !m.inline && m.kind !== "command") {
        const f = this.fmt("notice", { text: out.text })
        await this.dispatch(
          "notice",
          [ch],
          () => ({
            ...f,
            ...this.card(ch, "notice", undefined, () => ({
              kind: "notice",
              text: out.text,
            })),
            // A notice about a session's chat belongs in its topic.
            ...(info.root && ch.capabilities.threads
              ? { session: { id: info.root, name: info.root } }
              : {}),
          }),
          {
            root: info.pending?.rootSessionID,
            pending: info.pending?.id,
          },
        )
      }
      if (kind === "prompt")
        this.tel.count("oob.prompts", {
          "connector.type": ch.type,
          outcome: info.outcome,
        })
      if (
        kind !== "command" &&
        !["applied", "ignored", "sent", "queued", "steered"].includes(
          info.outcome,
        )
      )
        this.tel.count("oob.inbound.rejected", {
          "connector.type": ch.type,
          reason: info.outcome,
        })
      span.setSession(info.pending?.rootSessionID ?? info.root)
      span.end(
        { outcome: info.outcome, "pending.id": info.pending?.id },
        out && !out.ok ? info.outcome : undefined,
      )
      log("inbound", {
        connector: ch.id,
        kind,
        id: m.id,
        outcome: info.outcome,
        session: info.pending?.rootSessionID ?? info.root,
        ok: out?.ok,
      })
      return out
    } catch (err) {
      log("inbound_error", { message: (err as Error).message })
      span.end({ outcome: "error" }, "error")
      return undefined
    }
  }

  /** A reply that answers no question we track is text for the session. */
  private inboundKind(ch: Connector, m: Inbound): Inbound["kind"] {
    return m.kind === "answer" &&
      !m.pendingId &&
      m.replyTo &&
      m.sessionKey &&
      ch.capabilities.inboundPrompt &&
      !this.store.byRef(ch.id, m.replyTo)
      ? "prompt"
      : m.kind
  }

  /** Rate-limited: a session hears the same hint once an hour. */
  private hint(root: string, text: string): Outcome | undefined {
    const last = this.hinted.get(root)
    if (last !== undefined && this.now() - last < HINT_EVERY_MS)
      return undefined
    this.hinted.set(root, this.now())
    return no(text)
  }

  /** Text from a connector for a session. */
  private async prompt(
    ch: Connector,
    m: Inbound,
    info: { outcome: string; root?: string },
  ): Promise<Outcome | undefined> {
    const root = m.sessionKey
    let text = m.text.trim()
    // "!text" is always steered into the running turn.
    const bang = text.startsWith("!")
    if (bang) text = text.slice(1).trim()
    if (
      !ch.capabilities.inboundPrompt ||
      !root ||
      (!text && !m.files?.length) ||
      this.host.root(root) !== root
    ) {
      log("inbound_ignored", { connector: ch.id, kind: m.kind })
      return undefined
    }
    // A file with no caption still needs some text for the prompt.
    if (!text) text = `Attached: ${m.files!.map((f) => f.name).join(", ")}`
    info.root = root
    if (!this.chat.has(root)) {
      info.outcome = "off"
      return this.hint(
        root,
        "Chat is off for this session: run /oob chat on in the TUI.",
      )
    }
    const facts = await this.host.session(root)
    if (this.denied(facts)) {
      info.outcome = "denied"
      return this.hint(root, "Chat is blocked for this session by chat.deny.")
    }
    // A session that waits on a question does not take a message behind it: keep it and ask.
    const open = () =>
      this.openPromptList(root).filter((p) => p.kind === "question")
    let asking = open()
    // Ask OpenCode before holding: a question answered at the Mac while the bridge was away is not open.
    if (asking.length && !bang && (await this.reconcile(root, 0)))
      asking = open()
    if (asking.length && !bang) {
      info.outcome = "held"
      return this.commands.hold(root, { text, files: m.files }, asking.length)
    }
    const busy = this.host.busy(root)
    // "!" always steers. The configured default steers only a running turn;
    // an idle session takes the plain path.
    const delivery: Delivery =
      bang || (busy && this.delivery(root) === "steer") ? "steer" : "queue"
    const holding =
      busy && delivery === "queue" && this.cfg.chat.queueSteerSeconds > 0
    try {
      if (holding) this.hold(ch, root, { text, files: m.files })
      else await this.actions.prompt(root, text, delivery, m.files)
    } catch (err) {
      log("prompt_error", { message: (err as Error).message })
      info.outcome = "failed"
      return {
        ...no(
          "Could not send that to the session: " +
            truncate((err as Error).message || "unknown error", 120),
        ),
        retry: ch.capabilities.retriesInbound,
      }
    }
    this.remote.add(root)
    const where = `${facts?.agent ?? "agent"} · ${facts?.directory ? basename(facts.directory) : "opencode"}`
    info.outcome = !busy ? "sent" : delivery === "steer" ? "steered" : "queued"
    return {
      ok: true,
      sent: true,
      delivered: {
        agent: facts?.agent,
        how: info.outcome as "sent" | "queued" | "steered",
      },
      text: !busy
        ? `→ sent to ${where}`
        : delivery === "steer"
          ? `⚡ steered in · ${where}`
          : `→ queued for ${where} (busy${holding ? `, steered in after ${this.cfg.chat.queueSteerSeconds}s if still waiting` : ""})`,
    }
  }

  /** Keeps a message for a busy session; `release` sends it. */
  private hold(
    ch: Connector,
    root: string,
    item: { text: string; files?: InboundFile[] },
  ): void {
    const h = this.held.get(root)
    if (h) return void h.items.push(item)
    const timer = setTimeout(
      () => void this.release(root, "steer"),
      this.cfg.chat.queueSteerSeconds * 1000,
    )
    ;(timer as { unref?: () => void }).unref?.()
    this.held.set(root, { ch, at: this.now(), timer, items: [item] })
  }

  /**
   * Sends what waits for a session, in order: steered into the running turn when
   * the time is up, or as normal prompts when the session has become free.
   */
  private async release(root: string, why: "free" | "steer"): Promise<void> {
    const h = this.held.get(root)
    if (!h) return
    clearTimeout(h.timer)
    this.held.delete(root)
    const waited = Math.round((this.now() - h.at) / 1000)
    const steer = why === "steer" && this.host.busy(root)
    try {
      for (const it of h.items)
        await this.actions.prompt(
          root,
          it.text,
          steer ? "steer" : "queue",
          it.files,
        )
    } catch (err) {
      log("held_send_error", {
        session: root,
        message: (err as Error).message,
      })
      return void (await this.tell(
        h.ch,
        root,
        "⚠ Could not send your waiting message: " +
          truncate((err as Error).message || "unknown error", 120),
      ))
    }
    const outcome = steer ? "steered" : "free"
    log("held_released", {
      session: root,
      outcome,
      count: h.items.length,
      waited_s: waited,
    })
    this.tel.count("oob.held.released", {
      "connector.type": h.ch.type,
      outcome,
    })
    if (steer) await this.tell(h.ch, root, `→ steered in after ${waited}s`)
  }

  /** A short notice in the session's thread. */
  private async tell(ch: Connector, root: string, text: string): Promise<void> {
    const f = this.fmt("notice", { text })
    await this.dispatch(
      "notice",
      [ch],
      () => ({
        ...f,
        ...this.card(ch, "notice", undefined, () => ({ kind: "notice", text })),
        ...(ch.capabilities.threads
          ? { session: { id: root, name: root } }
          : {}),
      }),
      { root },
    )
  }

  /** A connector's own button. The only one is turning chat off: chat is never switched on from a chat. */
  private async control(
    ch: Connector,
    m: Inbound,
    info: { outcome: string; root?: string },
  ): Promise<Outcome | undefined> {
    const root = m.sessionKey
    if (!ch.capabilities.inboundPrompt || !root) return undefined
    if (m.text === "button") {
      info.root = root
      info.outcome = "applied"
      return this.button(ch, m, root, m.button ?? "", info)
    }
    if (m.text === "resume") {
      info.root = root
      info.outcome = "applied"
      return this.resume(root, "button")
    }
    if (
      m.text === "diff" ||
      m.text === "continue" ||
      m.text === "stop" ||
      m.text === "qa" ||
      m.text === "update"
    ) {
      info.root = root
      info.outcome = "applied"
      return this.within(this.cardButton(ch, root, m.text))
    }
    if (m.text !== "chat off") return undefined
    info.root = root
    info.outcome = "applied"
    return this.setChat(root, false)
  }

  /** A button of the settings: looked up and checked again, then run as what it stands for. */
  private async button(
    ch: Connector,
    m: Inbound,
    root: string,
    ref: string,
    info: { outcome: string; root?: string },
    /** The answer, when the action asks first: `yes`, or the place of the choice. */
    picked?: string,
  ): Promise<Outcome> {
    const e = lookup(this.buttons, ref)
    const why = e
      ? unmet(e, {
          chat: this.chat.has(root),
          busy: this.host.busy(root),
          stuck: !!this.stuckOf(root),
        })
      : STALE
    if (!e || why) {
      info.outcome = "invalid"
      return { ...no(why ?? STALE), stale: true }
    }
    const a = e.action
    if (asks(a) && picked === undefined)
      return this.commands.askFirst(root, e, info)
    const ask = "ask" in a ? a.ask : undefined
    const value = ask?.choices[Number(picked)]?.value
    const command = (name: string, args = "") =>
      this.commands.run(
        ch,
        { ...m, kind: "command", sessionKey: root, command: { name, args } },
        info,
      )
    if (a.type === "open") return no("This button opens a link.")
    if (a.type === "prompt")
      return this.within(this.sendPrompt(root, (value ?? a.text)!, a.delivery))
    if (a.type === "command") {
      const args = value ?? a.args
      return sends(a) && !args
        ? this.within(this.cardButton(ch, root, a.command))
        : ((await command(a.command, args)) ?? no("Nothing was sent."))
    }
    if (a.control === "interrupt")
      return (await command("interrupt")) ?? no("Nothing was sent.")
    if (a.control === "stop_chat") return this.setChat(root, false)
    return this.within(this.cardButton(ch, root, a.control))
  }

  /** How long a card button's work may take before the tap is reported as unanswered. */
  cardDeadlineMs = 12_000

  /** The work of a card button, or a failed outcome when it throws or the host does not answer in time. */
  private async within(work: Promise<Outcome>): Promise<Outcome> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<Outcome>((resolve) => {
      timer = setTimeout(
        () =>
          resolve(
            no(
              `No answer from OpenCode in ${Math.round(this.cardDeadlineMs / 1000)} s. It may still arrive.`,
            ),
          ),
        this.cardDeadlineMs,
      )
      timer.unref?.()
    })
    try {
      return await Promise.race([
        work.catch((err: Error) =>
          no(truncate(filterSecrets(err.message || "unknown error"), 160)),
        ),
        late,
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Wakes a session and answers at once; whether it started is watched and
   * reported afterwards, on the alert when there is one.
   */
  async resume(
    root: string,
    source: "button" | "command" | "sidebar" | "overnight" = "command",
  ): Promise<Outcome> {
    const where = "Open it at the Mac to resume it."
    if (!this.host.resume)
      return no("This OpenCode cannot resume a session from here. " + where)
    const alert = this.alerts.get(root)
    if (source === "button" && alert?.used)
      return no("That alert was already used. Send /resume to try again.")
    const before = this.waitingSource?.(root)
    // The wake is a turn of its own: without a message known to wait, a finished session would work again.
    if (!before && this.stuckUnknown())
      return no(
        STUCK_UNKNOWN +
          " Nothing was sent. A message to this session wakes it.",
      )
    if (before === 0 && !this.host.busy(root))
      return no(
        "Nothing is waiting on this session, so there is nothing to wake.",
      )
    const at = Date.now()
    if (alert) alert.used = true
    try {
      await this.actions.wake(root)
    } catch (err) {
      if (alert) alert.used = false
      log("resume", { session: root, source, outcome: "refused", at })
      log("resume_error", { message: (err as Error).message })
      return no("Could not resume it. " + where)
    }
    void this.watchResume(root, source, before, at)
    return {
      ok: true,
      text: "▶ Waking it. I will say whether it started.",
    }
  }

  /** Watches a woken session and reports what happened: working, drained or no_effect. */
  private async watchResume(
    root: string,
    source: string,
    before: number | undefined,
    at: number,
  ): Promise<void> {
    const ac = new AbortController()
    this.watchers.add(ac)
    let outcome: "working" | "drained" | "no_effect" = "no_effect"
    try {
      while (!ac.signal.aborted && Date.now() - at < this.resumeWatchMs) {
        if (this.host.busy(root)) {
          outcome = "working"
          break
        }
        if (before && this.waitingSource?.(root) === 0) {
          outcome = "drained"
          break
        }
        await sleep(this.resumePollMs, ac.signal)
      }
      if (ac.signal.aborted) return
    } finally {
      this.watchers.delete(ac)
    }
    log("resume", { session: root, source, outcome, at })
    this.resumeListener?.(root, outcome)
    const text = {
      working: "▶ Resumed: the session is working again.",
      drained: "▶ Resumed: the session took its waiting messages.",
      no_effect:
        "▶ The wake was accepted but nothing changed in " +
        Math.round(this.resumeWatchMs / 1000) +
        " seconds. Open the session at the Mac.",
    }[outcome]
    await this.tellAlert(root, text)
  }

  /**
   * A notice to the session's channels. When none of them took it, it goes out
   * through the outlet, with chat on only. Undefined when it had nowhere to go,
   * or when `chat.deny` blocks the session.
   */
  private async sessionNotice(
    root: string,
    text: string,
    o: {
      silent?: boolean
      refs?: Record<string, string>
      action?: (ch: Connector) => Push["action"]
      /** The text where there are no buttons to name. */
      typed?: string
      /** The outlet shows `text` with a button that wakes the session. */
      wakes?: boolean
      /** The operator's own prompt: the bare text, only to channels that take prompts. */
      prompt?: boolean
    } = {},
  ): Promise<{ refs: Record<string, string>; sent: boolean } | undefined> {
    const routed = await this.routed(root)
    const r = routed && !this.barred(routed) ? routed : undefined
    const to =
      r?.to.filter((c) => !o.prompt || c.capabilities.inboundPrompt) ?? []
    const f = this.fmt("notice", { text })
    const { refs, ok } =
      r && to.length > 0
        ? await this.dispatch(
            "notice",
            to,
            (ch) =>
              o.prompt
                ? { message: text, ...this.shape(ch, r.session) }
                : {
                    ...f,
                    ...this.shape(ch, r.session),
                    ...this.card(ch, "notice", r.facts, () => ({
                      kind: "notice",
                      text,
                    })),
                    action: o.action?.(ch),
                  },
            { root, silent: o.silent, refs: o.refs, session: r.session },
          )
        : { refs: {}, ok: {} }
    if (Object.values(ok).some(Boolean)) return { refs, sent: true }
    // The core alone decides away; only an excluded session stays silent.
    const sent =
      this.outlet !== undefined &&
      this.chat.has(root) &&
      !(await this.excluded(root)) &&
      // chat may have been turned off meanwhile
      this.chat.has(root) &&
      (await this.outlet[o.wakes ? "alert" : "notice"](
        root,
        o.wakes ? text : (o.typed ?? text),
        isSilent({
          priority: f.priority,
          ...this.silence("notice"),
          // with `refs` a channel edits its message, which never makes a sound
          ...(o.refs ? { silent: true } : {}),
          ...(o.silent === undefined ? {} : { silent: o.silent }),
        }),
      ))
    return r || sent ? { refs, sent } : undefined
  }

  /** Rewrites the session's alert without its button; a notice when there is no alert. */
  private async tellAlert(root: string, text: string): Promise<void> {
    await this.sessionNotice(root, text, { refs: this.alerts.get(root)?.refs })
  }

  /** The session woke by some other route: its alert says so and loses its button. */
  async alertGone(root: string): Promise<void> {
    const alert = this.alerts.get(root)
    if (!alert?.sent || alert.used) return
    alert.used = true
    await this.tellAlert(
      root,
      "▶ This session resumed on its own. Nothing to do.",
    )
  }

  /**
   * A message has waited on a session that is not working on it. Told to the
   * session's channels, with a button that wakes it where the channel has buttons.
   */
  async stalled(
    root: string,
    o: { pending: number; minutes: number },
  ): Promise<boolean> {
    const text = (resume: string) =>
      (o.pending === 1 ? "A message" : o.pending + " messages") +
      " to this session " +
      (o.pending === 1 ? "has" : "have") +
      " waited " +
      o.minutes +
      " min and it is not working on " +
      (o.pending === 1 ? "it" : "them") +
      `. ${resume} wakes it, or open it at the Mac.`
    const out = await this.sessionNotice(root, text("Resume"), {
      typed: text("/resume"),
      wakes: !!this.host.resume,
      action: (ch) =>
        ch.capabilities.buttons && this.host.resume
          ? { label: "▶ Resume", control: "resume" }
          : undefined,
    })
    if (!out) return false
    const old = this.alerts.get(root)
    if (old && !old.used)
      for (const ch of this.active())
        if (old.refs[ch.id]) await ch.unbutton?.(old.refs[ch.id])
    this.alerts.set(root, { ...out, used: false })
    return out.sent
  }

  /** Top-level sessions shown to a channel, newest first, with what was last shown. */
  known(): Array<{ id: string; state?: SessionState }> {
    const ids = new Set<string>([...this.lastStates.keys(), ...this.chat])
    return [...ids]
      .map((id) => ({ id, state: this.lastStates.get(id) }))
      .sort((a, b) => (b.state?.at ?? 0) - (a.state?.at ?? 0))
  }

  private async apply(
    ch: Connector,
    m: Inbound,
    info: { outcome: string; pending?: Pending; root?: string },
  ): Promise<Outcome | undefined> {
    if (m.kind === "command") return this.commands.run(ch, m, info)
    if (m.kind === "control") return this.control(ch, m, info)
    if (m.kind === "prompt") return this.prompt(ch, m, info)
    if (m.kind !== "answer") {
      log("inbound_ignored", { connector: ch.id, kind: m.kind })
      return undefined
    }
    let id: string
    let reply: Reply
    if (m.pendingId) {
      id = m.pendingId
      reply =
        m.choice !== undefined
          ? { id, choice: m.choice }
          : { id, text: m.text, literal: m.literal }
    } else if (m.replyTo) {
      // A reply to the message itself; one that answers nothing we track is not ours.
      const target = this.store.byRef(ch.id, m.replyTo)
      if (!target)
        return m.sessionKey && ch.capabilities.inboundPrompt
          ? this.prompt(ch, m, info)
          : undefined
      id = target.id
      reply = { id, text: m.text }
    } else return undefined
    const p = this.store.get(id)
    info.pending = p
    if (!p || this.now() - p.askedAt > EXPIRY_MS) {
      info.outcome = "expired"
      return no(`#${id}: unknown or expired id, not applied.`)
    }
    if (p.state !== "pending") {
      // A reply older than the answer is a replay after reconnect, not a second answer.
      if (m.id === p.replyID) return undefined
      if (
        p.answeredAt !== undefined &&
        m.time < Math.floor(p.answeredAt / 1000)
      )
        return undefined
      info.outcome = "duplicate"
      return no(`#${p.id}: already answered, not applied.`)
    }
    if (p.kind === "permission") {
      if (m.decision) {
        const done = await this.decide(
          p,
          m.decision,
          { id: ch.id, replyID: m.id },
          ch,
          m.userId,
        )
        info.outcome = done.outcome
        return done.out
      }
      info.outcome = "permission-refused"
      return no(
        `#${p.id}: ${this.permissionChoices().length ? "use the buttons on the message" : "permissions can only be answered in the OpenCode TUI"}.`,
      )
    }
    const answer = resolveAnswer(p.questions ?? [], reply)
    if (!answer) {
      info.outcome = "unreadable"
      log("form_reply_failed", { id: p.id, via: ch.id, reason: "unreadable" })
      return no(
        `#${p.id}: could not read that answer. ${ch.hint(p.id, p.questions ?? [])}`,
      )
    }
    const done = await this.commit(p, answer, { id: ch.id, replyID: m.id }, ch)
    info.outcome = done.outcome
    return done.out
  }

  /**
   * Applies an answer to a prompt: claimed before the await, so the first
   * answer wins, from either side.
   */
  private async commit(
    p: Pending,
    answer: Answer,
    via: { id: string; replyID?: string },
    ch?: Connector,
  ): Promise<{ out: Outcome; outcome: "applied" | "failed" | "refused" }> {
    const refusal = this.notShown(p.id, via.id)
    if (refusal) return { outcome: "refused", out: refusal }
    this.store.update(p.id, {
      state: "answered",
      answeredBy: "phone",
      answeredVia: via.id,
      answeredAt: this.now(),
      replyID: via.replyID,
    })
    this.pendingGauge()
    try {
      await this.actions.answerForm(p.sessionID, p.requestID, answer)
    } catch (err) {
      log("reply_error", { id: p.id, message: (err as Error).message })
      const gone = /not found/i.test((err as Error).message)
      log("form_reply_failed", {
        id: p.id,
        via: via.id,
        reason: gone ? "not-found" : "error",
      })
      if (gone) {
        // OpenCode no longer has it, and nothing says it was answered.
        await this.settleStale(this.store.get(p.id)!, "withdrawn")
        return {
          outcome: "failed",
          out: no(`#${p.id}: the session no longer asks this.`),
        }
      }
      this.store.update(p.id, { state: "failed" })
      this.pendingGauge()
      return {
        outcome: "failed",
        out: no(`#${p.id}: not applied (already answered or expired).`),
      }
    }
    log("form_reply_ok", {
      id: p.id,
      via: via.id,
      fields: Object.keys(answer).length,
    })
    const given = redact(
      Object.values(answer).flat().join(" | "),
      this.cfg.redact,
    )
    this.answered(p, "phone", ch)
    await this.markAnswered(p, {
      outcome: "answered",
      via: via.id,
      answer:
        via.id === "api"
          ? truncate(
              redact(
                Object.values(answer)
                  .flat()
                  .map((a) => a.replace(/\s*\(recommended\)\s*/i, " ").trim())
                  .join(" · "),
                this.cfg.redact,
              ),
              120,
            )
          : given,
    })
    return { outcome: "applied", out: { ok: true, text: `Answered: ${given}` } }
  }

  /** What a channel may answer to a permission, by `permissions.remote`. */
  private permissionChoices(): Array<"once" | "always" | "reject"> {
    if (!this.host.replyPermission) return []
    const m = this.cfg.permissions.remote
    return m === "off"
      ? []
      : m === "once"
        ? ["once", "reject"]
        : ["once", "always", "reject"]
  }

  /** Sets the rule that decides what a phone answer to a permission needs (approvals levels). */
  setPermissionGate(g: Bridge["permissionGate"]): void {
    this.permissionGate = g
  }

  /** Answers a permission from a channel when the policy allows it; the first answer wins. */
  private async decide(
    p: Pending,
    decision: "once" | "always" | "reject",
    via: { id: string; replyID?: string },
    ch?: Connector,
    userId?: string,
    gated = false,
  ): Promise<{ out: Outcome; outcome: "applied" | "failed" | "refused" }> {
    if (!this.permissionChoices().includes(decision))
      return {
        outcome: "refused",
        out: no(
          `#${p.id}: ${decision === "always" ? "Always needs permissions.remote: all" : "permissions can only be answered in the OpenCode TUI"}.`,
        ),
      }
    if (decision !== "reject") {
      const refusal = this.notShown(p.id, via.id, decision)
      if (refusal) return { outcome: "refused", out: refusal }
    }
    const gate =
      gated || !this.permissionGate
        ? ({ kind: "allow" } as const)
        : this.permissionGate({
            action: p.action,
            decision,
            channel: ch,
            userId,
          })
    if (gate.kind === "refuse")
      return { outcome: "refused", out: no(`#${p.id}: ${gate.text}`) }
    if (gate.kind === "code") {
      // The poll loop waits for this call: the code is typed in a later update, so the wait runs on its own.
      void gate.wait.then(async (r) => {
        if (r === "approved" && this.store.get(p.id)?.state === "pending")
          await this.decide(p, decision, via, ch, userId, true)
        else if (ch)
          await ch.send({
            message: `#${p.id}: ${r === "approved" ? "already answered" : "no valid code, not applied. Tap the button again to retry"}.`,
            silent: true,
          })
      })
      return {
        outcome: "applied",
        out: { ok: true, text: "Type the 6-digit code in the chat." },
      }
    }
    this.store.update(p.id, {
      state: "answered",
      answeredBy: "phone",
      answeredVia: via.id,
      answeredAt: this.now(),
      replyID: via.replyID,
    })
    this.pendingGauge()
    try {
      await this.actions.replyPermission(p.sessionID, p.requestID, decision)
    } catch (err) {
      log("reply_error", { id: p.id, message: (err as Error).message })
      this.store.update(p.id, { state: "failed" })
      this.pendingGauge()
      return {
        outcome: "failed",
        out: no(`#${p.id}: not applied (already answered or expired).`),
      }
    }
    const given = {
      once: "Allowed once",
      always: "Allowed always",
      reject: "Denied",
    }[decision]
    log("permission_answered", {
      session: p.rootSessionID,
      action: p.action,
      decision,
      channel: via.id,
      at: new Date(this.now()).toISOString(),
    })
    this.answered(p, "phone", ch)
    await this.markAnswered(p, {
      outcome: "answered",
      via: via.id,
      answer: given,
    })
    return { outcome: "applied", out: { ok: true, text: given } }
  }

  async answerPermissionFromClient(
    id: string,
    decision: "once" | "always" | "reject",
  ): Promise<Result> {
    const p = this.store.get(id)
    if (!p || this.now() - p.askedAt > EXPIRY_MS)
      return no(`#${id}: unknown or expired id, not applied.`)
    if (p.state !== "pending")
      return no(`#${p.id}: already answered, not applied.`)
    if (p.kind !== "permission")
      return no(`#${p.id}: that is a question, not a permission.`)
    return (await this.decide(p, decision, { id: "api" })).out
  }

  /** An answer from a client other than a chat: the same rules, the same single winner. */
  async answerFromClient(
    id: string,
    a: { choice?: number; text?: string; answers?: unknown },
  ): Promise<Result> {
    const p = this.store.get(id)
    if (!p || this.now() - p.askedAt > EXPIRY_MS)
      return no(`#${id}: unknown or expired id, not applied.`)
    if (p.state !== "pending")
      return no(`#${p.id}: already answered, not applied.`)
    if (p.kind === "permission")
      return no(
        `#${p.id}: permissions can only be answered in the OpenCode TUI.`,
      )
    const answer =
      a.answers !== undefined
        ? checkAnswers(p.questions ?? [], a.answers)
        : resolveAnswer(
            p.questions ?? [],
            a.choice !== undefined
              ? { id, choice: a.choice }
              : { id, text: a.text ?? "" },
          )
    if (!answer) return no(`#${p.id}: could not read that answer.`)
    return (await this.commit(p, answer, { id: "api" })).out
  }
}
