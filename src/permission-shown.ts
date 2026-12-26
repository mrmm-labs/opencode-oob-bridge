/** What a permission request holds, as the lines a person reads before answering. Every transport decides with it. */
import { isDeepStrictEqual } from "node:util"

import { filterSecrets } from "./filter.ts"
import { isObject } from "./util.ts"

type Check = (v: unknown) => boolean
const text: Check = (v) => typeof v === "string"
const named: Check = (v) => typeof v === "string" && v.trim() !== ""
const flag: Check = (v) => typeof v === "boolean"
const number: Check = (v) => typeof v === "number"
const listOf =
  (item: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(item)

const SOURCE = ["type", "messageID", "id"]

/** Every field of a request that is shown, or that only says where it came from. Any other is not known. */
const FIELDS = new Map<string, Check>([
  ["id", text],
  ["sessionID", text],
  [
    "source",
    (v) =>
      isObject(v) &&
      Object.entries(v).every(([k, x]) => SOURCE.includes(k) && text(x)),
  ],
  ["action", named],
  ["resources", listOf(named)],
  // an empty pattern only costs "always"
  ["save", listOf(text)],
  ["message", text],
  ["metadata", isObject],
])

/** The parts of a tool's input that OpenCode's tools send along. Each is shown. */
const INPUT = new Map<string, Check>([
  ["input", isObject],
  ["url", text],
  ["format", text],
  ["timeout", number],
  ["query", text],
  ["root", text],
  ["path", text],
  ["include", text],
  ["hidden", flag],
  ["literal", flag],
  ["caseSensitive", flag],
  ["limit", number],
  ["server", text],
  ["uri", text],
  ["filepath", text],
  ["parentDir", text],
  ["prompt", text],
  ["images", listOf(text)],
  ["model", text],
])
/** Every part a tool always sends when all of its input is in the request. A tool that is not here must send `input`. */
const SENT = new Map<unknown, string[]>([
  ["webfetch", ["url", "format"]],
  ["websearch", ["query"]],
  ["glob", ["root"]],
  ["grep", ["root"]],
  ["opencode_read_mcp_resource", ["server", "uri"]],
  ["experimental_image_generate", ["prompt", "model"]],
  ["generate_image", ["prompt", "model"]],
])
const CHANGES = ["diff", "files", "patch"]
/** Their tools name them as the resource too. */
const IN_RESOURCES = ["url", "query", "model"]

const CHANGE = "the change is not shown"
const UNKNOWN = "it has a part the bridge does not know"
const NO_INPUT = "the bridge cannot tell if all of its input was sent"
const SHELL = "folder, timeout and background are not sent by OpenCode"
/** What OpenCode leaves out of the request of a tool. */
const NOT_SENT = new Map<unknown, string>([
  ["bash", SHELL],
  ["shell", SHELL],
  ["read", "offset and limit are not sent by OpenCode"],
  // reading a file of a skill asks the same as loading the skill
  ["skill", "OpenCode does not say if one of the skill's files is read"],
  ["subagent", "the prompt is not sent by OpenCode"],
  ["external_directory", "what is done in the folder is not sent by OpenCode"],
])
export const MASKED = "a value was masked"

export const HIDES = "it has a line break or a character that cannot be seen"

/**
 * Seen is a letter, a number, punctuation, a symbol, U+0020 or an emoji of the standard set, which is matched first with
 * its joiners and selectors (one spelled with tag characters is not). All else is unseen, a combining mark too: a pile
 * of them looks like one. So are the characters of the seen categories that are drawn blank: the four that are default
 * ignorable (the Hangul fillers), the empty Braille pattern, the object replacement character, the two blank
 * hieroglyphs and the null notehead. And so are those that macOS draws without a width, over the one before: the high
 * hamza, a Tibetan sign, a Mongolian vowel sign and most Arabic dots and marks. Built from text: the compiler's target
 * has no `v` flag.
 */
const UNSEEN = new RegExp(
  String.raw`([\p{RGI_Emoji}--\p{RGI_Emoji_Tag_Sequence}])|[^\p{L}\p{N}\p{P}\p{S}\u0020]|[\p{DI}\u2800\ufffc\u{13441}\u{13442}\u{1d159}\u0674\u0f88\u1843\ufbb2\ufbb4-\ufbbb\ufbbd-\ufbbf\ufbc1]`,
  "gv",
)
const swap = (s: string, to: (c: string) => string) =>
  s.replace(UNSEEN, (c, emoji?: string) => emoji ?? to(c))
const escaped = (s: string) =>
  swap(s, (c) =>
    c
      .split("")
      .map((u) => `\\u${u.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
  )
export const hides = (s: string) => escaped(s) !== s
/** An unseen character inside or next to a secret, or its escape, can hide the secret's shape. */
const secretIn = (s: string) =>
  [s, escaped(s), swap(s, () => ""), swap(s, () => " ")].some(
    (f) => filterSecrets(f) !== f,
  )
/** The text with what cannot be seen written out. Text without any stays as it is. */
export const visible = (s: string) =>
  !hides(s) ? s : secretIn(s) ? "***" : escaped(s)

/** The value as one line of JSON, and whether it holds a secret or what JSON leaves unseen; undefined when JSON cannot say all of it. */
function line(key: string, value: unknown) {
  const forms: string[] = []
  let json: string
  try {
    json = JSON.stringify(value, (_k, v) => {
      if (typeof v === "string") forms.push(v)
      return v
    })
    if (!isDeepStrictEqual(JSON.parse(json), value)) return undefined
  } catch {
    return undefined
  }
  const shown = `${key}: ${escaped(json)}`
  // JSON quoted inside JSON hides a secret's shape behind its backslashes
  const bare = json.replace(/\\+(u[0-9a-f]{4}|[bfnrt])?/g, (_m, c) =>
    c ? " " : "",
  )
  const secret = [...forms, `${key}: ${json}`, bare].some(secretIn)
  return {
    shown: secret ? `${key}: ***` : shown,
    secret,
    unseen: hides(json),
  }
}

export type PermissionShown = {
  action: string
  resources: string[]
  message?: string
  /** The tool's input, as far as the resources do not already say it. */
  input: string[]
  /** All that "always" would keep allowing; empty when that cannot be said, so it is not offered. */
  always: string[]
  /** Why the request can only be rejected. */
  why?: string
}

export function permissionShown(request: object): PermissionShown {
  const d = request as Record<string, unknown>
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []
  const resources = strings(d.resources).filter(named)
  const save = FIELDS.get("save")!(d.save) ? strings(d.save) : []
  const parts = Object.entries(isObject(d.metadata) ? d.metadata : {}).filter(
    ([, v]) => v !== undefined,
  )
  let unknown =
    !named(d.action) ||
    Object.entries(d).some(([k, v]) => v !== undefined && !FIELDS.get(k)?.(v))
  const message =
    typeof d.message === "string" && d.message ? d.message : undefined
  let secret = false
  let unseen = [
    named(d.action) ? (d.action as string) : "",
    ...resources,
    ...save,
    message ?? "",
    ...parts.map(([k]) => k),
  ].some(hides)
  const input: string[] = []
  for (const [key, value] of parts) {
    if (IN_RESOURCES.includes(key) && resources.includes(value as string))
      continue
    const l = INPUT.get(key)?.(value) ? line(key, value) : undefined
    if (!l) unknown = true
    else {
      input.push(l.shown)
      secret ||= l.secret
      unseen ||= l.unseen
    }
  }
  const sent = (key: string) => parts.some(([k]) => k === key)
  const all =
    sent("input") || (resources.length && SENT.get(d.action)?.every(sent))
  const why =
    d.action === "edit" || parts.some(([k]) => CHANGES.includes(k))
      ? CHANGE
      : unseen
        ? HIDES
        : unknown
          ? UNKNOWN
          : !all
            ? (NOT_SENT.get(d.action) ?? NO_INPUT)
            : secret
              ? MASKED
              : undefined
  return {
    action: named(d.action) ? visible(d.action as string) : "unknown",
    resources: resources.map(visible),
    ...(message ? { message: visible(message) } : {}),
    input,
    always: save.every(named) ? save.map(visible) : [],
    ...(why ? { why } : {}),
  }
}
