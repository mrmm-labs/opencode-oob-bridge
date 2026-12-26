/** One JSON line per event on stdout. Only primitives go in: never a header, a body or a URL. */
import { levelOf, ownFields } from "./shared/logline.ts"

type Field = string | number | boolean | undefined

let sink: (line: string) => void = (l) => void process.stdout.write(l + "\n")

export function setSink(fn: (line: string) => void): void {
  sink = fn
}

export function log(event: string, fields: Record<string, Field> = {}): void {
  sink(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: levelOf(event),
      svc: "oob-relay",
      event,
      ...ownFields(fields),
    }),
  )
}
