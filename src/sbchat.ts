/**
 * The operator's chat under `sb`: commands, picks, typed follow-ups and receipts. What a command may do is
 * decided by `Commands.run`, the same guard path the connectors use.
 */
import { randomUUID } from "node:crypto"

import type { CardCommand } from "./bridge.ts"
import { Refused } from "./core/actions.ts"
import type { Connector, Inbound, Outcome } from "./connectors/types.ts"
import { filterSecrets } from "./filter.ts"

/** The reader of the commands that act on no session. */
export const SESSIONLESS = "link"

const CARD = new Set(["diff", "continue", "qa", "update", "stop"])
const MAX_OPTIONS = 12
const MORE = "More…"
const MAX_OPTION = 200
const MAX_TEXT = 4000
const MAX_ARGS = 4000
const MAX_MENUS = 100
/** The last line of a card that has none of its own. */
const CLOSED = { ok: true, text: "✅ Closed. This tap did nothing." }

/** The one place outside a session's topic that a reply can name; any other value is ignored. */
type Place = "general" | undefined

type Menu = {
  session: string
  /** Where the command was typed: its later steps are answered there too. */
  place: Place
  command: string
  /** An alert has one button, a control of the connector: not a flow of the commands. */
  kind: "pick" | "reply" | "alert"
  /** The offered label to the value the command knows. */
  choices: Map<string, string>
  /** The id of the command's own menu, where this one shows a later page of it. */
  token?: string
  /** Publishes the page after this one. */
  more?: () => Promise<void>
  /** The chat messages a menu holds back, for their receipts. */
  messages?: string[]
  /** The message it holds back is on its way, so nothing is left to choose. */
  sending?: boolean
}

export type ChatDeps = {
  run: (m: Inbound, ch: Connector) => Promise<Outcome | undefined>
  ch: Connector
  /** `silent` says it for this one; without it the kind of the event decides. */
  publish: (
    type: string,
    data: Record<string, unknown>,
    silent?: boolean,
  ) => Promise<unknown>
  /** Whether the core takes a reply that closes an earlier card in place. */
  closes: () => Promise<boolean>
  log: (event: string, fields?: Record<string, unknown>) => void
}

const cut = (s: string, max: number) =>
  s.length <= max ? s : s.slice(0, max - 1) + "…"

export function sbChat(d: ChatDeps) {
  const menus = new Map<string, Menu>()
  /** The last line of the cards that are over, for a late tap on one. */
  const lines = new Map<string, { ok: boolean; text: string }>()

  // no topic links here: the session is named
  const shown = (out: { ok: boolean; text: string }) =>
    cut(
      filterSecrets(out.text.replace(/\{topic:([^}]*)\}/g, "$1")) ||
        (out.ok ? "Done." : "That did not work."),
      MAX_TEXT,
    )

  const ended = (id: string, line = CLOSED) => {
    lines.delete(id)
    lines.set(id, line)
    if (lines.size > MAX_MENUS) lines.delete(lines.keys().next().value!)
  }

  /** Turns a card into its last line, without buttons. False when the core cannot or did not take it. */
  const settle = async (
    id: string,
    card: Pick<Menu, "session" | "command" | "place">,
    out: { ok: boolean; text: string },
  ) => {
    if (!(await d.closes())) return false
    const { session, command, place } = card
    ended(id, { ok: out.ok, text: out.text })
    try {
      await d.publish("local.opencode.command.reply", {
        ...(session && session !== SESSIONLESS ? { session } : {}),
        id: randomUUID(),
        command,
        ok: out.ok,
        text: shown(out),
        edit_of: id,
        ...(place ? { place } : {}),
      })
    } catch {
      d.log("sb_reply_failed", { session, command })
      return false
    }
    return true
  }

  const inbound = (
    session: string,
    name: string,
    args: string,
    token?: string,
  ): Inbound => ({
    kind: "command",
    id: randomUUID(),
    time: Math.floor(Date.now() / 1000),
    sessionKey: session === SESSIONLESS || !session ? undefined : session,
    text: "",
    from: { connector: "sb", chat: "operator" },
    command: { name, args },
    token,
  })

  const reply = async (
    session: string,
    command: string,
    place: Place,
    out: Outcome | undefined,
    message?: string,
    from = 0,
  ) => {
    out ??= { ok: false, text: "This command does not run here." }
    let options: string[] | undefined
    let freeText = false
    const token = out.menu?.id ?? out.ask?.id ?? randomUUID()
    const id = from ? randomUUID() : token
    if (out.menu) {
      const { choices } = out.menu
      const twice = (l: string) =>
        choices.filter((c) => c.label === l).length > 1
      const offered = new Map(
        choices.map((c) => [
          cut(
            filterSecrets(twice(c.label) ? `${c.label} (${c.value})` : c.label),
            MAX_OPTION,
          ),
          c.value,
        ]),
      )
      const all = [...offered]
      const first = (!from && out.menu.first) || MAX_OPTIONS
      const room = from ? MAX_OPTIONS : first
      const paged = all.length - from > room
      const shown = all.slice(
        from,
        paged ? from + Math.min(room, MAX_OPTIONS - 1) : undefined,
      )
      options = shown.map(([label]) => label)
      if (paged) {
        options.push(MORE)
        offered.set(MORE, MORE)
      }
      // a typed value picks one too, whichever page shows it
      if (paged || from) {
        freeText = true
        for (const c of choices) offered.set(c.value, c.value)
      }
      const next = from + shown.length
      keep(id, {
        session,
        place,
        command,
        kind: "pick",
        choices: offered,
        messages: message ? [message] : undefined,
        token,
        ...(paged && {
          more: () => reply(session, command, place, out, message, next),
        }),
      })
    } else if (out.ask) {
      freeText = true
      keep(id, { session, place, command, kind: "reply", choices: new Map() })
    }
    try {
      await d.publish("local.opencode.command.reply", {
        ...(session && session !== SESSIONLESS ? { session } : {}),
        id,
        command,
        ok: out.ok,
        text: shown(out),
        ...(options ? { options } : {}),
        ...(freeText ? { free_text: true } : {}),
        ...(place ? { place } : {}),
      })
    } catch {
      d.log("sb_reply_failed", { session, command })
    }
  }

  const keep = (id: string, m: Menu) => {
    // the menu of a held message goes only with its message
    const old = [...menus].filter(([, x]) => x.command !== "message")
    for (const [k] of old.slice(0, Math.max(0, old.length + 1 - MAX_MENUS)))
      menus.delete(k)
    menus.set(id, m)
  }

  /** Runs a pick or a typed follow-up of a reply this process sent. */
  const follow = async (id: string, menu: Menu, value: string) => {
    if (menu.sending) return
    if (value === MORE && menu.more) return menu.more()
    // a value that was not offered is refused, and the menu stays
    if (menu.kind === "reply" || [...menu.choices.values()].includes(value))
      menus.delete(id)
    await result(
      id,
      menu,
      value,
      await d.run(
        inbound(menu.session, menu.kind, value, menu.token ?? id),
        d.ch,
      ),
    )
  }

  /** Says what a pick did: on its own card, or below it when something more is asked. */
  const result = async (
    id: string,
    menu: Menu,
    value: string,
    out: Outcome | undefined,
  ) => {
    // a card that stays keeps its buttons, and one that took typed text has none
    if (!menus.has(id) && menu.kind !== "reply" && out) {
      const more = out.menu ?? out.ask
      const label = [...menu.choices].find(([, v]) => v === value)?.[0]
      const line = more ? { ok: true, text: `✅ ${label}` } : out
      const closed = await settle(id, menu, line)
      // the edit may be ignored, and a lost message has to be said
      const lost = menu.command === "message" && !out.ok
      if (closed && !more && !lost) return
    }
    await reply(menu.session, menu.command, menu.place, out)
  }

  return {
    reply,
    /** A line with the one button that wakes the session; it takes the place of the session's earlier one. */
    async alert(session: string, text: string, silent: boolean) {
      const id = randomUUID()
      const command = "resume"
      const old = [...menus].filter(
        ([, m]) => m.kind === "alert" && m.session === session,
      )
      const choices = new Map([["▶ Resume", command]])
      keep(id, { session, place: undefined, command, kind: "alert", choices })
      try {
        await d.publish(
          "local.opencode.command.reply",
          {
            session,
            id,
            command,
            ok: true,
            text: cut(filterSecrets(text), MAX_TEXT),
            options: [...choices.keys()],
          },
          silent,
        )
      } catch {
        menus.delete(id)
        d.log("sb_reply_failed", { session, command })
        return false
      }
      for (const [k] of old) menus.delete(k)
      return true
    },
    /** Ends a menu whose message went without a pick; undefined when it is not known. */
    end(id: string) {
      const menu = menus.get(id)
      menus.delete(id)
      return menu
    },
    settle,
    /** A card the core closes itself, such as a question's. */
    ended: (id: string) => ended(id),
    /** The message a menu holds back is being sent: a tap has nothing to do until `end`. */
    sending(id: string) {
      const menu = menus.get(id)
      if (menu) menu.sending = true
    },
    /**
     * A tap on a card that is over shows its last line again. False for a live one, when the core cannot, and for a card
     * of before a restart: that one is closed too, but what it held is lost.
     */
    async over(session: string, id: string) {
      if (menus.has(id)) return false
      const line = lines.get(id)
      const closed = await settle(
        id,
        { session, command: "message", place: undefined },
        line ?? CLOSED,
      )
      if (!line) lines.delete(id)
      return closed && !!line
    },
    /** One more message waits with the one a menu holds back. */
    async added(session: string, id: string, message: string) {
      menus.get(id)?.messages?.push(message)
      await this.receipt(session, message, "queued")
    },
    async command(c: {
      session: string
      name: string
      args: string[]
      /** A tap on a card's button, not a typed command. */
      card?: boolean
      place?: string
      onCard?: (session: string, what: CardCommand) => Promise<void>
    }) {
      const place = c.place === "general" ? c.place : undefined
      if (c.card && CARD.has(c.name) && c.onCard)
        try {
          return await c.onCard(c.session, c.name as CardCommand)
        } catch (err) {
          if (!(err instanceof Refused)) throw err
          return reply(c.session, c.name, place, {
            ok: false,
            text: err.message,
          })
        }
      // the pieces of one text, unchanged
      let args = c.args.join("")
      let name = c.name
      // the Telegram plugin's name for "/chat off"
      if (name === "chat_off") [name, args] = ["chat", "off"]
      await reply(
        c.session,
        name,
        place,
        args.length > MAX_ARGS
          ? { ok: false, text: `Too long: at most ${MAX_ARGS} characters.` }
          : await d.run(inbound(c.session, name, args), d.ch),
      )
    },
    /** True when `id` was a menu of a command, now run. */
    async pick(session: string, id: string, choice: string) {
      const menu = menus.get(id)
      if (!menu || menu.session !== session) return false
      const value = menu.choices.get(choice)
      if (menu.kind === "alert") {
        if (!value) return false
        menus.delete(id)
        const { command: _, ...tap } = inbound(session, "", "")
        await result(
          id,
          menu,
          value,
          await d.run({ ...tap, kind: "control", text: value }, d.ch),
        )
        return true
      }
      await follow(id, menu, value ?? choice)
      return true
    },
    /** True when the message was the typed follow-up to a command's reply. */
    async followUp(session: string, to: string, text: string) {
      const menu = menus.get(to)
      if (!menu || menu.session !== session || menu.kind === "alert")
        return false
      const typed = text.trim().toLowerCase()
      // a held message's choices have long labels: the word before the colon, or its value, is enough
      const choice =
        menu.choices.get(text.trim()) ??
        (menu.command === "message"
          ? [...menu.choices].find(
              ([label, v]) =>
                v === typed || label.split(":")[0]!.toLowerCase() === typed,
            )?.[1]
          : undefined)
      // other text is a message to the session
      if (menu.command === "message" && !choice) return false
      await follow(to, menu, choice ?? text)
      return true
    },
    async receipt(
      session: string,
      id: string,
      state: "sent" | "steered" | "queued" | "failed",
    ) {
      try {
        await d.publish("local.opencode.message.receipt", {
          session,
          id,
          state,
        })
      } catch {
        d.log("sb_receipt_failed", { session })
      }
    },
  }
}
