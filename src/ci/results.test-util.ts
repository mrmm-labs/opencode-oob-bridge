// A node:test reporter: one JSON line per finished test, with its full name and whether it really ran and passed.
import type { TestEvent } from "node:test/reporters"

export default async function* results(
  events: AsyncIterable<TestEvent>,
): AsyncGenerator<string> {
  const open = new Map<string, string[]>()
  const parents = new Set<string>()
  for await (const { type, data } of events) {
    if (type !== "test:start" && type !== "test:pass" && type !== "test:fail")
      continue
    const file = data.file ?? ""
    const path = [...(open.get(file) ?? []).slice(0, data.nesting), data.name]
    if (type === "test:start") {
      open.set(file, path)
      parents.add(JSON.stringify([file, ...path.slice(0, -1)]))
      continue
    }
    // A group, or a test whose work is in its subtests, proves nothing by itself: they may all be skipped.
    const leaf =
      data.details.type !== "suite" &&
      !parents.has(JSON.stringify([file, ...path]))
    const ok =
      type === "test:pass" &&
      leaf &&
      data.skip === undefined &&
      data.todo === undefined
    yield JSON.stringify({ file, name: path.join(" > "), ok }) + "\n"
  }
}
