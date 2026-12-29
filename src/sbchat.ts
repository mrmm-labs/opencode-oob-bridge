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
const MAX_OPTION = 200
const MAX_TEXT = 4000
const MAX_ARGS = 4000
const MAX_MENUS = 100
/** As direct mode: the messages of a session that wait for its reply. */
const MAX_AWAITING = 20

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
  /** The chat message a menu holds back, for its receipt. */
  message?: string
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
  log: (event: string, fields?: Record<string, unknown>) => void
  /** Whether the core takes the receipts `received`, `done` and `ignored`. */
  marks: () => Promise<boolean>
}

type How = "sent" | "steered" | "queued" | "failed"

const cut = (s: string, max: number) =>
  s.length <= max ? s : s.slice(0, max - 1) + "…"

export function sbChat(d: ChatDeps) {
  const menus = new Map<string, Menu>()
  const awaiting = new Map<string, string[]>()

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
  ) => {
    out ??= { ok: false, text: "This command does not run here." }
    // no topic links here: the session is named
    let text = out.text.replace(/\{topic:([^}]*)\}/g, "$1")
    let options: string[] | undefined
    let freeText = false
    const id = out.menu?.id ?? out.ask?.id ?? randomUUID()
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
      if (offered.size <= MAX_OPTIONS) options = [...offered.keys()]
      else {
        // too many for buttons: named here, and a typed reply picks one
        freeText = true
        text += `\n\nReply with one of these, or send /${command} <value>:\n${choices.map((c) => c.value).join("\n")}`
        for (const c of choices) offered.set(c.value, c.value)
      }
      keep(id, {
        session,
        place,
        command,
        kind: "pick",
        choices: offered,
        message,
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
        text: cut(
          filterSecrets(text) || (out.ok ? "Done." : "That did not work."),
          MAX_TEXT,
        ),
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
    // a value that was not offered is refused, and the menu stays
    if (menu.kind === "reply" || [...menu.choices.values()].includes(value))
      menus.delete(id)
    await reply(
      menu.session,
      menu.command,
      menu.place,
      await d.run(inbound(menu.session, menu.kind, value, id), d.ch),
    )
  }

  const receipt = async (
    session: string,
    id: string,
    state: How | "received" | "done" | "ignored",
  ) => {
    try {
      await d.publish("local.opencode.message.receipt", { session, id, state })
    } catch {
      d.log("sb_receipt_failed", { session })
    }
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
        await reply(
          session,
          menu.command,
          menu.place,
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
      const choice = menu.choices.get(text.trim())
      // the menu of a held message: other text is the next message to the session
      if (menu.command === "message" && !choice) return false
      await follow(to, menu, choice ?? text)
      return true
    },
    receipt,
    /** The receipt of a message given to the session: its reply turns it into `done`. */
    async delivered(session: string, id: string, how: How) {
      await receipt(session, id, how)
      if (how === "failed") return
      const ids = awaiting.get(session) ?? []
      awaiting.delete(session)
      awaiting.set(session, [...ids, id].slice(-MAX_AWAITING))
      while (awaiting.size > MAX_AWAITING)
        awaiting.delete(awaiting.keys().next().value!)
    },
    /** The session replied, or its reply could not be sent. */
    async replied(session: string, how: "done" | "failed") {
      const ids = awaiting.get(session)
      awaiting.delete(session)
      if (ids && (await d.marks()))
        for (const id of ids) await receipt(session, id, how)
    },
  }
}
