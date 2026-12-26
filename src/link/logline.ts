/** What the log lines of the bridge and the relay have in common. */
export type Level = "debug" | "info" | "warn" | "error"

const ERROR = /_(error|failed|rejection)$/
const WARN =
  /^stuck_|_(warning|refused|dropped|unsent|undelivered|unavailable|unreachable|unauthenticated|unsigned|unsaved|unstarted|unread|unwritten|timeout|conflict|invalid|retry|stalled|waiting)$/

/** The level of an event, read from how its name ends. */
export const levelOf = (event: string): Level =>
  ERROR.test(event) ? "error" : WARN.test(event) ? "warn" : "info"

const SHARED = /^(ts|level|svc|event|t)$/

/** The caller's fields: one that has the name of a shared field gets a `field_` in front, so that it does not replace the shared one. */
const ownFields = (fields: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(fields).map(([k, v]) => [
      SHARED.test(k) ? `field_${k}` : k,
      v,
    ]),
  )

/** One log line. Never throws: for fields that JSON cannot hold it says so instead. */
export function logLine(
  svc: string,
  event: string,
  fields: Record<string, unknown>,
  level: Level,
): string {
  const shared = { ts: new Date().toISOString(), level, svc, event }
  try {
    return JSON.stringify({ ...shared, ...ownFields(fields) })
  } catch {
    return JSON.stringify({ ...shared, fields: "unwritable" })
  }
}
