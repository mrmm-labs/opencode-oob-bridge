import { formatDuration, truncate } from "./util.ts"

export type SubStatus = "running" | "waiting" | "done" | "idle" | "error"

export type SubView = {
  icon: string
  agent: string
  desc: string
  /** Parents up to the root: 1 is a child of the root, 2 a grandchild. */
  depth: number
  status: SubStatus
  /** How long it has run (to its end when it has one). */
  ms: number
  /** What it does now while it runs, its outcome once it ended. */
  last?: string
}

const ICON: Record<SubStatus, string> = {
  running: "🟢",
  waiting: "⏳",
  done: "✅",
  idle: "💤",
  error: "❌",
}
const WORD: Record<SubStatus, string> = {
  running: "running",
  waiting: "waiting for an answer",
  done: "done",
  idle: "idle",
  error: "error",
}

export const isFinal = (s: SubStatus) =>
  s === "done" || s === "idle" || s === "error"

/** A running card's time changes the text once a minute at most; a finished one shows its exact time. */
const elapsed = (v: SubView) =>
  isFinal(v.status)
    ? formatDuration(v.ms)
    : v.ms < 60_000
      ? "under 1 min"
      : `${Math.floor(v.ms / 60_000)} min`

export function renderSub(v: SubView): { title: string; message: string } {
  const lead = v.depth > 1 ? `${"↳".repeat(v.depth - 1)} ` : ""
  const head = `${ICON[v.status]} ${WORD[v.status]} · ${elapsed(v)}`
  return {
    title: `${lead}${v.icon} ${v.agent}${v.desc ? `: ${truncate(v.desc, 80)}` : ""}`,
    message: v.last ? `${head}\n${truncate(v.last, 160)}` : head,
  }
}

/** The icon of each role OpenCode's own and the common custom agents have. */
const ROLE_ICON = {
  security: "👮",
  builder: "🔨",
  reviewer: "🧐",
  explorer: "🔎",
  investigator: "🔬",
  writer: "📝",
  general: "🤖",
} as const
type Role = keyof typeof ROLE_ICON

/** The first that a word of the agent's name starts with decides: a security reviewer is not a plain reviewer. */
const ROLE_WORDS: [RegExp, Role][] = [
  [/\bsecurity/, "security"],
  [/\bbuild/, "builder"],
  [/\breview/, "reviewer"],
  [/\b(explor|analy[sz])/, "explorer"],
  [/\binvestigat/, "investigator"],
  [/\b(writer|scribe)/, "writer"],
  [/\bgeneral/, "general"],
]

/** For a role without an icon. Its order and length are kept: they decide which name gets which. */
const POOL = [
  ..."🐙🦊🐝🦉🐢🦋🐬🦁🐧🐳🦎🐞🦜🐌🦀🐘🌵🍄🌻🍀🍋🍇🥕🌶🎈🎲🎯🎸🚀🚲⛵🔭🧲🧩🧵🔔💡📦🪁🪵",
].filter((c) => /^\p{Emoji_Presentation}$/u.test(c))

const roleOf = (name: string) => ROLE_WORDS.find(([re]) => re.test(name))?.[1]

/** The icon of an agent, from its name alone, so it is the same after a restart. `icons` has lower-case keys. */
export function roleIcon(
  agent: string,
  icons: Record<string, string> = {},
): string {
  const name = agent.toLowerCase()
  const role = roleOf(name)
  const own = [name, role].find((k) => k && Object.hasOwn(icons, k))
  if (own) return icons[own]
  if (role) return ROLE_ICON[role]
  let h = 0x811c9dc5 // FNV-1a
  for (const c of name) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193) >>> 0
  return POOL[h % POOL.length]
}

const EMOJI = new RegExp(String.raw`^\p{RGI_Emoji}$`, "v")

/** One emoji that is no status mark, so a role is never read as a status. */
export const isRoleIcon = (s: unknown): s is string =>
  typeof s === "string" &&
  EMOJI.test(s) &&
  !(Object.values(ICON) as string[]).includes(s)

const TOOL_LINES: [RegExp, string][] = [
  [/^(shell|bash)$/, "Running a command"],
  [/^execute$/, "Running a script"],
  [/^read$/, "Reading files"],
  [/^(grep|glob|list|codesearch)$/, "Searching the code"],
  [/^(edit|multiedit|write|patch|apply_patch)$/, "Editing files"],
  [/^(webfetch|websearch)$/, "Looking on the web"],
  [/^(task|subagent)$/, "Working with a subagent"],
  [/^(todowrite|todoread)$/, "Planning"],
  [/^question$/, "Asking a question"],
  [/^skill$/, "Reading a skill"],
]

/** What a tool call is in plain words. Its input is never part of it. */
export const toolLine = (tool: string): string =>
  TOOL_LINES.find(([re]) => re.test(tool))?.[1] ??
  `Using ${truncate(tool.replace(/\s+/g, " ").trim(), 40)}`

/** A session's request with who asks in front, or as it was when that would not fit. */
export const led = (lead: string | undefined, text: string, max: number) => {
  if (!lead) return text
  const all = text ? `${lead} · ${text}` : lead
  return all.length > max ? text : all
}
/** The title OpenCode gives a subagent session is the task description plus a trailing "(@agent subagent)". */
export const subDescription = (title: string | undefined): string =>
  (title ?? "").replace(/\s*\(@[^)]*subagent\)\s*$/, "").trim()

/** The last non-empty line of a text, without list or heading marks. */
export const lastLine = (text: string): string =>
  text
    .split("\n")
    .map((l) => l.replace(/^\s*(?:[#>*-]+|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
    .at(-1) ?? ""
