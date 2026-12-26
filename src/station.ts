/**
 * The station panel: asks the station programs for their cards and hands taps back to them. Nothing of a chat
 * platform is in here: a channel renders the view and says who, verified, tapped. The program that owns a station
 * makes the one-time codes, checks them and writes the audit line.
 */
import { execFile } from "node:child_process"

import { log } from "./logger.ts"

export type StationField = { k: string; v: string }
export type StationSection = { title?: string; fields: StationField[] }
export type StationCard = {
  contract: number
  station?: { id: string; name: string; platform: string }
  title: string
  at: number
  sections: StationSection[]
  actions: Array<{ label: string; row: number; code: string }>
}

/** `data` comes back through `press`; it is at most 27 characters. */
export type StationButton = { label: string; data: string; row: number }
export type StationView = {
  title: string
  at: number
  sections: StationSection[]
  buttons: StationButton[]
}
/** The channel a tap came in on and the person it verified there. */
export type Operator = { channel: string; person: string }

export type StationRun = (
  bin: string,
  args: string[],
  timeoutMs: number,
) => Promise<string>

const READ_MS = 5_000
/** Longer than the station gives its own command. */
const ACT_MS = 20_000
const CACHE_MS = 3_000
const DATA_RE = /^(?:([0-9a-f]{8}|#\d{1,2})\.([0-9a-f]{16}|o)|list)$/

const exec: StationRun = (bin, args, timeout) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 256 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    )
  })

type Entry = {
  bin: string
  id?: string
  name?: string
  offlineSince?: number
}

function parseCard(text: string): StationCard {
  const c = JSON.parse(text) as StationCard
  if (
    c?.contract !== 1 ||
    !Array.isArray(c.sections) ||
    !Array.isArray(c.actions)
  )
    throw new Error("not a station card")
  return c
}

const clock = (ms: number): string =>
  new Date(ms).toLocaleString("en-GB", {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  })

export class StationPanel {
  private readonly entries: Entry[]
  private readonly cache = new Map<string, { at: number; view: StationView }>()
  /** Running and waiting sessions, when the host of the panel can count them. */
  counts?: () => Promise<{ running: number; waiting: number }>

  private readonly run: StationRun
  private readonly now: () => number

  constructor(
    bins: string[],
    run: StationRun = exec,
    now: () => number = Date.now,
  ) {
    this.run = run
    this.now = now
    this.entries = bins.map((bin) => ({ bin }))
  }

  private key(e: Entry): string {
    return e.id ?? `#${this.entries.indexOf(e)}`
  }

  private name(e: Entry): string {
    return e.name ?? `station ${this.entries.indexOf(e) + 1}`
  }

  private find(sid: string): Entry | undefined {
    return this.entries.find(
      (e, i) => e.id === sid || (e.id === undefined && sid === `#${i}`),
    )
  }

  /** One station is shown at once; with several, a list of them first. */
  async open(who: Operator): Promise<StationView> {
    if (this.entries.length === 1) return this.view(this.entries[0], who)
    // Read without a person: no codes are made, and no button of an open card is spent.
    await Promise.all(this.entries.map((e) => this.read(e, [])))
    return {
      title: "Stations",
      at: this.now(),
      sections: [
        {
          fields: this.entries.map((e) => ({
            k: this.name(e),
            v: e.offlineSince
              ? `offline since ${clock(e.offlineSince)}`
              : "online",
          })),
        },
      ],
      buttons: this.entries.map((e, i) => ({
        label: this.name(e),
        data: `${this.key(e)}.o`,
        row: i + 1,
      })),
    }
  }

  /** A tapped button: what to say about it, and the view to put in its place. Nothing when the data is not one. */
  async press(
    who: Operator,
    data: string,
  ): Promise<{ toast: string; view?: StationView }> {
    const m = DATA_RE.exec(data)
    if (!m) return { toast: "Unknown button." }
    if (data === "list") return { toast: "", view: await this.open(who) }
    const e = this.find(m[1])
    if (!e) return { toast: "That station is not known; nothing was done." }
    if (m[2] === "o") return { toast: "", view: await this.view(e, who) }
    let toast: string
    try {
      const out = JSON.parse(
        await this.run(
          e.bin,
          ["tap", "-channel", who.channel, "-person", who.person, m[2]],
          ACT_MS,
        ),
      ) as { ok?: unknown; message?: unknown }
      toast = String(out.message ?? "")
      log(
        "station_tap",
        { station: e.id, ok: out.ok === true },
        out.ok === true ? "info" : "warn",
      )
      if (out.ok !== true) toast = `⚠ ${toast}`
    } catch {
      log(
        "station_tap",
        { station: e.id, ok: false, reason: "unreachable" },
        "warn",
      )
      // Never tried again and never queued: the person taps again if they still want it.
      toast = `⚠ ${this.name(e)} did not answer; it may not have been done.`
    }
    this.cache.clear()
    return { toast, view: await this.view(e, who) }
  }

  private async read(
    e: Entry,
    who: string[],
  ): Promise<StationCard | undefined> {
    try {
      const card = parseCard(await this.run(e.bin, ["card", ...who], READ_MS))
      if (card.station) {
        e.id = card.station.id
        e.name = card.station.name
      }
      e.offlineSince = undefined
      return card
    } catch {
      e.offlineSince ??= this.now()
      return undefined
    }
  }

  private async view(e: Entry, who: Operator): Promise<StationView> {
    const cacheKey = `${e.bin}\n${who.channel}\n${who.person}`
    const hit = this.cache.get(cacheKey)
    if (hit && this.now() - hit.at < CACHE_MS) return hit.view
    const [card, usage, counts] = await Promise.all([
      this.read(e, ["-channel", who.channel, "-person", who.person]),
      this.usage(),
      this.counts?.().catch(() => undefined),
    ])
    const back: StationButton[] =
      this.entries.length > 1
        ? [{ label: "← Stations", data: "list", row: 99 }]
        : []
    const refresh = { label: "🔄 Refresh", data: `${this.key(e)}.o`, row: 0 }
    const sections: StationSection[] = card
      ? [...card.sections]
      : [
          {
            fields: [
              { k: "Status", v: `offline since ${clock(e.offlineSince!)}` },
            ],
          },
        ]
    if (card && counts)
      sections.push({
        fields: [
          {
            k: "Sessions",
            v: `${counts.running} running, ${counts.waiting} waiting`,
          },
        ],
      })
    const view: StationView = {
      title: this.name(e),
      at: this.now(),
      // Usage is per account, not per station: it is asked once, of the first station that answers.
      sections: [...sections, ...usage],
      buttons: [
        refresh,
        ...(card?.actions ?? []).map((a) => ({
          label: a.label,
          data: `${this.key(e)}.${a.code}`,
          row: a.row,
        })),
        ...back,
      ],
    }
    this.cache.set(cacheKey, { at: this.now(), view })
    return view
  }

  private async usage(): Promise<StationSection[]> {
    for (const e of this.entries) {
      try {
        const card = parseCard(await this.run(e.bin, ["usage"], READ_MS))
        return card.sections.map((s) => ({ ...s, title: card.title }))
      } catch {}
    }
    return []
  }
}
