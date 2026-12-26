import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { permissionShown } from "./permission-shown.ts"
import { mapEvent } from "./sb.ts"

/** Letters, numbers, punctuation and symbols that are drawn blank. */
const BLANK = [
  0x115f, 0x1160, 0x2800, 0x3164, 0xffa0, 0xfffc, 0x13441, 0x13442, 0x1d159,
].map((n) => String.fromCodePoint(n))
const seen = (c: string) =>
  c === " " ||
  ([/\p{L}/u, /\p{N}/u, /\p{P}/u, /\p{S}/u].some((r) => r.test(c)) &&
    !BLANK.includes(c))
const unseen = (c: string) => !seen(c)
/** What the random requests draw from, each class as often as the others. */
const CLASSES = [
  /\p{M}/u,
  /\p{Cc}/u,
  /\p{Cf}/u,
  /\p{Cs}/u,
  /\p{Co}/u,
  /\p{Cn}/u,
  /\p{Zl}|\p{Zp}/u,
  /(?! )\p{Zs}/u,
  new RegExp(`[${BLANK.join("")}]`, "u"),
]

type Asked = {
  action: string
  resources: string[]
  if_whole?: { patterns?: string[] }
}
const ask = (data: object) =>
  mapEvent(
    {
      type: "permission.asked",
      data: { id: "p", sessionID: "s", action: "tool", ...data },
    } as Parameters<typeof mapEvent>[0],
    "all",
    "s",
    {},
  )!.data as Asked

describe("a permission with a character nobody sees", () => {
  // a test per plane: each has the time limit to itself
  for (let plane = 0; plane < 17; plane++)
    it(`is refused, and every other allowed, in plane ${plane}`, () => {
      const wrong: string[] = []
      for (let n = plane * 0x10000; n < (plane + 1) * 0x10000; n++) {
        const c = String.fromCodePoint(n)
        const { why } = permissionShown({
          action: "tool",
          resources: [`a${c}b`],
          metadata: { input: {} },
        })
        if ((why === undefined) !== seen(c)) wrong.push(n.toString(16))
        if (/\p{Default_Ignorable_Code_Point}/u.test(c)) assert.ok(unseen(c))
      }
      assert.deepEqual([wrong.length, wrong.slice(0, 20)], [0, []])
    })

  it("is never allowed, in random requests", () => {
    let seed = 20261226
    const below = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return Math.floor((seed / 2 ** 32) * n)
    }
    const pools: string[][] = CLASSES.map(() => [])
    for (let n = 0; n < 0x110000; n++) {
      const c = String.fromCodePoint(n)
      CLASSES.forEach((r, i) => r.test(c) && pools[i].push(c))
    }
    const plain = [...'aZ9 /:."\\éßñ東京한ع🎉👍']
    let allowed = 0
    for (let i = 0; i < 5000; i++) {
      const word = () => {
        let s = "x"
        for (let k = below(6); k > 0; k--) {
          const pool = below(12) ? plain : pools[below(pools.length)]
          s += pool[below(pool.length)]
        }
        return s
      }
      const made = {
        action: word(),
        resources: [word(), word()],
        save: [word()],
        message: word(),
      }
      const p = ask({ ...made, metadata: { input: { [word()]: word() } } })
      const raw = [made.action, ...made.resources, ...made.save, made.message]
      if (p.if_whole) {
        allowed++
        const shown = [...raw, ...p.resources, ...(p.if_whole.patterns ?? [])]
        assert.ok(![...shown.join("")].some(unseen), JSON.stringify(made))
      }
      assert.ok(![...p.resources.join("")].some(unseen), JSON.stringify(made))
    }
    assert.ok(allowed > 200, `only ${allowed} were allowed`)
  })
})
