import { randomUUID } from "node:crypto"
import { join } from "node:path"

import {
  questionBody,
  toQuestions,
  type Bridge,
  type BridgeEvent,
  type CardCommand,
  type FormField,
  type Outlet,
  type Questions,
  type InputSeen,
  type StatusReport,
  type TurnReport,
} from "./bridge.ts"
import type { Config } from "./config.ts"
import type { Kind } from "./messages.ts"
import { filterSecrets, redact, type Redact } from "./filter.ts"
import { renderStatus } from "./connectors/telegram-render.ts"
import {
  OPEN_MARK,
  RENAME_GAP_MS,
  REOPEN_DWELL_MS,
  marked,
  type TelegramConfig,
} from "./connectors/telegram.ts"
import { Refused, type Actions } from "./core/actions.ts"
import { resolveAnswer, type Answer, type Question } from "./inbound.ts"
import type {
  CloseResult,
  Connector,
  Inbound,
  NotClosed,
  Outcome,
} from "./connectors/types.ts"
import {
  HIDES,
  MASKED,
  hides,
  permissionShown,
  visible,
} from "./permission-shown.ts"
import { appliedLog } from "./sbapplied.ts"
import { SESSIONLESS, sbChat } from "./sbchat.ts"
import { sbFiles } from "./sbfiles.ts"
import { takeFiles, type SbFileRef, type SbInbound } from "./sbinbound.ts"
import { openStore, topicsBefore } from "./sbopen.ts"
import type { Look } from "./topiclook.ts"
import { traces } from "./trace.ts"
import { led } from "./subcards.ts"
import { sleep, truncate } from "./util.ts"

/** How long a topic is remembered after its last card. */
const TOPIC_AGE_MS = 30 * 24 * 3_600_000

type Remote = Config["permissions"]["remote"]
type Choice = "once" | "always" | "reject"
type Log = (event: string, fields?: Record<string, unknown>) => void

/** Where a form asked step by step stands: the host's form, its title, the values so far and the question now open. */
type Step = { form: string; title: string; values: Answer; at: number }
type Asked = {
  kind: "question"
  session: string
  questions: Question[]
  title?: string
  offered?: Offered
  step?: Step
}

/** What a prompt of this process is, kept until it is answered. `session` is the one OpenCode holds the form in. */
export type Open =
  | Asked
  | { kind: "permission"; session: string; offered?: Offered }

/** What the chat was offered to answer a prompt with, and the session whose chat got it. */
type Offered = {
  session: string
  options?: string[]
  free_text?: boolean
  long_answer?: boolean
  choices?: string[]
  /** Of a permission: its approval level is looked up again when the answer comes. */
  action?: string
  /** Of a permission: it was offered by a version that looks at all of the request. */
  checked?: true
}

export type Mapped = { type: string; data: Record<string, unknown>; open: Open }

/** What the bridge asks of the message-core bridge module: only the parts it calls. */
export type SbClient = {
  publish(
    type: string,
    data: unknown,
    o?: { silent?: boolean },
  ): Promise<unknown>
  answered(session: string, id: string, by?: string): Promise<unknown>
  view(): Promise<string[]>
  /** Resolves once all that was published is handed over. */
  flushed?(): Promise<void>
  stop(): Promise<void>
}
export type SbHost = {
  message(m: {
    session: string
    text: string
    by: string
    files: SbFileRef[]
    mode: "queue" | "steer"
    /** The chat message's id, for its receipt. */
    id?: string
    /** The id of the reply it was typed to. */
    reply_to?: string
    /** `text` without the operator label. */
    typed?: string
  }): Promise<void>
  answer(a: {
    session: string
    id: string
    choice: string
    by: string
  }): Promise<"ok" | "gone">
  command(c: {
    session: string
    name: string
    args: string[]
    by: string
    card?: boolean
    /** Where it was typed; every reply to it goes back there. */
    place?: string
  }): Promise<void>
}
type Message = Parameters<SbHost["message"]>[0]
/** `state` names the optional parts of the contract the core takes, in `features`. */
type Core = { state?(): Promise<unknown> }
type Endpoint = { dir: string; label: string; client: string }
export type SbModule = {
  /** The longest typed answer it takes. An older module takes 200 characters and says nothing. */
  LONG_ANSWER?: number
  socketCore(e: Endpoint): Core
  startBridgeClient(
    s: { transport: "sb" },
    d: { core: () => unknown },
  ): SbClient | undefined
  BridgeReader: new (c: {
    endpoint: Endpoint
    session: string
    core: unknown
    host: SbHost
    log: Log
    onAnswered: (a: { session: string; id: string; by: string }) => unknown
    /** With it the reader acknowledges an event only after it applied it. An older module ignores it. */
    applied?: Awaited<ReturnType<typeof appliedLog>>
  }) => { stop(): Promise<void> }
}

const CHOICES: Record<Remote, Choice[]> = {
  off: [],
  once: ["once", "reject"],
  all: ["once", "always", "reject"],
}

/** What decides, for this session now, whether the chat may answer or allow. */
export type Rules = {
  /** Why nothing of this session is answered from the chat. */
  blocked?: string
  /** Why no permission is allowed: a question is answered with chat off too, as in direct mode. */
  chatOff?: string
  /** Why no question is. */
  noReply?: string
  /** A typed answer may be as long as one chat message, on every part of the way. */
  long?: boolean
  gate?: Gate
}
type Gate = (action: string, choice: "once" | "always") => boolean

/** The bounds of the core's contract. The core's module cuts what is over them without a word. */
const MAX = {
  text: 4000,
  title: 200,
  options: 12,
  option: 200,
  action: 200,
  list: 20,
  item: 300,
  answer: 200,
  /** Only for a question sent with `long_answer`. */
  longAnswer: 4096,
}
const over = (list: string[], max: number) => list.some((s) => s.length > max)
const masked = (list: string[]) => list.some((s) => filterSecrets(s) !== s)
const LEVEL = "its approval level asks for more than a tap"
const atMac = (why: string) => `⚠ Answer at the Mac: ${why}`

/** Text of more than one line: each further line is marked, so it is not read as an option or a line of the bridge. */
const quoted = (s: string) =>
  filterSecrets(s)
    .split(/\r\n|\r|\n/)
    .map(visible)
    .join("\n> ")
/** Two labels that look the same are the same here. */
const look = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/\ufe0f/g, "")
    .replace(/ +/g, " ")
    .trim()

const FIELDS = "it has a field this chat cannot show"
const MISFIT = "⚠ Your last answer did not fit. Please answer again.\n"

/** Questions as the chat shows them, without what is masked, and why they cannot be answered there, if so. */
function shownAs(title: string, questions: Question[], first = "") {
  const [q] = questions
  const { header, options } = q
  const lead = questions.length === 1 && header && header !== q.text
  const raw = `${lead ? `${header}\n` : ""}${questionBody(questions)}`
  const body = `${first}${lead ? `${visible(header)}\n` : ""}${questionBody(
    questions.map((x) => ({
      ...x,
      header: visible(x.header),
      text: quoted(x.text),
      options: x.options.map(visible),
      details: x.details?.map(quoted),
    })),
  )}`
  const unseen =
    [title, lead ? header : "", ...options].some(hides) ||
    [q.text, ...(q.details ?? [])].some((s) =>
      s.split(/\r\n|\r|\n/).some(hides),
    )
  const unfit =
    (!options.length && (!q.custom || q.multiple)) ||
    options.length > MAX.options ||
    new Set(options.map(look)).size < options.length ||
    options.some((o) => !o.trim()) ||
    over(options, MAX.option)
  const hint = q.multiple
    ? `\n\nType the numbers of your choices, with commas between them.${q.custom ? " Your own text is allowed too." : ""}`
    : ""
  // a step may be asked again, with a line more
  const room = MAX.text - (first || q.multiple ? MISFIT.length : 0)
  let why: string | undefined
  if (masked([title, raw, body, ...options])) why = MASKED
  else if (unseen) why = HIDES
  else if (body.length + hint.length > room || title.length > MAX.title)
    why = "the text was cut"
  else if (unfit) why = "its options do not fit the chat"
  return { body, hint, why }
}

const REDACTED = "the redact setting hides part of it"
const FULL: Redact = { mode: "full" }

/** What goes out of a question `redact` hides part of, with nothing to answer it by; undefined when it hides none. */
function withheld(mode: Redact, title: string, questions: Question[]) {
  const body = questionBody(questions)
  // as direct mode: what is not shown whole is not answered from the chat
  // one question's header is sent too, and is not part of the body
  const shown = [title, body, ...questions.map((q) => q.header ?? "")]
  if (mode.mode === "full" || shown.every((s) => redact(s, mode) === s))
    return undefined
  const note = `\n\n${atMac(REDACTED)}`
  return {
    ...(title ? { title: truncate(redact(title, mode), MAX.title) } : {}),
    text: truncate(redact(body, mode), MAX.text - note.length) + note,
    if_whole: undefined,
  }
}

/**
 * The question for a core that carries `if_whole`: what answers it there, or in its text the reason why nothing does.
 * Of several, the one at `at`, and only when each of them can be answered there.
 */
function questionFor(
  title: string,
  questions: Question[],
  rules: Rules,
  { at = 0, fit = true, misfit = false } = {},
) {
  const steps = questions.map((q, i) =>
    shownAs(
      title,
      [q],
      questions.length > 1 ? `Question ${i + 1} of ${questions.length}\n` : "",
    ),
  )
  const why = !fit
    ? FIELDS
    : (rules.blocked ?? rules.noReply ?? steps.find((s) => s.why)?.why)
  const named = title
    ? { title: truncate(filterSecrets(visible(title)), MAX.title) }
    : {}
  if (why) {
    const note = `\n\n${atMac(why)}`
    const { body } = shownAs(title, questions)
    const text = truncate(filterSecrets(body), MAX.text - note.length)
    return { ...named, text: text + note }
  }
  const { options, custom, multiple } = questions[at]
  return {
    ...named,
    text: `${misfit ? MISFIT : ""}${steps[at].body}${steps[at].hint}`,
    if_whole: {
      ...(options.length && !multiple ? { options } : {}),
      ...(custom || multiple
        ? { free_text: true, ...(rules.long ? { long_answer: true } : {}) }
        : {}),
    },
  }
}

/** The next step of a form, or the same one again after an answer that did not fit. */
function stepFor(
  o: Asked,
  step: Step,
  root: string,
  rules: Rules,
  misfit: boolean,
  mode: Redact,
): Mapped {
  const data: Record<string, unknown> = {
    session: root,
    id: randomUUID(),
    multiple: false,
    free_text: false,
    ...questionFor(step.title, o.questions, rules, { at: step.at, misfit }),
    ...withheld(mode, step.title, o.questions),
  }
  const { kind, session, questions } = o
  return {
    type: "local.opencode.question.asked",
    data,
    open: { kind, session, questions, step, ...offeredIn(data) },
  }
}

/** Whether every field is one the bridge can ask: none left out, hidden or asked only for some answers of another. */
const fits = (fields: FormField[] = [], questions: Question[]) =>
  questions.length === fields.length &&
  new Set(questions.map((q) => q.key)).size === fields.length &&
  !fields.some((f) => f.hidden || f.when?.length)

/** The value typed or tapped for a question, or undefined when it does not fit. */
function valueOf(q: Question, choice: string) {
  // an option as it is named first: a typed number is the option's place in the list
  if (!q.multiple && q.options.includes(choice)) return choice
  // a number outside the list is a slip, never the person's own text
  const slip = (p: string) =>
    /^[-+.\d\s]+$/.test(p) &&
    !(/^\d+$/.test(p) && +p >= 1 && +p <= q.options.length)
  if (q.multiple && choice.split(",").some((p) => slip(p.trim())))
    return undefined
  const v = resolveAnswer([q], { id: "", text: choice.trim() })?.[q.key]
  return Array.isArray(v) ? [...new Set(v)] : v
}

/** The permission for a core that carries `if_whole`: what allows it there, or as a last resource the reason why nothing does. */
function permissionFor(
  d: Extract<BridgeEvent, { type: "permission.asked" }>["data"],
  remote: Remote,
  { blocked, chatOff, gate = () => true }: Rules,
) {
  const {
    action,
    resources,
    message,
    input,
    always,
    why: hidden,
  } = permissionShown(d)
  const all = [...resources, ...(message ? [message] : []), ...input]
  const may = (c: "once" | "always") =>
    CHOICES[remote].includes(c) && gate(action, c)
  const patterns = may("always") ? always : []
  let why = hidden ?? blocked ?? chatOff
  if (remote === "off") why ??= "permissions.remote is off"
  else if (!may("once")) why ??= LEVEL
  else if (masked([action, ...all, ...patterns])) why ??= MASKED
  else if (
    action.length > MAX.action ||
    Math.max(all.length, patterns.length) > MAX.list ||
    over([...all, ...patterns], MAX.item)
  )
    why ??= "the text was cut"
  if (why)
    return {
      action: truncate(filterSecrets(action), MAX.action),
      resources: [
        ...all
          .slice(0, MAX.list - 1)
          .map((r) => truncate(filterSecrets(r), MAX.item)),
        atMac(why),
      ],
    }
  return {
    resources: all,
    if_whole: patterns.length
      ? { choices: ["once", "always"], patterns }
      : { choices: ["once"] },
  }
}
/**
 * The core event for something a session asks, or undefined for what this transport does not carry yet. With `rules`,
 * for a core that carries `if_whole`, it offers what may answer it.
 */
export function mapEvent(
  ev: BridgeEvent,
  remote: Remote,
  root?: string,
  rules?: Rules,
  mode: Redact = FULL,
): Mapped | undefined {
  if (ev.type === "form.created") {
    const f = ev.data.form
    if (f.metadata?.kind !== "question") return undefined
    const questions = toQuestions(f.fields)
    if (questions.length === 0) return undefined
    const data: Record<string, unknown> = {
      session: root ?? f.sessionID,
      id: f.id,
      text: `${questionBody(questions)}\n\n${AT_MAC}`,
      multiple: false,
      free_text: false,
    }
    if (f.title) data.title = f.title
    if (rules)
      Object.assign(
        data,
        questionFor(f.title ?? "", questions, rules, {
          fit: fits(f.fields, questions),
        }),
      )
    Object.assign(data, withheld(mode, f.title ?? "", questions))
    const several = questions.length > 1
    // the core takes one answer for an id, so each step has its own
    if (several && data.if_whole) data.id = randomUUID()
    const step = { form: f.id, title: f.title ?? "", values: {}, at: 0 }
    return {
      type: "local.opencode.question.asked",
      data,
      open: {
        kind: "question",
        session: f.sessionID,
        questions,
        ...(f.title ? { title: f.title } : {}),
        ...(data.if_whole && (several || questions[0].multiple)
          ? { step }
          : {}),
        ...offeredIn(data),
      },
    }
  }
  if (ev.type === "permission.asked") {
    const d = ev.data
    const { action, resources, message } = permissionShown(d)
    const data: Record<string, unknown> = {
      session: root ?? d.sessionID,
      id: d.id,
      action,
      resources: [...resources, ...(message ? [message] : []), AT_MAC],
      // Never empty: the core would offer all three.
      choices: ["reject"],
    }
    if (rules) Object.assign(data, permissionFor(d, remote, rules))
    const detail = [...resources, ...(message ? [message] : [])]
    const { input, always } = permissionShown(d)
    const all = [...detail, ...input, ...always].join("\n")
    if (mode.mode !== "full" && redact(all, mode) !== all)
      Object.assign(data, {
        resources: [truncate(redact(all, mode), MAX.item), atMac(REDACTED)],
        if_whole: undefined,
      })
    return {
      type: "local.opencode.permission.asked",
      data,
      open: { kind: "permission", session: d.sessionID, ...offeredIn(data) },
    }
  }
  return undefined
}

const offeredIn = ({ session, action, if_whole }: Record<string, unknown>) =>
  if_whole
    ? {
        offered: {
          ...if_whole,
          session,
          ...(action ? { action, checked: true } : {}),
        } as Offered,
      }
    : {}

const bad = (what: string) => new Error(what)
/** An answer that is never taken, and why, for the operator. */
const refuse = (why: string) =>
  Object.assign(bad("unshown"), { refused: true, why })

/** What a core without `if_whole` gets: it masks and lays out what it is given and reports back neither, so nothing shown through it can be approved. */
const AT_MAC =
  "⚠ Answer at the Mac: this chat cannot prove it shows all of the request."

/** The schema's bound of `turn.text`, in characters (code points, as the core counts them). */
const TEXT_MAX = 100_000
const CUT = "\n…(truncated)"

/** A reply within the schema's bound. A longer one is cut between characters and says so first, where the chat shows it, and last, with its length. */
export function turnText(text: string): string {
  if (text.length <= TEXT_MAX) return text
  const chars = Array.from(text)
  if (chars.length <= TEXT_MAX) return text
  const head = `⚠️ Cut: this reply has ${chars.length} characters; only its start is here.\n\n`
  return (
    head +
    chars.slice(0, TEXT_MAX - [...head].length - CUT.length).join("") +
    CUT
  )
}

/** The status card's markup as the plain text the core carries. */
const plain = (html: string) =>
  filterSecrets(
    html
      .replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&"),
  )

type Next = (
  session: string,
  id: string,
  o: Asked,
  step: Step,
  misfit: boolean,
) => Promise<"ok" | "gone">

/** The host the core commands run against: the bridge's actions, which check `chat.deny` and resolve models and agents. A refusal is a throw, which the executor reports as a host failure. */
export function sbHost(
  actions: Actions,
  remote: Remote,
  open: Pick<Map<string, Open>, "get">,
  inbound: SbInbound = { tell: async () => {} },
  next: Next = async () => "gone",
): SbHost {
  return {
    async message({ session, text, files, mode }) {
      if (!files.length) return actions.prompt(session, text, mode)
      const got = await takeFiles(inbound, session, files)
      await actions.prompt(
        session,
        [text, ...got.notes].join("\n\n"),
        mode,
        got.files.length ? got.files : undefined,
      )
      await got.done()
    },
    async answer({ session, id, choice }) {
      const o = open.get(id)
      if (!o) return "gone"
      if (o.kind === "permission" && choice === "reject") {
        if (!CHOICES[remote].includes(choice))
          throw refuse("permissions.remote is off")
        await actions.replyPermission(o.session, id, choice)
        return "ok"
      }
      const step = o.kind === "question" ? o.step : undefined
      const max =
        o.kind === "question" &&
        o.offered?.free_text === true &&
        o.offered.long_answer === true
          ? MAX.longAnswer
          : MAX.answer
      if (choice.length > max && !step)
        throw refuse(`it is over ${max} characters`)
      // read from a file, so its shape is not trusted
      const has = (list: unknown, c: string) =>
        Array.isArray(list) && list.includes(c)
      const { offered } = o
      if (offered?.session === session) {
        if (o.kind === "permission") {
          if (
            offered.checked === true &&
            typeof offered.action === "string" &&
            has(offered.choices, choice) &&
            has(CHOICES[remote], choice)
          ) {
            await actions.replyPermission(o.session, id, choice as Choice)
            return "ok"
          }
        } else {
          const q = o.questions[step?.at ?? 0]
          const given = choice.length > max ? undefined : valueOf(q, choice)
          const taken =
            Array.isArray(given) ||
            (given !== undefined &&
              (has(offered.options, given) || offered.free_text === true))
          if (step && !taken) return await next(session, id, o, step, true)
          if (taken) {
            const values = { ...step?.values, [q.key]: given }
            if (step && step.at + 1 < o.questions.length)
              return await next(
                session,
                id,
                o,
                { ...step, values, at: step.at + 1 },
                false,
              )
            await actions.answerForm(o.session, step?.form ?? id, values)
            return "ok"
          }
        }
      }
      throw refuse("this answer was not offered here")
    },
    // commands run through the bridge's guard path (`sbchat.ts`)
    async command() {
      throw bad("command")
    },
  }
}

export type Sb = {
  onEvent(ev: BridgeEvent, root?: string): Promise<void>
  /** Publishes a finished turn: its text, then its card. False when the core did not take it. */
  turn(t: TurnReport): Promise<boolean | void>
  /** Publishes a session's status card, topic name and state, when one of them changed. */
  status(s: StatusReport): Promise<void>
  /** The topics the core keeps, for `/topics` and the idle close. */
  topics: Connector
  /** Where the bridge's files go. */
  files: Outlet
  /** The questions asked here, for a message that waits behind one. */
  questions: Questions
  /** Tells the core chat is on or off for a session (the core persists it, with an expiry). */
  chat(session: string, on: boolean): Promise<void>
  /** Ends the chat reader of a deleted session and tells the core. */
  deleted(session: string): Promise<void>
  /** Publishes the flag of every chat-on session again. */
  republish(): Promise<void>
  input(i: InputSeen): Promise<void>
  /** The `/oob status` and sidebar lines, as of the last refresh. */
  lines(): string[]
  refresh(): Promise<void>
  stop(): Promise<void>
}

export type SbDeps = {
  /** True when a push of this kind makes no sound now. */
  quiet?: (kind: Kind) => boolean
  cfg: Config
  actions: Actions
  /** Runs a card button and answers in the session's topic. */
  card?: (session: string, what: CardCommand) => Promise<void>
  /** Runs a chat command, a pick or a follow-up through the guard path the connectors use. */
  command?: (m: Inbound, ch: Connector) => Promise<Outcome | undefined>
  /** Keeps the message when the session waits on a question; the menu to show then. */
  hold?: Bridge["holdBehind"]
  /** Sends what was kept, once no question of the session is open. */
  release?: (session: string) => Promise<void>
  busy?: (session: string) => boolean
  /** How a message reaches a busy session: its own choice, or `chat.delivery`. */
  delivery?: (session: string) => Message["mode"]
  log: Log
  /** The state directory: where the applied chat events are remembered. */
  dir?: string
  load?: (module: string) => Promise<SbModule>
  now?: () => number
  /**
   * Whether the session is turned off or left out by the rules: nothing it asks, nor its title and status, is
   * published then. `asked` is for a question or permission, which `chat.deny` does not hold back.
   */
  excluded?: (session: string, asked?: boolean) => Promise<boolean>
  /** Icon and name of a subagent, which lead what it asks; nothing for any other session. */
  lead?: (session: string) => Promise<string | undefined>
  /** The sessions chat is on for now. */
  chats?: () => string[]
  /** Whether the approval level of a permission lets a tap allow it. */
  gate?: Gate
  /** Whether OpenCode takes an answer to a question from here. */
  canReply?: () => boolean | Promise<boolean>
  /** Runs `fn` every `REPUBLISH_MS`; returns what cancels it. */
  schedule?: (fn: () => Promise<void>) => () => void
}

const REFRESH_MS = 2000
/** How long the notice of a permission waits: OpenCode answers what it approves by itself within 50 ms. */
export const PERMISSION_HOLD_MS = 1000
/** The longest a stop waits for the notices it still sends. */
export const STOP_FLUSH_MS = 2000
const REPUBLISH_MS = 10 * 60 * 1000
const CHAT = "local.opencode.session.chat"

const every = (fn: () => Promise<void>) => {
  const t = setInterval(() => void fn(), REPUBLISH_MS)
  t.unref()
  return () => clearInterval(t)
}

/** The message-core side of the bridge in `sb` transport. Nothing for `direct`. A module that cannot be loaded stops the start. */
/** The kind of push an event is, for `quiet.breakthrough`. */
export const kindOf = (type: string, data: unknown): Kind => {
  if (type === "local.opencode.question.asked") return "question"
  if (type === "local.opencode.permission.asked") return "permission"
  const { outcome, state, ok } = data as Record<string, unknown>
  return type === "local.opencode.session.failed" ||
    outcome === "failed" ||
    state === "failed" ||
    ok === false
    ? "failed"
    : "finished"
}

export async function startSb(d: SbDeps): Promise<Sb | undefined> {
  if (d.cfg.transport !== "sb" || !d.cfg.sb) return undefined
  const { module, socketDir } = d.cfg.sb
  const remote = d.cfg.permissions.remote
  const now = d.now ?? Date.now
  const mod = await (d.load ?? ((m) => import(m) as Promise<SbModule>))(module)
  const endpoint = (label: string): Endpoint => ({
    dir: socketDir,
    label,
    client: "oob-bridge",
  })
  const core = mod.socketCore(endpoint("oob-bridge"))
  const client = mod.startBridgeClient(
    { transport: "sb" },
    { core: () => core },
  )
  if (!client) throw new Error("sb transport: no client")

  /** One trace for each thing sent to the core. An error's text may hold the event's data, so it is not recorded. */
  const traced = async (
    kind: string,
    session: string | undefined,
    send: () => Promise<unknown>,
  ) => {
    const failed = await traces.out(
      kind,
      { session },
      async () => {
        try {
          await send()
        } catch (err) {
          return { err }
        }
      },
      (f) => (f ? "failed" : "sent"),
    )
    if (failed) throw failed.err
  }
  const publish = async (type: string, data: unknown, silent?: boolean) => {
    const { session, final } = data as { session?: string; final?: boolean }
    // asked only when it matters: an older core refuses a marked event
    const o =
      // a notice says it itself, in its data
      type !== "local.opencode.session.notice" &&
      (silent ?? d.quiet?.(kindOf(type, data))) &&
      (await carries("silent_event"))
        ? { silent: true }
        : undefined
    let send = (): Promise<unknown> => client.publish(type, data, o)
    // a partial text that went out is not traced: a turn has many, and they would push the messages out of `/trace`
    if (final === false)
      try {
        return void (await send())
      } catch (err) {
        send = () => Promise.reject(err)
      }
    await traced(type.replace("local.opencode.", ""), session, send)
  }
  /** One trace for each thing the core hands over; of an error only the reason of our own refusals is kept. */
  const taken = async <T>(
    kind: string,
    session: string,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const rec = traces.start("in", kind, { event: "sb_inbound", session })
    try {
      const v = await traces.run(rec, fn)
      const gone = (v as unknown) === "gone"
      traces.finish(rec, { outcome: gone ? "gone" : "delivered" })
      return v
    } catch (err) {
      const e = err as { refused?: boolean; reason?: string }
      traces.finish(
        rec,
        e.refused
          ? { outcome: "refused", reason: e.reason }
          : { outcome: "failed" },
      )
      throw err
    }
  }
  const files = sbFiles({
    dir: d.cfg.sb.filesDir,
    publish,
    log: d.log,
    quiet: () => d.quiet?.("notice") ?? false,
  })

  const open = await openStore(
    d.dir ? join(d.dir, "sb-open.json") : undefined,
    now,
    d.log,
  )
  const spool: SbInbound = {
    dir: d.cfg.sb.filesDir,
    async tell(session, text) {
      // direct mode answers a message without a sound
      await files.notice(session, text, true)
    },
  }
  const plainHost = sbHost(d.actions, remote, open, spool, (...a) => next(...a))
  const applied = d.dir
    ? await appliedLog(join(d.dir, "sb-applied"))
    : undefined
  const readers = new Map<string, { stop(): Promise<void> }>()
  // Deleted while this process ran: the stored chat switch of such a session must not bring its reader back.
  const gone = new Set<string>()
  let viewed: string[] = []
  let last = -Infinity
  let inflight: Promise<void> | undefined

  const questions: Questions = {
    of: (root) =>
      open
        .of(root)
        .flatMap(([id, o]) =>
          o.kind === "question"
            ? [{ id, form: o.step?.form ?? id, session: o.session }]
            : [],
        ),
    closed: (root, id) => closed(root, id),
    async repost(root) {
      const all = open.of(root).filter(([, x]) => x.kind === "question")
      const [id, o] =
        all.find(([, x]) => x.offered?.session === root) ?? all[0] ?? []
      if (!id || o?.kind !== "question")
        return {
          ok: false,
          text: "That question was answered meanwhile: send your message again.",
        }
      // what could not be answered here when it was asked cannot be now
      if (o.offered?.session !== root)
        return {
          ok: false,
          text: "This question can only be answered at the Mac. Your message was not sent.",
        }
      const step = o.step ?? {
        form: id,
        title: o.title ?? "",
        values: {},
        at: 0,
      }
      try {
        if ((await next(root, id, o, step, false, true)) === "ok")
          return {
            ok: true,
            text: "Question posted again below. Your message was not sent.",
          }
      } catch {
        return {
          ok: false,
          text: "The question could not be posted again. Your message was not sent.",
        }
      }
      return {
        ok: false,
        text: "That question was answered meanwhile: send your message again.",
      }
    },
  }
  const closed = async (session: string, id: string, by?: string) => {
    await open.delete(id)
    if (!questions.of(session).length) await d.release?.(session)
    await traced("answered", session, () => client.answered(session, id, by))
  }
  const ensure = (session: string) => {
    if (readers.has(session) || gone.has(session)) return
    // The core wakes `chat:SESSION` for the operator's chat: a name of its own, so the agent's own wake reader of the
    // session never takes a message.
    const e = endpoint(`chat:${session}`)
    readers.set(
      session,
      new mod.BridgeReader({
        endpoint: e,
        session,
        core: mod.socketCore(e),
        host,
        log: d.log,
        onAnswered: (a) => closed(a.session, a.id, a.by),
        applied,
      }),
    )
  }
  const refresh = () => {
    if (inflight) return inflight
    if (now() - last < REFRESH_MS) return Promise.resolve()
    last = now()
    inflight = client
      .view()
      .then((l) => void (viewed = l))
      .catch(() => d.log("sb_view_failed"))
      .finally(() => void (inflight = undefined))
    return inflight
  }
  await refresh()
  // The core keeps the flag with an expiry: this only refreshes it, and puts it back if the core lost it.
  const chat = async (session: string, on: boolean) => {
    if (gone.has(session)) return
    // Off keeps the reader: a permission already asked may still be denied in chat.
    if (on) ensure(session)
    try {
      await publish(CHAT, { session, on })
    } catch {
      d.log("sb_chat_failed", { session })
    }
  }
  const publishTurn = async ({
    session,
    turn,
    text,
    card,
    final = true,
  }: TurnReport) => {
    try {
      if (text)
        await publish("local.opencode.turn.text", {
          session,
          turn,
          text: turnText(text),
          final,
        })
      if (card)
        await publish("local.opencode.turn.card", {
          session,
          turn,
          ...card,
        })
    } catch {
      d.log("sb_turn_failed", { session, turn, chars: text?.length ?? 0 })
      return false
    }
  }
  // One at a time for a session: a partial published late must not replace the text that ended the turn.
  const tails = new Map<string, Promise<unknown>>()
  const silent = async (session: string, asked = false) => {
    try {
      return (await d.excluded?.(session, asked)) ?? false
    } catch {
      // not known to be allowed, so nothing of it leaves
      d.log("sb_excluded_failed", { session })
      return true
    }
  }
  /** Why nothing of the session is answered from the chat now. */
  const blocked = async (session: string) =>
    (await silent(session)) ? "chat is blocked for this session" : undefined
  const chatOff = (session: string) =>
    d.chats?.().includes(session) ? undefined : "chat is off for this session"
  const rules = async (session: string): Promise<Rules> => ({
    // before `blocked`, which is looked up last
    long:
      (mod.LONG_ANSWER ?? 0) >= MAX.longAnswer &&
      (await carries("long_answer")),
    blocked: await blocked(session),
    noReply:
      ((await d.canReply?.()) ?? true)
        ? undefined
        : "OpenCode takes no answer from here",
    gate: d.gate,
    // looked up last: it may go off during the wait
    chatOff: chatOff(session),
  })
  // Asked each time: the core may have been replaced by an older one since.
  const carries = async (feature: string) => {
    try {
      const s = (await core.state?.()) as { features?: unknown } | undefined
      return Array.isArray(s?.features) && s.features.includes(feature)
    } catch {
      return false
    }
  }
  const carriesIfWhole = () => carries("if_whole")
  const inOrder = <T>(session: string, fn: () => Promise<T>): Promise<T> => {
    const p = (tails.get(session) ?? Promise.resolve()).then(fn)
    // one failure must not stop what comes after it
    tails.set(
      session,
      p.catch(() => {}),
    )
    return p
  }
  const report = (t: TurnReport) =>
    inOrder(t.session, async () => {
      // The session may be turned off while its turn runs or its text waits here.
      if (await silent(t.session)) return
      // its buttons are read on the session's own name
      if (t.card) ensure(t.session)
      return publishTurn(t)
    })
  type Status = {
    text: string
    title: string
    closed?: boolean
    busy: boolean
  } & Partial<Look>
  const [channelName, telegram] =
    Object.entries(d.cfg.channels).find(([, c]) => c.type === "telegram") ?? []
  const switches = (telegram?.options as TelegramConfig | undefined)?.topics
  const kept = await openStore<Status>(
    d.dir ? join(d.dir, "sb-topics.json") : undefined,
    now,
    d.log,
    TOPIC_AGE_MS,
  )
  const before = await topicsBefore(
    d.dir,
    channelName ?? "telegram",
    now() - TOPIC_AGE_MS,
  )
  const shown = new Map<string, Status>([
    // no card of these is known: their text is empty
    ...before.map(({ id, name, marked: on }): [string, Status] => [
      id,
      { text: "", title: marked(name, on), busy: false },
    ]),
    ...kept.entries(),
  ])
  const reopenedAt = new Map<string, number>()
  /** When each topic last got another name: the core's channel takes one a minute and leaves the rest out. */
  const renamedAt = new Map<string, number>()
  const remember = (session: string, s: Status) => {
    if (shown.get(session)?.title !== s.title) renamedAt.set(session, now())
    shown.set(session, s)
    return kept.set(session, session, s)
  }
  const status = ({ state, title, closed: asked, look }: StatusReport) => {
    const session = state.id
    // the only close a card asks for is the one of a headless session that ended
    const closed =
      asked && switches?.closeHeadless === false ? undefined : asked
    if (gone.has(session)) return Promise.resolve()
    const next: Status = {
      text: plain(renderStatus({ ...state, watch: undefined })).slice(0, 1000),
      title,
      ...(closed === undefined ? {} : { closed }),
      busy: state.state === "working",
    }
    return inOrder(session, async () => {
      let data: Status = { ...next, ...(await look) }
      const last = shown.get(session)
      if (await silent(session)) {
        // nothing new of it: a card already shown only stops being busy, or closes
        if (!last || (!last.busy && !closed)) return
        data = {
          ...last,
          text: last.text || "Idle",
          busy: false,
          ...(closed ? { closed } : {}),
        }
      }
      // the core keeps a topic closed until told otherwise, so a card alone does not reopen it here either
      const after: Status =
        data.closed === undefined && last?.closed
          ? { ...data, closed: true }
          : data
      if (JSON.stringify(after) === JSON.stringify(last)) return
      try {
        await publish("local.opencode.session.status", {
          session,
          id: randomUUID(),
          ...data,
        })
        // only what went out: after a failure the topic is still the one shown before
        if (last?.closed && !after.closed) reopenedAt.set(session, now())
        await remember(session, after)
      } catch {
        d.log("sb_status_failed", { session })
      }
    })
  }
  /** `/status`: the last card again. */
  const restatus = async (session: string) => {
    let sent = false
    await inOrder(session, async () => {
      const last = shown.get(session)
      if (!last?.text || (await silent(session))) return
      try {
        await publish("local.opencode.session.status", {
          session,
          id: randomUUID(),
          ...last,
        })
        sent = true
      } catch {
        d.log("sb_status_failed", { session })
      }
    })
    return sent
  }
  // What the commands need of a connector. `/topics` and the idle close see the topics a status was published for, also before a restart.
  const channel = {
    id: "sb",
    type: "sb",
    capabilities: { inboundPrompt: true },
    refresh: restatus,
    heldReleased: async (
      id: string,
      {
        how,
        text,
      }: { how: "sent" | "queued" | "steered" | "failed"; text: string },
    ) => {
      const menu = chats.end(id)
      if (!menu) return
      if (menu.message) await chats.receipt(menu.session, menu.message, how)
      await files.notice(menu.session, text, true)
    },
    topicEntries: async () =>
      [...shown].map(([id, s]) => ({
        id,
        kind: "session" as const,
        name: s.title,
        closed: !!s.closed,
      })),
    topicSessions: async () =>
      switches?.closeHeadless === false && switches.closeIdle === false
        ? []
        : [...shown].filter(([, s]) => !s.closed).map(([id]) => id),
    settleMs: () => (switches?.closeIdleMinutes ?? 30) * 60_000,
    /** Puts the mark on the topics of the sessions a TUI shows and takes it off the rest. */
    markOpen: async (open: Set<string>) => {
      for (const session of shown.keys())
        await inOrder(session, async () => {
          const last = shown.get(session)
          if (!last || last.closed || last.shared) return
          const on = switches?.markOpen !== false && open.has(session)
          if (last.title.startsWith(OPEN_MARK) === on) return
          if (now() - (renamedAt.get(session) ?? -Infinity) <= RENAME_GAP_MS)
            return
          // without a card yet, the one of its turn brings the mark
          if (!last.text && d.busy?.(session)) return
          if (gone.has(session) || (await silent(session))) return
          const { closed: _, ...rest } = last
          const data = {
            ...rest,
            text: last.text || "Idle",
            title: on
              ? marked(last.title, true)
              : last.title.slice(OPEN_MARK.length),
          }
          try {
            await publish("local.opencode.session.status", {
              session,
              id: randomUUID(),
              ...data,
            })
            await remember(session, data)
          } catch {
            d.log("sb_mark_failed", { session })
          }
        })
    },
    closeTopic: (
      session: string,
      why: "start" | "ended" | "idle" | "tidy",
    ): Promise<CloseResult> =>
      inOrder(session, async () => {
        const off =
          why === "idle"
            ? switches?.closeIdle === false
            : why !== "tidy" && switches?.closeHeadless === false
        if (off) return { ok: false, reason: "switched off" }
        if (
          why === "idle" &&
          now() - (reopenedAt.get(session) ?? -Infinity) < REOPEN_DWELL_MS
        )
          return { ok: false, reason: "reopened a moment ago" }
        const failed = (reason: NotClosed): CloseResult => {
          d.log("sb_close_failed", { session, reason })
          return { ok: false, reason }
        }
        const last = shown.get(session)
        if (!last || last.closed) return failed("no open topic is recorded")
        // it may have started while this waited its turn
        if (d.busy?.(session)) return failed("the session is working")
        if (d.chats?.().includes(session)) return failed("its chat is on")
        const data = {
          ...last,
          text: last.text || "Idle",
          busy: false,
          closed: true,
        }
        try {
          await publish("local.opencode.session.status", {
            session,
            id: randomUUID(),
            ...data,
          })
        } catch {
          return failed("the message core did not take it")
        }
        await remember(session, data)
        return { ok: true, sent: true }
      }),
  } as unknown as Connector
  const chats = sbChat({
    run: async (m, ch) => d.command?.(m, ch),
    ch: channel,
    publish,
    log: d.log,
  })
  /** Says a refusal in the chat; `told` keeps the core from saying it again. */
  const tell = async (session: string, text: string, err: Error) => {
    if (await files.notice(session, text)) Object.assign(err, { told: true })
  }
  const handle: SbHost = {
    async message(m: Message) {
      const session = m.session
      if (m.reply_to && d.command) {
        if (await chats.followUp(session, m.reply_to, m.typed ?? m.text)) {
          if (m.id && session !== SESSIONLESS)
            await chats.receipt(session, m.id, "sent")
          return
        }
      }
      if (session === SESSIONLESS)
        // the core names no place for a message, so none is named back
        return chats.reply(session, "message", undefined, {
          ok: false,
          text: "Not delivered: this message names no session. Write in a session's topic.",
        })
      const busy = d.busy?.(session)
      let mode = m.mode
      try {
        // the core's own notices of a delivery go in whatever the chat says
        if (m.by !== "system:chat" && !d.chats?.().includes(session))
          throw Object.assign(bad("chat is off"), {
            refused: true,
            reason: "chat_off",
          })
        if (m.by !== "system:chat") {
          const typed = (m.typed ?? "").trim()
          // as direct mode: "!" is dropped, goes past a question and steers
          if (
            typed.length > 1 &&
            typed.startsWith("!") &&
            m.text.endsWith(m.typed!)
          )
            m = {
              ...m,
              mode: "steer",
              text:
                m.text.slice(0, m.text.length - m.typed!.length) +
                typed.slice(1).trim(),
            }
          // a newer core has already taken the "!" off and says steer
          else if (m.mode !== "steer") {
            let got: Awaited<ReturnType<typeof takeFiles>> | undefined
            const menu = await d.hold?.(session, async () => {
              got = await takeFiles(spool, session, m.files)
              return {
                text: [m.text, ...got.notes].join("\n\n"),
                files: got.files.length ? got.files : undefined,
              }
            })
            if (menu) {
              await chats.reply(session, "message", undefined, menu, m.id)
              await got?.done()
              return
            }
          }
        }
        // a mark on the message steers always, the setting only into a running turn
        mode =
          busy && m.by !== "system:chat" && d.delivery?.(session) === "steer"
            ? "steer"
            : m.mode
        await plainHost.message({ ...m, mode })
      } catch (err) {
        if (m.id) await chats.receipt(session, m.id, "failed")
        if (err instanceof Refused)
          await tell(
            session,
            m.by === "system:chat"
              ? `⚠ The session could not be told that a file it sent did not arrive: ${err.message}`
              : `⚠ Not delivered: ${err.message}`,
            err,
          )
        throw err
      }
      if (m.id)
        await chats.receipt(
          session,
          m.id,
          !busy ? "sent" : mode === "steer" ? "steered" : "queued",
        )
    },
    async answer(a) {
      if (
        a.by.startsWith("operator:") &&
        (await chats.pick(a.session, a.id, a.choice))
      )
        return "ok"
      const o = open.get(a.id)
      try {
        if (o && !(o.kind === "permission" && a.choice === "reject")) {
          const why = !a.by.startsWith("operator:")
            ? "it is not the operator's"
            : ((await blocked(a.session)) ??
              (o.kind === "permission" ? chatOff(a.session) : undefined) ??
              (d.gate &&
              o.offered?.action !== undefined &&
              !d.gate(o.offered.action, a.choice as "once" | "always")
                ? LEVEL
                : undefined))
          if (why) throw refuse(why)
        }
        return await plainHost.answer(a)
      } catch (err) {
        const why =
          err instanceof Refused ? err.message : (err as { why?: string }).why
        if (why) await tell(a.session, atMac(why), err as Error)
        throw err
      }
    },
    command: (c) => chats.command({ ...c, onCard: d.card }),
  }
  const host: SbHost = {
    message: (m) =>
      taken(m.files.length ? "media" : "text", m.session, () =>
        handle.message(m),
      ),
    answer: (a) => taken("answer", a.session, () => handle.answer(a)),
    command: (c) => taken("command", c.session, () => handle.command(c)),
  }
  // What was asked before a restart can be answered again; with chat off, a permission can only be denied.
  for (const root of open.roots()) ensure(root)
  // The commands that act on no session have a reader of their own.
  if (d.command) ensure(SESSIONLESS)

  const republish = async () => {
    for (const s of d.chats?.() ?? []) await chat(s, true)
  }
  const cancel = (d.schedule ?? every)(republish)

  const deleted = async (session: string) => {
    for (const [id, h] of held) if (h.sessions.includes(session)) drop(id)
    shown.delete(session)
    void kept.delete(session)
    const reader = readers.get(session)
    if (!reader) return
    gone.add(session)
    readers.delete(session)
    await reader.stop()
    await publish("local.opencode.session.deleted", { session }).catch(() =>
      d.log("sb_chat_failed", { session }),
    )
  }

  /** Puts who asks in front, where the core shows it first. What does not fit goes out without. */
  const withLead = async (m: Mapped) => {
    const lead = await d.lead?.(m.open.session).catch(() => undefined)
    const { title = "", action } = m.data as { title?: string; action: string }
    if (!lead) return undefined
    if (m.open.kind === "question") {
      const all = led(lead, title, MAX.title)
      if (all) m.data.title = all
    } else if (remote !== "off") m.data.action = led(lead, action, MAX.action)
    return lead
  }

  /** The notices of permissions that wait out `PERMISSION_HOLD_MS`, by request. */
  const held = new Map<
    string,
    {
      sessions: string[]
      timer: NodeJS.Timeout
      send: () => Promise<unknown>
    }
  >()
  const drop = (id: string) => {
    const h = held.get(id)
    clearTimeout(h?.timer)
    held.delete(id)
    return h
  }
  const announce = async (id: string) => {
    await drop(id)?.send()
  }

  // A reply can arrive while its question is still being looked at.
  const asking = new Map<string, Promise<void>>()
  const ask = async (session: string, map: (r?: Rules) => Mapped) => {
    // as direct mode, which sends neither for such a session
    if (await silent(session, true)) return
    ensure(session)
    const m = map((await carriesIfWhole()) ? await rules(session) : undefined)
    const lead = await withLead(m)
    // nothing may answer it from here, so it goes out without a button; its last line is the reason
    if (m.open.kind === "permission" && remote === "off") {
      const { id, action, resources } = m.data as {
        id: string
        action: string
        resources: string[]
      }
      clearTimeout(held.get(id)?.timer)
      held.set(id, {
        sessions: [session, m.open.session],
        timer: setTimeout(() => void announce(id), PERMISSION_HOLD_MS),
        send: () =>
          files.notice(
            session,
            [
              `${lead ? `${lead} needs` : "Needs"} permission: ${action}`,
              resources.at(-1),
              ...resources.slice(0, -1),
            ].join("\n"),
            d.quiet?.("permission") ?? false,
          ),
      })
      return
    }
    await open.set(m.data.id as string, session, m.open)
    await publish(m.type, m.data)
  }
  /** Asks the next step of a form, or the same one again, in place of the one just answered unless `keep`. */
  const next = async (
    session: string,
    id: string,
    o: Asked,
    step: Step,
    misfit: boolean,
    keep = false,
  ): ReturnType<Next> => {
    const p = (async () => {
      const m = stepFor(
        o,
        step,
        session,
        await rules(session),
        misfit,
        d.cfg.redact,
      )
      await withLead(m)
      // the form may have been answered at the terminal during the wait
      if (!open.has(id)) return "gone"
      const fresh = m.data.id as string
      await open.set(fresh, session, m.open)
      try {
        await publish(m.type, m.data)
      } catch (err) {
        await open.delete(fresh)
        throw err
      }
      if (!keep) await open.delete(id)
      return "ok"
    })()
    asking.set(
      step.form,
      p.then(
        () => {},
        () => {},
      ),
    )
    try {
      return await p
    } finally {
      asking.delete(step.form)
    }
  }
  return {
    chat,
    deleted,
    republish,
    turn: report,
    status,
    topics: channel,
    async input({ source, at, until }) {
      try {
        // not traced: it repeats every few seconds and would push the messages out of `/trace`
        await client.publish("local.opencode.input.seen", {
          source,
          at: new Date(at).toISOString(),
          until:
            until === undefined ? undefined : new Date(until).toISOString(),
        })
      } catch {
        d.log("sb_input_failed", { source })
      }
    },
    files: { ...files, alert: chats.alert },
    questions,
    async onEvent(ev, root) {
      const m = mapEvent(ev, remote, root, undefined, d.cfg.redact)
      if (m) {
        const id = m.data.id as string
        const p = ask(
          m.data.session as string,
          (r) => mapEvent(ev, remote, root, r, d.cfg.redact)!,
        ).finally(() => asking.delete(id))
        asking.set(id, p)
        return p
      }
      const id =
        ev.type === "form.replied" || ev.type === "form.cancelled"
          ? ev.data.id
          : ev.type === "permission.replied"
            ? ev.data.requestID
            : undefined
      if (id !== undefined) await asking.get(id)?.catch(() => {})
      // Only what this process asked and nobody answered yet: a second report of the same answer is dropped.
      if (id === undefined) return
      drop(id)
      const session = root ?? (ev.data as { sessionID: string }).sessionID
      for (const [key, o] of open.entries())
        if (key === id || (o.kind === "question" && o.step?.form === id))
          await closed(session, key)
    },
    lines: () => viewed,
    refresh,
    async stop() {
      cancel()
      // A permission still held waits for a person, so it is told now. The module drops what it has not sent when it stops.
      const tell = async () => {
        await Promise.allSettled(asking.values())
        if (!held.size) return
        await Promise.all([...held.keys()].map(announce))
        await client.flushed?.()
      }
      const tellInTime = async () => {
        const enough = new AbortController()
        await Promise.race([
          tell().catch(() => d.log("sb_notice_failed")),
          sleep(STOP_FLUSH_MS, enough.signal),
        ])
        enough.abort()
      }
      // First, because a reader may be busy for longer than OpenCode waits. Again for what was asked meanwhile.
      await tellInTime()
      await Promise.all([...readers.values()].map((r) => r.stop()))
      await tellInTime()
      await client.stop()
    },
  }
}
