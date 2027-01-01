import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { promisify } from "node:util"

import { watchButtons } from "./buttonfile.ts"
import type { Buttons } from "./buttons.ts"
import { sleep } from "./util.ts"

const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 300; i++) {
    if (await ok()) return
    await sleep(10)
  }
  assert.fail("timed out")
}

const file = (label: string, more: object = {}) =>
  JSON.stringify({
    version: 1,
    actions: { ship: { type: "prompt", label, text: "ship it" } },
    surfaces: { status_card: { rows: [["ship"]] } },
    ...more,
  })

async function rig(content?: string, dir?: string) {
  dir ??= await mkdtemp(join(tmpdir(), "oobb-buttons-"))
  const path = join(dir, "oob-buttons.jsonc")
  if (content !== undefined) await writeFile(path, content)
  const applied: Buttons[] = []
  const told: string[] = []
  const w = await watchButtons({
    path,
    dir,
    apply: (b) => void applied.push(b),
    tell: (t) => void told.push(t),
    everyMs: 15,
  })
  return {
    dir,
    path,
    told,
    w,
    label: () => applied.at(-1)?.actions.get("ship")?.label,
    applied,
  }
}

describe("the button settings file", () => {
  it("without a file nothing is applied or said", async () => {
    const r = await rig()
    assert.deepEqual([r.applied, r.told, r.w.line()], [[], [], undefined])
    r.w.stop()
  })

  it("is applied after a change, and keeps the last good one when it breaks, saying so once", async () => {
    const r = await rig(file("One"))
    assert.equal(r.label(), "One")
    await writeFile(r.path, file("Two"))
    await until(() => r.label() === "Two")
    await writeFile(r.path, "{ broken")
    await until(() => r.w.line() !== undefined)
    const reads = r.told.length
    await sleep(80)
    assert.equal(r.told.length, reads, "one message for one broken content")
    assert.match(r.told.at(-1)!, /not applied.*last good ones stay/)
    assert.equal(r.label(), "Two")
    await writeFile(r.path, file("Three"))
    await until(() => r.label() === "Three")
    assert.equal(r.w.line(), undefined)
    r.w.stop()
  })

  it("starts with the last good copy when the file is broken, and with the defaults when the copy is refused too", async () => {
    const a = await rig(file("One"))
    a.w.stop()
    const b = await rig("{ broken", a.dir)
    assert.equal(b.label(), "One")
    assert.match(b.told[0]!, /not applied.*The last good ones stay in use\.$/)
    b.w.stop()
    await writeFile(join(a.dir, "oob-buttons.last.jsonc"), '{"version":9}')
    const c = await rig("{ broken", a.dir)
    assert.equal(c.applied.length, 0, "the defaults are never replaced")
    assert.match(c.told[0]!, /not applied.*The default buttons are in use\.$/)
    c.w.stop()
  })

  it("says nothing at a start with an unchanged file", async () => {
    const a = await rig(file("One"))
    a.w.stop()
    const b = await rig(undefined, a.dir)
    assert.equal(b.label(), "One")
    assert.deepEqual(b.told, [])
    b.w.stop()
  })

  it("goes back to the defaults when the file is removed, also for the next start", async () => {
    const r = await rig(file("One"))
    await rm(r.path)
    await until(() => /default buttons are back/.test(r.told.at(-1)!))
    assert.equal(r.label(), undefined)
    await until(() =>
      readFile(join(r.dir, "oob-buttons.last.jsonc")).then(
        () => false,
        () => true,
      ),
    )
    r.w.stop()
  })

  it("applies a file with a warning and shows it", async () => {
    const r = await rig(file("One", { tap: { default: "everyone" } }))
    assert.equal(r.label(), "One")
    assert.match(r.told[0]!, /⚠/)
    assert.ok(r.w.line())
    r.w.stop()
  })

  it("refuses what is not a regular file, or is too big, without reading it", async () => {
    const r = await rig(file("One"))
    await rm(r.path)
    await promisify(execFile)("mkfifo", [r.path])
    await until(() => r.w.line() !== undefined)
    assert.match(r.w.line()!, /not a regular file/)
    r.w.stop()
    const again = await Promise.race([
      rig(undefined, r.dir),
      sleep(2000).then(() => assert.fail("the start waits on the pipe")),
    ])
    assert.equal(again.label(), "One")
    await rm(r.path)
    // valid settings: only the size refuses them
    await writeFile(r.path, file("Two") + " ".repeat(300 * 1024))
    await until(() => /256 KB/.test(again.w.line() ?? ""))
    assert.equal(again.label(), "One")
    again.w.stop()
  })

  it("names the actions that the new settings open to the group", async () => {
    const r = await rig(file("One"))
    assert.doesNotMatch(r.told[0]!, /group/)
    await writeFile(
      r.path,
      file("One", { tap: { actions: { ship: "group", qa: "group" } } }),
    )
    await until(() => r.told.length === 2)
    assert.match(r.told[1]!, /Everyone in the group can now use: .*qa.*ship/)
    await writeFile(
      r.path,
      file("New label", { tap: { actions: { ship: "group", qa: "group" } } }),
    )
    await until(() => r.told.length === 3)
    assert.doesNotMatch(r.told[2]!, /group/, "nothing more was opened")
    r.w.stop()
  })

  it("names the commands that the new settings open, and what they run", async () => {
    const more = (items: string[], text = "x", tap: object = {}) =>
      file("One", {
        actions: {
          ship: { type: "prompt", label: "One", text },
          squash: { type: "command", label: "Squash", command: "compact" },
          effort: { type: "command", label: "Effort", command: "variant" },
          max: {
            type: "command",
            label: "Max",
            command: "variant",
            args: "max",
          },
          qa: { type: "command", label: "QA", command: "qa", args: "web" },
          halt: { type: "control", label: "Halt", control: "stop" },
        },
        surfaces: { command_list: { items } },
        tap: { actions: tap },
      })
    const r = await rig(more(["status"]))
    for (const [text, line] of [
      // the built-in names could be typed by everyone before
      [
        more(["status", "ship", "squash", "effort"]),
        "Everyone in the group can now use: /ship, /squash (compact).",
      ],
      [more(["squash", "ship"]), undefined],
      [
        more(["squash", "ship"], "y"),
        "Everyone in the group can now use: /ship.",
      ],
      [
        more(["squash", "ship"], "y", { squash: "group" }),
        "Everyone in the group can now use: squash (compact).",
      ],
      [more(["squash", "ship"], "y"), undefined],
      [
        more(["squash", "ship", "max"], "y", { qa: "group" }),
        "Everyone in the group can now use: /max (variant with fixed arguments), qa (with fixed arguments).",
      ],
      // only the owner can type a stop, until its tap says group
      [more(["squash", "ship", "max", "halt"], "y"), undefined],
      [
        more(["squash", "ship", "max", "halt"], "y", { halt: "group" }),
        "Everyone in the group can now use: halt (stop).",
      ],
    ] as const) {
      const n = r.told.length
      await writeFile(r.path, text)
      await until(() => r.told.length > n)
      assert.equal(
        r.told[n],
        ["🔘 New button settings are in use.", ...(line ? [line] : [])].join(
          "\n⚠ ",
        ),
      )
    }
    r.w.stop()
  })
})
