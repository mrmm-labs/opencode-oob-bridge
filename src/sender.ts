import { filterSecrets } from "./filter.ts"
import { isObject, truncate } from "./util.ts"

/** Who a prompt came from, whatever channel carried it. Nothing here ever names the operator. */
export type Sender = {
  name: string
  place?: string
  channel?: string
  /** The host was seen carrying the send out. Otherwise the prompt only says so of itself. */
  proven: boolean
}

/** What a prompt says of its sender: a session of this host, or a name from any other channel. */
export type Claim =
  | { sessionID: string }
  | { name: string; place?: string; channel?: string }

const MAX_NAME = 60
const BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/
const HIDDEN = /[\p{Cc}\p{Cf}]/gu

/** One line with no hidden characters and no separator of ours, so a name cannot imitate another line. */
function word(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined
  const s = filterSecrets(v)
    .split(BREAK)
    .join(" ")
    .replace(HIDDEN, "")
    .replace(/·/g, "-")
    .replace(/\s+/g, " ")
    .trim()
  return s ? truncate(s, MAX_NAME) : undefined
}

/**
 * Reads a prompt's metadata. `sessionOrigin` is written by OpenCode's own send tool, `sender` by any
 * other channel; a program that calls the API can write both, so neither proves anything.
 */
export function claimOf(metadata: unknown): Claim | undefined {
  if (!isObject(metadata)) return undefined
  const { sessionOrigin: o, sender: s } = metadata
  if (isObject(o) && typeof o.sessionID === "string" && o.sessionID)
    return { sessionID: o.sessionID }
  const name = isObject(s) ? word(s.name) : undefined
  if (!isObject(s) || !name) return undefined
  return { name, place: word(s.place), channel: word(s.channel) }
}

/** The sender as a session of this host: `title` is unset when the host does not know it. */
export function agentSession(
  title: string | undefined,
  known: boolean,
  proven: boolean,
): Sender {
  return {
    name: known ? (word(title) ?? "untitled session") : "unknown session",
    place: known ? "this Mac" : undefined,
    channel: "OpenCode",
    proven,
  }
}

/** The message a chat gets for a prompt it did not send; lines after the first are marked as the prompt's own. */
export function promptLine(sender: Sender | undefined, text: string): string {
  const who = sender
    ? [
        (sender.proven ? "🤖 " : "❔ Says it is: ") + "Agent",
        sender.name,
        sender.place,
        sender.channel && "through " + sender.channel,
      ]
        .filter(Boolean)
        .join(" · ")
    : "🖥 At this Mac · sender not proven"
  const body = text
    .split(BREAK)
    .map((l) => l.replace(/[^\P{Cf}\u200d]/gu, ""))
    .join("\n│ ")
  return who + ": " + body
}

/** The id the host gives its tool for prompting another session. */
const SEND_TOOL = "opencode_session_prompt"
const SEND_TTL_MS = 2 * 60_000

type Send = { from: string; to: string; text: string; at: number }

/** The sends of agents the host is carrying out, as its tool hooks tell them. */
export class AgentSends {
  private list: Send[] = []
  private readonly now: () => number

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  private read(call: unknown): Send | undefined {
    if (!isObject(call) || call.tool !== SEND_TOOL || !isObject(call.input))
      return undefined
    const { sessionID: to, text } = call.input
    const from = call.sessionID
    if (
      typeof from !== "string" ||
      typeof to !== "string" ||
      typeof text !== "string"
    )
      return undefined
    return { from, to, text, at: this.now() }
  }

  before(call: unknown): void {
    const s = this.read(call)
    if (s) this.list.push(s)
  }

  /** A send that was refused or failed proves nothing later. */
  after(call: unknown): void {
    const s = this.read(call)
    if (s && isObject(call) && call.status === "error")
      this.take(s.from, s.to, s.text)
  }

  /** Whether this prompt is one an agent sent. Each send counts for one prompt. */
  take(from: string, to: string, text: string): boolean {
    this.list = this.list.filter((s) => this.now() - s.at < SEND_TTL_MS)
    const i = this.list.findIndex(
      (s) => s.from === from && s.to === to && s.text === text,
    )
    if (i >= 0) this.list.splice(i, 1)
    return i >= 0
  }
}
