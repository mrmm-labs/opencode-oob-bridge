import assert from "node:assert/strict"
import { randomInt } from "node:crypto"
import { describe, it } from "node:test"

import { filterSecrets, parseRedact, redact, registerSecret } from "./filter.ts"

describe("filterSecrets", () => {
  it("masks common secret shapes", () => {
    const cases = [
      "key sk-abcdefghijklmnop1234",
      "ghp_abcdefghijklmnopqrstuvwxyz0123",
      "github_pat_abcdefghijklmnopqrstuvwxyz",
      "xoxb-1234567890-abcdef",
      "AKIAABCDEFGHIJKLMNOP",
      "tk_abcdefghijklmnopqrstuvwxyz012",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl",
      "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
    ]
    for (const c of cases) assert.match(filterSecrets(c), /\[redacted\]/, c)
    assert.doesNotMatch(filterSecrets(cases[0]), /abcdefghijklmnop1234/)
  })

  it("keeps the key name of key=value pairs and the auth scheme", () => {
    assert.equal(filterSecrets("password=hunter22"), "password=[redacted]")
    assert.equal(
      filterSecrets('"api_key": "abcd1234"'),
      '"api_key": "[redacted]"',
    )
    assert.equal(
      filterSecrets("Authorization: Bearer abc.def.ghi123"),
      "Authorization: Bearer [redacted]",
    )
    assert.equal(
      filterSecrets("postgres://app:s3cret@db:5432/x"),
      "postgres://app:[redacted]@db:5432/x",
    )
  })

  it("masks registered values anywhere", () => {
    registerSecret("plain-looking-value")
    assert.equal(filterSecrets("x plain-looking-value y"), "x [redacted] y")
  })

  it("leaves ordinary text alone", () => {
    const t = "Should I run the migration on staging? Options: yes / no"
    assert.equal(filterSecrets(t), t)
  })
})

describe("redact", () => {
  it("applies full, head and title modes after filtering", () => {
    assert.equal(redact("abc", { mode: "full" }), "abc")
    assert.equal(redact("abcdef", { mode: "head", n: 3 }), "abc…")
    assert.equal(redact("abc", { mode: "head", n: 3 }), "abc")
    assert.doesNotMatch(redact("secret", { mode: "title" }), /secret/)
    assert.equal(
      redact("token=abcdef", { mode: "head", n: 100 }),
      "token=[redacted]",
    )
  })

  it("parses the redact setting", () => {
    assert.deepEqual(parseRedact(undefined), { mode: "full" })
    assert.deepEqual(parseRedact("head:300"), { mode: "head", n: 300 })
    assert.deepEqual(parseRedact("title"), { mode: "title" })
    assert.equal(parseRedact("head:0"), undefined)
    assert.equal(parseRedact("half"), undefined)
  })
})

describe("Bearer, Basic and Token", () => {
  it("leaves prose alone", () => {
    for (const text of [
      "basic built-in Intel graphics",
      "a basic understanding of it",
      "token refresh-handling is done",
      "the bearer certificates expired.",
      "Basic Understanding of the token lifetime",
      "a token input/output pair",
      "basic troubleshooting, then token exchange.",
    ])
      assert.equal(filterSecrets(text), text)
  })

  it("masks credentials", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl"
    const cases: Array<[string, string]> = [
      ["Basic dXNlcjpodW50ZXIy", "dXNlcjpodW50ZXIy"],
      ["use basic YWxhZGRpbjpvcGVu now", "YWxhZGRpbjpvcGVu"],
      [`Bearer ${jwt}`, jwt],
      ["Bearer 9f86d081884c7d659a2feaa0", "9f86d081884c7d659a2feaa0"],
      ["token deadbeefcafebabe0123", "deadbeefcafebabe0123"],
      ["Bearer qzjxkvwpltmnrhgdfsbcyaue", "qzjxkvwpltmnrhgdfsbcyaue"],
      ["Bearer AbCdEfGhIjKl", "AbCdEfGhIjKl"],
      ["Bearer abcdefgh==", "abcdefgh"],
      ["Token under_scored_value", "under_scored_value"],
      ["Bearer abcdefgh.ijklmnop", "abcdefgh.ijklmnop"],
      ['curl -H "Authorization: Bearer plainword" x', "plainword"],
      ["curl -H 'authorization: basic built-in' x", "built-in"],
      ["curl -H Proxy-Authorization:Token\\ abc", "abc"],
      ['{"Authorization": "Bearer lowercase"}', "lowercase"],
      ["{'PROXY-AUTHORIZATION':'Basic short'}", "short"],
      ['{\\"authorization\\":\\"bearer words\\"}', "words"],
      ["AUTHORIZATION=opaquevalue", "opaquevalue"],
      ["Authorization: ApiKey onlyletters", "onlyletters"],
      ['Authorization: Digest username="bob", response="cafe"', "cafe"],
    ]
    for (const [text, secret] of cases) {
      const out = filterSecrets(text)
      assert.match(out, /\[redacted\]/, text)
      assert.ok(!out.includes(secret), `${text} -> ${out}`)
    }
  })

  it("always masks a generated base64 user:password after Basic", () => {
    const chars = Array.from({ length: 94 }, (_, i) =>
      String.fromCharCode(33 + i),
    ).join("")
    const word = (min: number, from: string) =>
      Array.from(
        { length: min + randomInt(12) },
        () => from[randomInt(from.length)],
      ).join("")
    for (let i = 0; i < 5000; i++) {
      const pair = `${word(1, chars.replace(":", ""))}:${word(2, i % 2 ? chars : "abcdefghijklmnopqrstuvwxyz")}`
      const value = Buffer.from(pair).toString("base64")
      assert.equal(
        filterSecrets(`Basic ${value}`),
        "Basic [redacted]",
        `${pair} ${value}`,
      )
    }
  })
})

/** One line of `size` characters of `unit`. */
const long = (unit: string, size: number) =>
  unit.repeat(Math.ceil(size / unit.length)).slice(0, size)

const HOSTILE = [
  "a",
  "a.",
  "eyJ-",
  "eyJaaaaaaaa.",
  "sk-",
  "a://",
  "a://a:",
  "-----BEGIN ",
  "Authorization ",
  "token=",
  "token ",
  "Bearer ",
  "Token " + ".".repeat(100_000) + "x ",
]

describe("a long unbroken line", () => {
  it("is filtered in linear time", () => {
    for (const unit of HOSTILE) {
      const text = long(unit, 200_000)
      const start = performance.now()
      filterSecrets(text)
      const ms = performance.now() - start
      assert.ok(ms < 2000, `${unit.slice(0, 16)}: ${ms} ms`)
    }
  })
})
