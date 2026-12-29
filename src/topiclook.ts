/** What a session's topic looks like and which messages make no sound, decided once for the Telegram connector and for transport `sb`. */
import type { ChannelConfig } from "./config.ts"
import type { Home, Push, SessionState } from "./connectors/types.ts"
import { filterSecrets } from "./filter.ts"
import { globToRegExp } from "./routing.ts"

/** FNV-1a: the same text always picks the same icon and color. */
export function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

type Session = { id: string; project?: string; agent?: string }

/** What the topic's color is taken from, and the family its icon is drawn from. */
export const seedOf = (s: Session): number => hash(s.project ?? s.id)

/** The configured icons whose pattern matches the session's agent or project, in the order written. */
export const iconsFor = (
  icons: Record<string, string> | undefined,
  s: Session,
): string[] =>
  Object.entries(icons ?? {}).flatMap(([pattern, emoji]) => {
    try {
      return new RegExp(pattern).test(s.agent ?? "") ||
        globToRegExp(pattern).test(s.project ?? "")
        ? [emoji]
        : []
    } catch {
      return []
    }
  })

/** What the topic of a session is created for: the shared one stands for the project, not for the agent of whoever came first. */
export const topicOf = (
  s: Session & { name: string },
  key: string,
  home: Home | undefined,
): Session & { name: string } =>
  home ? { id: key, name: home.name, project: s.project } : s

type TopicOptions = {
  icons?: Record<string, string>
  topics?: { headless?: "project" | "session"; markOpen?: boolean }
  notify?: { failed?: boolean }
}

/** Whether headless sessions of a project share one topic. */
export const sharesTopics = (o: TopicOptions): boolean =>
  o.topics?.headless !== "session"

/** Under `sb` no channel runs, but the topic settings of the first Telegram channel still say how topics look and whether a failure is pushed. */
export const topicOptions = (
  channels: Record<string, ChannelConfig>,
): TopicOptions =>
  (Object.values(channels).find((c) => c.type === "telegram")
    ?.options as TopicOptions) ?? {}

/** How the core draws a topic. The contract bounds each value; one that does not fit is left out, never cut. */
export type Look = { shared?: string; icon?: string; seed: number }

const EMOJI = /^(?!\p{ASCII}+$)[\p{Emoji}\p{Emoji_Component}]+$/u

export function lookOf(
  s: SessionState,
  o: TopicOptions,
  home: Home | undefined,
): Look {
  const topic = topicOf(s, s.id, home)
  const shared = home && filterSecrets(home.name)
  const icon = iconsFor(o.icons, topic).find(
    (i) => i.length <= 16 && EMOJI.test(i),
  )
  return {
    ...(shared && shared.length <= 128 ? { shared } : {}),
    ...(icon ? { icon } : {}),
    seed: seedOf(topic),
  }
}

/** Whether a message makes no sound. A failure needs attention: it is the one push of low priority that may make one. */
export const isSilent = (p: Pick<Push, "silent" | "card" | "priority">) =>
  p.silent ?? (p.card?.kind === "failed" ? false : (p.priority ?? 3) <= 2)
