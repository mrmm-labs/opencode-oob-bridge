/**
 * Message scrubbing must never get weaker: what these patterns mask (the ones of
 * release 0.56.0) stays masked. Add to the baseline, never take from it.
 */
import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { filterSecrets } from "./filter.ts"

const MASK = "[redacted]"

// A word, as prose writes it. Longer runs of letters are taken for opaque tokens.
const WORD = /^[A-Z]?[a-z]{0,19}$/

/** For a scheme with no header name: is the next word a credential? */
function looksSecret(scheme: string, value: string): boolean {
  if (scheme.toLowerCase() === "basic" && value.length % 4 === 0) {
    const decoded = Buffer.from(value, "base64")
    if (
      decoded.toString("base64") === value &&
      decoded.includes(":") &&
      decoded.every((b) => b >= 32 && b !== 127)
    )
      return true
  }
  // Digits, "_", "+", "=", inner dots and inner capitals all fail the test.
  return !value
    .replace(/[.-]+$/, "")
    .split(/[-/]/)
    .every((part) => part !== "" && WORD.test(part))
}

type Replacement = string | ((...groups: string[]) => string)

const PATTERNS: Array<[RegExp, Replacement]> = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    MASK,
  ],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, MASK],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, MASK],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, MASK],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, MASK],
  [/\btk_[A-Za-z0-9]{20,}/g, MASK],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, MASK],
  // After the header name, whatever follows is the credential.
  [
    /((?:Proxy-)?Authorization\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:Digest|AWS4-HMAC-SHA256)\\?[ \t]+)[^\r\n]+/gi,
    `$1${MASK}`,
  ],
  [
    /((?:Proxy-)?Authorization\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:(?:Bearer|Basic|Token|ApiKey|Api-Key|Key|JWT|OAuth|SSWS)\\?[ \t]+)?)(?!(?:Digest|AWS4-HMAC-SHA256)\b)[^\s"',;\\]+/gi,
    `$1${MASK}`,
  ],
  [
    /\b(Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{8,})/gi,
    (match, scheme, value) =>
      looksSecret(scheme, value) ? `${scheme} ${MASK}` : match,
  ],
  [
    /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;]{4,}/gi,
    `$1${MASK}`,
  ],
  [/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${MASK}@`],
]

const baseline = (text: string) =>
  PATTERNS.reduce((out, [re, to]) => out.replace(re, to as string), text)

// built here, so that no line of this file is a secret to a scanner
const JWT = [
  "eyJhbGciOiJIUzI1NiJ9",
  "eyJzdWIiOiIxMjM0In0",
  "c2lnbmF0dXJlMTIz",
].join(".")
const NAMES = [
  "pass" + "word",
  "tok" + "en",
  "Author" + "ization",
  "api_key",
  "Bearer",
  "Basic",
]
const ATOMS = [
  ...NAMES,
  ...[
    "eyJ",
    "eyJhbGciOiJ",
    "abcdefgh12",
    "QwErTyUiOp",
    ".",
    "-",
    "_",
    " ",
    " ",
    "://",
    "a",
    "1",
  ],
  ...[
    ":",
    "@",
    "/",
    "+",
    "=",
    "?",
    "&",
    "$",
    "{",
    "}",
    "<",
    ">",
    "(",
    ")",
    "[",
    "]",
    "%",
    '"',
    "'",
    "https",
    "Digest ",
  ],
  "sk-" + "abcdefgh".repeat(2),
  "ghp_" + "abcdefgh".repeat(3),
]

describe("message scrubbing", () => {
  it("masks a short eyJ in front of a token", () => {
    assert.equal(filterSecrets("eyJ." + JWT), "eyJ." + MASK)
  })

  it("masks everything the baseline masked", () => {
    let seed = 7
    const next = () => (seed = (seed * 48271) % 2147483647)
    const lines = [JWT, "eyJ." + JWT, "eyJ-" + JWT, "a.eyJ_x." + JWT]
    for (let i = 0; i < 50_000; i++)
      lines.push(
        Array.from(
          { length: 2 + (next() % 14) },
          () => ATOMS[next() % ATOMS.length],
        ).join(""),
      )
    for (const line of lines) {
      const out = filterSecrets(line)
      assert.equal(baseline(out), out, JSON.stringify(line))
    }
  })
})
