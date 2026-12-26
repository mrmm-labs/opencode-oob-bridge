import { mkdtemp, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { flushLog } from "./logger.ts"

/** Runs `fn` with a log file of its own, and gives the lines it left. */
export async function withLog(
  fn: () => unknown,
): Promise<Array<Record<string, unknown>>> {
  const file = join(await mkdtemp(join(tmpdir(), "oobb-log-")), "log.jsonl")
  const old = process.env.OPENCODE_OOB_BRIDGE_LOG
  process.env.OPENCODE_OOB_BRIDGE_LOG = file
  try {
    await fn()
    await flushLog()
  } finally {
    if (old === undefined) delete process.env.OPENCODE_OOB_BRIDGE_LOG
    else process.env.OPENCODE_OOB_BRIDGE_LOG = old
  }
  const text = await readFile(file, "utf8").catch(() => "")
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
}
