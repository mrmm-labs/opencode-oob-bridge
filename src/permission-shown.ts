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

const UNSEEN = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Zl}\p{Zp}\p{DI}]/gu
const escaped = (s: string) =>
  s.replace(UNSEEN, (c) =>
    c
      .split("")
      .map((u) => `\\u${u.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
  )

/** The value as one line of JSON, and whether it holds a secret; undefined when JSON cannot say all of it. */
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
  const secret = [...forms, `${key}: ${json}`, shown, bare].some(
    (s) => filterSecrets(s) !== s,
  )
  return { shown: secret ? `${key}: ***` : shown, secret }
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
  let secret = false
  const input: string[] = []
  for (const [key, value] of parts) {
    if (IN_RESOURCES.includes(key) && resources.includes(value as string))
      continue
    const l = INPUT.get(key)?.(value) ? line(key, value) : undefined
    if (!l) unknown = true
    else {
      input.push(l.shown)
      secret ||= l.secret
    }
  }
  const sent = (key: string) => parts.some(([k]) => k === key)
  const all =
    sent("input") || (resources.length && SENT.get(d.action)?.every(sent))
  const why =
    d.action === "edit" || parts.some(([k]) => CHANGES.includes(k))
      ? CHANGE
      : unknown
        ? UNKNOWN
        : !all
          ? (NOT_SENT.get(d.action) ?? NO_INPUT)
          : secret
            ? MASKED
            : undefined
  return {
    action: named(d.action) ? (d.action as string) : "unknown",
    resources,
    ...(typeof d.message === "string" && d.message
      ? { message: d.message }
      : {}),
    input,
    always: save.every(named) ? save : [],
    ...(why ? { why } : {}),
  }
}
