import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { flushLog } from "./logger.ts"

/** Runs `fn` with a PATH that holds only `script` (or nothing) as `program`, and gives the `probe_failed` lines it left. */
export async function withProgram(
  program: string,
  script: string | undefined,
  fn: (use: (script: string) => Promise<void>) => Promise<void>,
): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "oobb-program-"))
  const file = join(dir, "log.jsonl")
  const use = (s: string) =>
    writeFile(join(dir, program), "#!/bin/sh\n" + s + "\n", { mode: 0o755 })
  if (script !== undefined) await use(script)
  const old = {
    PATH: process.env.PATH,
    OPENCODE_OOB_BRIDGE_LOG: process.env.OPENCODE_OOB_BRIDGE_LOG,
  }
  process.env.PATH = dir
  process.env.OPENCODE_OOB_BRIDGE_LOG = file
  try {
    await fn(use)
    await flushLog()
    const text = await readFile(file, "utf8").catch(() => "")
    return text.split("\n").filter((l) => l.includes("probe_failed"))
  } finally {
    for (const [k, v] of Object.entries(old))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  }
}
