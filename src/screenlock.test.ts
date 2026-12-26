import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it, type TestContext } from "node:test"

import { flushLog } from "./logger.ts"
import { watchLock } from "./screenlock.ts"
import { sleep } from "./util.ts"

const POLL_MS = 10_000

/** A watch on `platform` whose PATH holds only what `use` puts there. */
async function rig(
  t: TestContext,
  platform: string,
  program: string,
  script?: string,
) {
  const dir = await mkdtemp(join(tmpdir(), "oobb-lock-"))
  const file = join(dir, "log.jsonl")
  const use = (s: string) =>
    writeFile(join(dir, program), "#!/bin/sh\n" + s + "\n", { mode: 0o755 })
  if (script !== undefined) await use(script)
  const env = { PATH: dir, OPENCODE_OOB_BRIDGE_LOG: file }
  const old = Object.keys(env).map((k) => [k, process.env[k]] as const)
  const was = process.platform
  Object.assign(process.env, env)
  Object.defineProperty(process, "platform", { value: platform })
  t.mock.timers.enable({ apis: ["setInterval"] })
  const watch = watchLock()
  t.after(() => {
    watch.stop()
    Object.defineProperty(process, "platform", { value: was })
    for (const [k, v] of old)
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  })
  const until = async (want: boolean | undefined) => {
    const end = Date.now() + 5000
    while (watch.locked() !== want && Date.now() < end) await sleep(10)
    assert.equal(watch.locked(), want)
  }
  const lines = async () => {
    await flushLog()
    const text = await readFile(file, "utf8").catch(() => "")
    return text.split("\n").filter(Boolean)
  }
  /** Waits for the first `n` log lines. */
  const logged = async (n: number) => {
    const end = Date.now() + 5000
    while ((await lines()).length < n && Date.now() < end) await sleep(10)
    return lines()
  }
  const poll = () => t.mock.timers.tick(POLL_MS)
  return { watch, use, until, lines, logged, poll }
}

const PROGRAMS = [
  {
    platform: "darwin",
    program: "ioreg",
    locked:
      "echo '<key>IOConsoleUsers</key><key>CGSSessionScreenIsLocked</key><true/>'",
    open: "echo '<key>IOConsoleUsers</key>'",
  },
  {
    platform: "linux",
    program: "loginctl",
    locked: "echo LockedHint=yes",
    open: "echo LockedHint=no",
  },
]

for (const { platform, program, locked, open } of PROGRAMS)
  describe(`the screen lock, asked of ${program}`, () => {
    it("is locked or not when it answers, and nothing is logged", async (t) => {
      const r = await rig(t, platform, program, locked)
      await r.until(true)
      await r.use(open)
      r.poll()
      await r.until(false)
      assert.deepEqual(await r.lines(), [])
    })

    for (const [name, script, reason] of [
      ["is missing", undefined, "not found"],
      ["exits with an error", "echo SECRET >&2; exit 3", "exit 3"],
      ["cannot be read", "echo SECRET", "unreadable answer"],
    ] as const)
      it(`is unknown, not open, when it ${name}, and says why once`, async (t) => {
        const r = await rig(t, platform, program, script)
        assert.equal((await r.logged(1)).length, 1, "the failure is logged")
        assert.equal(r.watch.locked(), undefined)
        for (let i = 0; i < 3; i++) {
          r.poll()
          await sleep(50)
        }
        // The polls went on: the next good answer is taken.
        await r.use(locked)
        r.poll()
        await r.until(true)
        const all = await r.lines()
        assert.equal(all.length, 1, all.join("\n"))
        const line = JSON.parse(all[0]) as Record<string, unknown>
        assert.equal(line.event, "probe_failed")
        assert.equal(line.program, program)
        assert.equal(line.reason, reason)
        assert.doesNotMatch(all[0], /SECRET|oobb-lock/)
      })

    it("is unknown again when it stops answering", async (t) => {
      const r = await rig(t, platform, program, locked)
      await r.until(true)
      await r.use("exit 1")
      r.poll()
      await r.until(undefined)
    })
  })

describe("the screen lock where neither program applies", () => {
  it("is unknown, and nothing is logged", async (t) => {
    const r = await rig(t, "win32", "ioreg")
    r.poll()
    await sleep(50)
    assert.equal(r.watch.locked(), undefined)
    assert.deepEqual(await r.lines(), [])
  })
})
