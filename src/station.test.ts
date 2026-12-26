import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { withLog } from "./logger.test-util.ts"
import { StationPanel, type StationRun, type StationView } from "./station.ts"

const me = { channel: "fake:1", person: "7" }
const ID = "0a1b2c3d"
const CODE = "00112233445566aa"

/** Fake station programs, keeping the contract: card, usage, tap. */
function stations(bins: Record<string, { id: string; name: string }>) {
  const calls: string[][] = []
  const down = new Set<string>()
  const run: StationRun = async (bin, args) => {
    calls.push([bin, ...args])
    if (down.has(bin)) throw new Error("unreachable")
    const card = (title: string, fields: object[], actions: object[]) =>
      JSON.stringify({
        contract: 1,
        station: bins[bin] && { ...bins[bin], platform: "darwin" },
        title,
        at: 0,
        sections: [{ fields }],
        actions,
      })
    if (args[0] === "usage")
      return card("Claude accounts", [{ k: "▶ work-a", v: "5h 58%" }], [])
    if (args[0] === "tap") return JSON.stringify({ ok: true, message: "Muted" })
    return card(
      bins[bin].name,
      [{ k: "Disk", v: "120 GB free" }],
      args.includes("-person")
        ? [{ id: "mute", label: "Mute", row: 1, code: CODE }]
        : [],
    )
  }
  return { run, calls, down }
}

const one = { "/bin/a": { id: ID, name: "Mac" } }
const two = { ...one, "/bin/b": { id: "ffffffff", name: "Server" } }

/** A second channel: plain text, to hold the view to what any chat can draw. */
const plain = (v: StationView): string =>
  [
    v.title,
    ...v.sections.flatMap((s) => [
      ...(s.title ? [s.title] : []),
      ...s.fields.map((f) => `${f.k}: ${f.v}`),
    ]),
    v.buttons.map((b) => `[${b.label}]`).join(""),
  ].join("\n")

describe("station panel", () => {
  it("shows the only station, its sessions and the usage once, to a channel that is not Telegram", async () => {
    const s = stations(one)
    const panel = new StationPanel(Object.keys(one), s.run)
    panel.counts = async () => ({ running: 3, waiting: 1 })
    const view = await panel.open(me)
    assert.equal(
      plain(view),
      "Mac\nDisk: 120 GB free\nSessions: 3 running, 1 waiting\n" +
        "Claude accounts\n▶ work-a: 5h 58%\n[🔄 Refresh][Mute]",
    )
    assert.doesNotMatch(JSON.stringify(view), /<\/?[a-z]|callback|parse_mode/)
    assert.ok(view.buttons.every((b) => b.data.length <= 27))
  })

  it("taps with the person and channel of the tap, and the code of that station", async () => {
    const s = stations(two)
    const panel = new StationPanel(Object.keys(two), s.run)
    const list = await panel.open(me)
    assert.deepEqual(
      list.buttons.map((b) => b.label),
      ["Mac", "Server"],
    )
    assert.ok(
      s.calls.every((c) => !c.includes("-person")),
      "a list spends and makes no code",
    )
    const server = await panel.press(me, list.buttons[1].data)
    const mute = server.view!.buttons.find((b) => b.label === "Mute")!
    assert.equal(mute.data, `ffffffff.${CODE}`)
    s.calls.length = 0
    const out = await panel.press(me, mute.data)
    assert.equal(out.toast, "Muted")
    assert.deepEqual(
      s.calls.filter((c) => c[1] === "tap"),
      [["/bin/b", "tap", "-channel", "fake:1", "-person", "7", CODE]],
    )
  })

  it("logs a tap the station refused as warn, and one it did as info", async () => {
    const s = stations(one)
    let ok = false
    const panel = new StationPanel(Object.keys(one), async (bin, args, ms) =>
      args[0] === "tap"
        ? JSON.stringify({ ok, message: "x" })
        : s.run(bin, args, ms),
    )
    const lines = await withLog(async () => {
      for (ok of [false, true]) {
        const view = await panel.open(me)
        await panel.press(me, view.buttons[1].data)
      }
    })
    assert.deepEqual(
      lines.map((l) => [l.event, l.ok, l.level]),
      [
        ["station_tap", false, "warn"],
        ["station_tap", true, "info"],
      ],
    )
  })

  it("runs nothing for data it did not make", async () => {
    const s = stations(one)
    const panel = new StationPanel(Object.keys(one), s.run)
    await panel.open(me)
    s.calls.length = 0
    for (const data of [
      "",
      "mute",
      `${ID}.mute`,
      `${ID}.${CODE};reboot`,
      `deadbeef.${CODE}`,
      `-person.${CODE}`,
    ])
      await panel.press(me, data)
    assert.deepEqual(s.calls, [])
  })

  it("shows an unreachable station as offline, offers no control and queues none", async () => {
    const s = stations(one)
    let now = Date.parse("2030-01-02T10:00:00Z")
    const panel = new StationPanel(Object.keys(one), s.run, () => now)
    const view = await panel.open(me)
    s.down.add("/bin/a")
    now += 60_000
    const out = await panel.press(me, view.buttons[1].data)
    assert.match(out.toast, /did not answer/)
    assert.match(plain(out.view!), /Status: offline since /)
    assert.deepEqual(
      out.view!.buttons.map((b) => b.label),
      ["🔄 Refresh"],
    )
    s.down.clear()
    now += 60_000
    s.calls.length = 0
    await panel.press(me, out.view!.buttons[0].data)
    assert.ok(
      s.calls.every((c) => c[1] !== "tap"),
      "the refused tap is not sent later",
    )
  })

  it("reads again after a few seconds, not for every look", async () => {
    const s = stations(one)
    let now = 1_000_000
    const panel = new StationPanel(Object.keys(one), s.run, () => now)
    await panel.open(me)
    await panel.open(me)
    assert.equal(s.calls.filter((c) => c[1] === "card").length, 1)
    now += 4_000
    await panel.open(me)
    assert.equal(s.calls.filter((c) => c[1] === "card").length, 2)
  })
})
