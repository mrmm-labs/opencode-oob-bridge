import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { permissionShown } from "./permission-shown.ts"
import { mapEvent } from "./sb.ts"

/** Letters, numbers, punctuation and symbols that are drawn blank, or over the one before. */
const HIDDEN = [
  0x115f, 0x1160, 0x2800, 0x3164, 0xffa0, 0xfffc, 0x13441, 0x13442, 0x1d159,
  0x0674, 0x0f88, 0x1843, 0xfbb2, 0xfbb4, 0xfbb5, 0xfbb6, 0xfbb7, 0xfbb8,
  0xfbb9, 0xfbba, 0xfbbb, 0xfbbd, 0xfbbe, 0xfbbf, 0xfbc1,
].map((n) => String.fromCodePoint(n))
const seen = (c: string) =>
  /[\p{L}\p{N}\p{P}\p{S} ]/u.test(c) && !HIDDEN.includes(c)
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
  new RegExp(`[${HIDDEN.join("")}]`, "u"),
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
  const allowed = (resource: string) =>
    permissionShown({
      action: "tool",
      resources: [resource],
      metadata: { input: {} },
    }).why === undefined

  // Of the unassigned and the private use code points, the first and the last of each run and every 257th are tried.
  // All the others are.
  it("is refused, and every other allowed, over all of Unicode", () => {
    const offered: string[] = []
    const refused: string[] = []
    const kind = (n: number) => {
      const c = String.fromCodePoint(n)
      return seen(c) ? "seen" : /[\p{Cn}\p{Co}]/u.test(c) ? "vast" : "unseen"
    }
    let before = ""
    let now = kind(0)
    for (let n = 0; n < 0x110000; n++) {
      const after = n < 0x10ffff ? kind(n + 1) : ""
      const c = String.fromCodePoint(n)
      if (now === "seen") offered.push(c)
      else if (
        now === "unseen" ||
        before !== now ||
        after !== now ||
        n % 257 === 0
      )
        refused.push(c)
      before = now
      now = after
    }
    const wrong = refused.filter((c) => allowed(`a${c}b`))
    for (let k = 0; k < offered.length; k += 500) {
      const batch = offered.slice(k, k + 500)
      if (!allowed(batch.join("")))
        wrong.push(...batch.filter((c) => !allowed(`a${c}b`)))
    }
    assert.deepEqual(
      wrong.map((c) => c.codePointAt(0)!.toString(16)),
      [],
    )
    assert.ok(offered.length > 140_000 && refused.length > 8000)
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
