/** The button settings: what the file `oob-buttons.jsonc` may say, its defaults, and which buttons a card has now. */
import { createHash } from "node:crypto"

import { ALIASES, NAMES, RESERVED } from "./commandmenu.ts"
import { parseJsonc } from "./jsonc.ts"
import { isObject } from "./util.ts"

export const TYPES = ["prompt", "command", "open", "control"] as const
export const COMMANDS = [
  "status",
  "model",
  "agent",
  "variant",
  "compact",
  "undo",
  "resume",
  "qa",
  "update",
  "afk",
  "back",
  "auto",
  "digest",
] as const
export const CONTROLS = ["interrupt", "stop", "diff", "stop_chat"] as const
export const WHEN = ["chat", "busy", "idle", "stuck"] as const
/** The lines of the pinned card under its first line, in their default order. */
export const FIELDS = [
  "title",
  "agent",
  "project",
  "session",
  "stuck",
  "watch",
  "time",
] as const

export type Field = (typeof FIELDS)[number]
export type Surface = "status_card" | "turn_card"
/** `group` is every member of the paired chat. */
export type Tap = "owner" | "group"
export type Ask = {
  question: string
  choices: Array<{ label: string; value: string }>
}
/** What runs only after an answer: a choice, or yes. */
type First = { ask?: Ask; confirm?: true }
export type Action =
  | ({ type: "prompt"; text?: string; delivery?: "steer" | "queue" } & First)
  | ({
      type: "command"
      command: (typeof COMMANDS)[number]
      args?: string
    } & First)
  | { type: "open"; to?: "app"; url?: string }
  | { type: "control"; control: (typeof CONTROLS)[number]; confirm?: true }
export type Entry = {
  id: string
  /** What the button shows: the icon, when it has one, and the label. */
  label: string
  when: ReadonlyArray<(typeof WHEN)[number]>
  action: Action
  tap: Tap
  /** Changes with what the action does and who can tap it, not with its label. */
  print: string
}
export type Buttons = {
  actions: ReadonlyMap<string, Entry>
  rows: Record<Surface, readonly string[][]>
  fields: readonly Field[]
  /** The list after "/"; without it the built-in one. */
  commands?: readonly string[]
}
export type Facts = { chat: boolean; busy: boolean; stuck: boolean }

export const MAX_FILE = 256 * 1024
export const TOO_BIG = "the file is over 256 KB"
const ID = /^[a-z][a-z0-9_]{0,23}$/
const ID_RULE = "an id is a to z, 0 to 9 and _, at most 24, a letter first"
const OPTIONS: Record<Action["type"], string[]> = {
  prompt: ["text", "ask", "delivery", "confirm"],
  command: ["command", "args", "ask", "confirm"],
  open: ["to", "url"],
  control: ["control", "confirm"],
}
/** What a tap on a button that is gone, or does something else now, is told. */
export const STALE = "This button is from older settings. Nothing was sent."
const LATER = "not available yet"

const ACTIONS: Record<string, unknown> = {
  interrupt: {
    type: "control",
    control: "interrupt",
    label: "Interrupt",
    icon: "⏹",
    when: ["chat", "busy"],
  },
  qa: { type: "command", command: "qa", label: "QA", when: ["chat"] },
  update: {
    type: "command",
    command: "update",
    label: "Update",
    when: ["chat"],
  },
  stop_chat: {
    type: "control",
    control: "stop_chat",
    label: "Stop chat",
    icon: "🛑",
  },
  open_app: { type: "open", to: "app", label: "Open", icon: "📱" },
  diff: { type: "control", control: "diff", label: "Diff" },
  continue: { type: "prompt", text: "continue", label: "Continue" },
  stop: { type: "control", control: "stop", label: "Stop" },
  compact: { type: "command", command: "compact", label: "Compact" },
  undo: { type: "command", command: "undo", label: "Undo" },
}
const ROWS: Record<Surface, string[][]> = {
  status_card: [["interrupt"], ["qa", "update"], ["stop_chat"], ["open_app"]],
  turn_card: [["diff", "continue", "qa", "update", "stop"]],
}

/** A rule the file breaks. The message never holds a value of the file, only names of keys and ids. */
class Bad extends Error {}
const bad = (path: string, rule: string): never => {
  throw new Bad(path ? `${path}: ${rule}` : rule)
}

const object = (v: unknown, path: string): Record<string, unknown> =>
  isObject(v) ? v : bad(path, "must be an object")

/** A part that can be left out, but is an object when it is there. */
const part = (o: Record<string, unknown>, key: string, path: string) =>
  key in o ? object(o[key], path) : {}

const keys = (o: Record<string, unknown>, path: string, known: string[]) => {
  for (const k of Object.keys(o)) {
    if (known.includes(k)) continue
    // a key that is not a plain word may be text pasted in the wrong place
    if (/^\w{1,24}$/.test(k))
      bad(path ? `${path}.${k}` : k, `unknown key (${known.join(", ")})`)
    bad(path, `unknown key (${known.join(", ")})`)
  }
}

const oneOf = <const T extends string>(
  v: unknown,
  path: string,
  list: readonly T[],
): T =>
  list.includes(v as T)
    ? (v as T)
    : bad(path, `must be one of ${list.join(", ")}`)

const line = (v: unknown, path: string, max: number): string =>
  typeof v === "string" &&
  v.trim() !== "" &&
  [...v].length <= max &&
  !/[\p{Cc}\u2028\u2029]/u.test(v)
    ? v
    : bad(path, `must be one line of 1 to ${max} characters`)

/** A list without repeats, each value one of `list`. */
const some = <T extends string>(
  v: unknown,
  path: string,
  list: readonly T[],
): T[] => {
  if (!Array.isArray(v)) return bad(path, "must be a list")
  const out = v.map((x, i) => oneOf(x, `${path}[${i}]`, list))
  return new Set(out).size === out.length
    ? out
    : bad(path, "names a value twice")
}

const isEmoji = (v: unknown) =>
  typeof v === "string" &&
  v.length <= 32 &&
  [...new Intl.Segmenter().segment(v)].length === 1 &&
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(v)

const isLink = (v: unknown) => {
  if (typeof v !== "string" || v.length > 2048 || !URL.canParse(v)) return false
  const u = new URL(v)
  return u.protocol === "https:" && !u.username && !u.password
}

/** Fixed choices: the value of the one picked is the whole text or argument. */
function askOf(
  v: unknown,
  path: string,
  value: (v: unknown, path: string) => string,
): Ask {
  const o = object(v, path)
  keys(o, path, ["question", "choices"])
  const at = path + ".choices"
  const list = o.choices
  if (!Array.isArray(list) || list.length < 2 || list.length > 8)
    return bad(at, "must be a list of 2 to 8 choices")
  return {
    question: line(o.question, path + ".question", 200),
    choices: list.map((c: unknown, i) => {
      const p = `${at}[${i}]`
      const x = object(c, p)
      keys(x, p, ["label", "value"])
      return {
        label: line(x.label, p + ".label", 24),
        value: value(x.value, p + ".value"),
      }
    }),
  }
}

const textOf = (v: unknown, path: string): string =>
  typeof v === "string" && v.trim() && v.length <= 2000
    ? v
    : bad(path, "must be 1 to 2000 characters")

/** `confirm: true`, left out where it changes nothing: a fingerprint holds only what the action does. */
function confirmOf(
  o: Record<string, unknown>,
  path: string,
  own: boolean,
): { confirm?: true } {
  const v = o.confirm
  if (v === undefined) return {}
  if (typeof v !== "boolean") return bad(path + ".confirm", "true or false")
  if (v && o.ask !== undefined)
    return bad(path + ".confirm", "ask already asks first")
  return v && !own ? { confirm: true } : {}
}

function options(
  o: Record<string, unknown>,
  path: string,
  type: Action["type"],
): Action {
  if (type === "prompt") {
    const { text, ask, delivery } = o
    if (ask !== undefined && text !== undefined)
      bad(path + ".ask", "goes in place of text, not with it")
    return {
      type,
      ...(ask === undefined
        ? { text: textOf(text, path + ".text") }
        : { ask: askOf(ask, path + ".ask", textOf) }),
      ...(delivery === undefined
        ? {}
        : {
            delivery: oneOf(delivery, path + ".delivery", ["steer", "queue"]),
          }),
      ...confirmOf(o, path, false),
    }
  }
  if (type === "command") {
    const command = oneOf(o.command, path + ".command", COMMANDS)
    const arg = (v: unknown, p: string) => line(v, p, 200)
    for (const k of ["args", "ask"])
      // an agent can have looser permissions, so its list is always shown
      if (command === "agent" && o[k] !== undefined)
        bad(`${path}.${k}`, "agent takes no argument")
    if (o.ask !== undefined && o.args !== undefined)
      bad(path + ".ask", "goes in place of args, not with it")
    return {
      type,
      command,
      ...(o.args === undefined ? {} : { args: arg(o.args, path + ".args") }),
      ...(o.ask === undefined ? {} : { ask: askOf(o.ask, path + ".ask", arg) }),
      ...confirmOf(o, path, command === "undo"),
    }
  }
  if (type === "control") {
    const control = oneOf(o.control, path + ".control", CONTROLS)
    return { type, control, ...confirmOf(o, path, control === "interrupt") }
  }
  if ((o.to === undefined) === (o.url === undefined))
    bad(path, "needs either to or url")
  if (o.to !== undefined)
    return { type, to: oneOf(o.to, path + ".to", ["app"]) }
  return isLink(o.url)
    ? { type, url: o.url as string }
    : bad(path + ".url", "must be an https link without a user or password")
}

function entry(id: string, v: unknown): Omit<Entry, "tap" | "print"> {
  const path = "actions." + id
  const o = object(v, path)
  const type = oneOf(o.type, path + ".type", TYPES)
  keys(o, path, ["type", "label", "icon", "when", ...OPTIONS[type]])
  const label = line(o.label, path + ".label", 24)
  if (o.icon !== undefined && !isEmoji(o.icon))
    bad(path + ".icon", "must be one emoji")
  const when = o.when === undefined ? [] : some(o.when, path + ".when", WHEN)
  if (when.includes("busy") && when.includes("idle"))
    bad(path + ".when", "busy and idle never hold together")
  const action = options(o, path, type)
  const stops = action.type === "control" && action.control === "stop_chat"
  if (id === "stop_chat" && !stops)
    bad(path, "can change only its label and icon")
  if (id === "stop_chat" && o.confirm !== undefined)
    bad(path + ".confirm", "stop_chat never asks first")
  if (RESERVED.has(id) && !runs(action, ALIASES[id] ?? id))
    bad(path, "the id is the name of a command, so it must run that command")
  if (id === "stop_chat" && o.when !== undefined)
    bad(path + ".when", "stop_chat is always shown while chat is on")
  if (id !== "stop_chat" && stops)
    bad(path + ".control", "only the action stop_chat can be this control")
  return { id, label: o.icon ? `${o.icon} ${label}` : label, when, action }
}

/** Whether the action is what the command of this name does. */
const runs = (a: Action, name: string) =>
  (a.type === "command" && a.command === name) ||
  (a.type === "control" && a.control === name)

/** The items of the list after "/": names of commands, and actions that a typed message can stand for. */
function commandList(
  v: unknown,
  actions: ReadonlyMap<string, Entry>,
): string[] | undefined {
  const path = "surfaces.command_list"
  const o = object(v, path)
  keys(o, path, ["items"])
  const items = o.items
  if (items === undefined) return undefined
  if (!Array.isArray(items) || items.length > 40)
    return bad(path + ".items", "must be a list of at most 40 names")
  const seen = new Set<string>()
  return items.map((id: unknown, i) => {
    const at = `${path}.items[${i}]`
    if (typeof id !== "string" || !ID.test(id)) return bad(at, ID_RULE)
    if (seen.has(id)) return bad(at, `"${id}" is already in the list`)
    seen.add(id)
    if (NAMES.has(id)) return id
    const a = actions.get(id)?.action
    if (!a) return bad(at, `no command or action "${id}"`)
    if (
      a.type === "open" ||
      // interrupt keeps its own name, which only the owner can type
      (a.type === "control" && a.control !== "stop")
    )
      return bad(at, `"${id}" cannot be a command`)
    return id
  })
}

/** What can never be opened to the group, whatever the file says. */
const locked = (a: Action) =>
  (a.type === "control" && a.control === "interrupt") ||
  (a.type === "command" && a.command === "agent")

/** Who can tap each action. A value that cannot be read means the owner: refusing the file would keep settings that may be wider. */
function taps(
  v: unknown,
  actions: ReadonlyMap<string, { action: Action }>,
  warnings: string[],
): (id: string) => Tap {
  const closed = (path: string, why: string) => {
    warnings.push(`${path}: ${why}, so only the owner can tap`)
    return "owner" as const
  }
  const value = (x: unknown, path: string): Tap =>
    x === "owner" || x === "group" ? x : closed(path, "not owner or group")
  if (v === undefined) return () => "owner"
  if (!isObject(v)) {
    const t = closed("tap", "not an object")
    return () => t
  }
  keys(v, "tap", ["default", "actions"])
  const one = v.actions === undefined ? {} : v.actions
  if (!isObject(one)) {
    const t = closed("tap.actions", "not an object")
    return () => t
  }
  const all =
    v.default === undefined ? "owner" : value(v.default, "tap.default")
  const own = new Map<string, Tap>()
  for (const [id, x] of Object.entries(one)) {
    const a = actions.get(id)
    if (!a)
      return bad(
        ID.test(id) ? "tap.actions." + id : "tap.actions",
        "no action with this id",
      )
    const path = "tap.actions." + id
    const t = value(x, path)
    own.set(
      id,
      t === "group" && locked(a.action)
        ? closed(path, "this action cannot be opened")
        : t,
    )
  }
  return (id) =>
    own.get(id) ?? (locked(actions.get(id)!.action) ? "owner" : all)
}

function rows(
  v: unknown,
  path: string,
  surface: Surface,
  actions: ReadonlyMap<string, unknown>,
): string[][] {
  if (!Array.isArray(v) || v.length > 6)
    return bad(path, "must be a list of at most 6 rows")
  const seen = new Set<string>()
  const out = v.map((r, i) => {
    if (!Array.isArray(r) || r.length < 1 || r.length > 5)
      return bad(`${path}[${i}]`, "must be a list of 1 to 5 action ids")
    return r.map((id: unknown, j) => {
      const at = `${path}[${i}][${j}]`
      if (typeof id !== "string" || !ID.test(id)) return bad(at, ID_RULE)
      if (!actions.has(id)) return bad(at, `no action "${id}"`)
      if (seen.has(id)) return bad(at, `"${id}" is already on this card`)
      if (id === "stop_chat" && surface !== "status_card")
        return bad(at, "stop_chat is only on the status card")
      seen.add(id)
      return id
    })
  })
  if (surface !== "status_card" || seen.has("stop_chat")) return out
  if (out.length === 6)
    bad(path, "no room for stop_chat: name it, or use at most 5 rows")
  return [...out, ["stop_chat"]]
}

function build(v: unknown, warnings: string[]): Buttons {
  const o = object(v, "")
  if (o.version !== 1) bad("version", "must be 1 (this bridge reads version 1)")
  keys(o, "", ["version", "actions", "tap", "surfaces"])
  const given = part(o, "actions", "actions")
  const ids = Object.keys(given)
  if (ids.length > 40) bad("actions", "at most 40")
  if (!ids.every((id) => ID.test(id))) bad("actions", ID_RULE)
  const parts = new Map(
    Object.entries({ ...ACTIONS, ...given }).map(([id, a]) => [
      id,
      entry(id, a),
    ]),
  )
  const tapOf = taps(o.tap, parts, warnings)
  const actions = new Map<string, Entry>()
  for (const [id, e] of parts) {
    const tap = tapOf(id)
    const does = JSON.stringify(
      Object.entries({ ...e.action, tap }).sort(([a], [b]) => (a < b ? -1 : 1)),
    )
    const print = createHash("sha256").update(does).digest("hex").slice(0, 12)
    actions.set(id, { ...e, tap, print })
  }
  const s = part(o, "surfaces", "surfaces")
  if ("app_session" in s) bad("surfaces.app_session", LATER)
  keys(s, "surfaces", ["status_card", "turn_card", "command_list"])
  const status = part(s, "status_card", "surfaces.status_card")
  keys(status, "surfaces.status_card", ["rows", "fields"])
  const turn = part(s, "turn_card", "surfaces.turn_card")
  keys(turn, "surfaces.turn_card", ["rows"])
  const placed = (surface: Surface, r: unknown) =>
    rows(
      r === undefined ? ROWS[surface] : r,
      `surfaces.${surface}.rows`,
      surface,
      actions,
    )
  const commands =
    s.command_list === undefined
      ? undefined
      : commandList(s.command_list, actions)
  return {
    actions,
    ...(commands && { commands }),
    rows: {
      status_card: placed("status_card", status.rows),
      turn_card: placed("turn_card", turn.rows),
    },
    fields:
      status.fields === undefined
        ? FIELDS
        : some(status.fields, "surfaces.status_card.fields", FIELDS),
  }
}

export const DEFAULTS: Buttons = build({ version: 1 }, [])

/** Reads the file's text: the settings, or the first rule it breaks. Never throws. */
export function parseButtons(
  text: string,
): { buttons: Buttons; warnings: string[] } | { error: string } {
  if (text.length > MAX_FILE) return { error: TOO_BIG }
  let v: unknown
  try {
    v = parseJsonc(text)
  } catch {
    return { error: "the file is not valid JSON" }
  }
  try {
    const warnings: string[] = []
    return { buttons: build(v, warnings), warnings }
  } catch (err) {
    return { error: err instanceof Bad ? err.message : "cannot be read" }
  }
}

/** Whether the action sends the session a message, which a card does only with chat on. */
export const sends = (a: Action): boolean =>
  a.type === "prompt" ||
  (a.type === "command" && (a.command === "qa" || a.command === "update"))

/** Whether a tap shows a question before anything runs. Interrupt and undo have their own. */
export const asks = (a: Action): boolean =>
  ("ask" in a && !!a.ask) || ("confirm" in a && !!a.confirm)

/** Why the button is not shown, and does nothing when tapped, in this state. */
export function unmet(e: Entry, f: Facts): string | undefined {
  if (
    !f.chat &&
    (e.when.includes("chat") || e.id === "stop_chat" || sends(e.action))
  )
    return "Chat is off for this session."
  if (!f.busy && e.when.includes("busy")) return "Nothing is running."
  if (f.busy && e.when.includes("idle")) return "The session is working."
  if (!f.stuck && e.when.includes("stuck")) return "The session is not stuck."
  return undefined
}

/** The rows of a card in this state, without the rows that are then empty. */
export const rowsOf = (b: Buttons, surface: Surface, f: Facts): Entry[][] =>
  b.rows[surface]
    .map((r) => r.map((id) => b.actions.get(id)!).filter((e) => !unmet(e, f)))
    .filter((r) => r.length > 0)

/** What a button carries: its action and what that action did when the card was drawn. */
export const refOf = (e: Entry): string => `${e.id}:${e.print}`

/** The action of a button, unless it is gone or does something else now. */
export function lookup(b: Buttons, ref: string): Entry | undefined {
  const [id, print] = ref.split(":")
  const e = b.actions.get(id)
  return e && e.print === print ? e : undefined
}
