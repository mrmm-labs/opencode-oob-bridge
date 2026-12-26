import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { hides } from "./permission-shown.ts"
import { mapEvent } from "./sb.ts"

/** One test per class, so that a class the code forgets is still here. */
const CLASSES = [
  /\p{Cc}/u,
  /\p{Cf}/u,
  /\p{Cs}/u,
  /\p{Co}/u,
  /\p{Cn}/u,
  /\p{Zl}|\p{Zp}/u,
  /(?! )\p{Zs}/u,
  /\p{Default_Ignorable_Code_Point}/u,
  /[\u2800\u{1d159}\u{16fe4}\u{13441}\u{13442}]/u,
]
const unseen = (c: string) => CLASSES.some((r) => r.test(c))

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
  it("is told apart, for every code point", () => {
    const wrong: string[] = []
    for (let n = 0; n < 0x110000; n++) {
      const c = String.fromCodePoint(n)
      if (hides(`a${c}b`) !== unseen(c)) wrong.push(n.toString(16))
    }
    assert.deepEqual(wrong.slice(0, 20), [])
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
