/** Secret filter and redaction, applied to every body that leaves the machine. */

export type Redact =
  | { mode: "full" }
  | { mode: "head"; n: number }
  | { mode: "title" }

const MASK = "[redacted]"

// Values the plugin itself holds (the ntfy token), masked wherever they appear.
const known = new Set<string>()

export function registerSecret(value: string | undefined): void {
  if (value && value.length >= 4) known.add(value)
}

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
    .replace(/(?<![.-])[.-]+$/, "")
    .split(/[-/]/)
    .every((part) => part !== "" && WORD.test(part))
}

type Replacement = string | ((...groups: string[]) => string)

export type Pattern = {
  name: string
  re: RegExp
  to: Replacement
  /** The value is what follows group 1, or group 2: a file may hold a reference there instead. */
  value?: "after" | "second"
}

// Each must stay linear on a long unbroken line: files of megabytes are scanned with them.
export const PATTERNS: Pattern[] = [
  {
    name: "private-key",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    to: MASK,
  },
  { name: "sk-key", re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, to: MASK },
  { name: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, to: MASK },
  { name: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, to: MASK },
  { name: "gitlab-pat", re: /\bglpat-[A-Za-z0-9_-]{20,}/g, to: MASK },
  { name: "slack-token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, to: MASK },
  { name: "aws-key-id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, to: MASK },
  { name: "tk-token", re: /\btk_[A-Za-z0-9]{20,}/g, to: MASK },
  {
    // The first run is taken whole even when no JWT follows, so no later start reads it again.
    name: "jwt",
    re: /\beyJ[A-Za-z0-9_-]*(\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})?/g,
    to: (match, rest) =>
      rest && match.length - rest.length >= 11 ? MASK : match,
  },
  // After the header name, whatever follows is the credential.
  {
    name: "authz-digest",
    re: /((?:Proxy-)?Authorization\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:Digest|AWS4-HMAC-SHA256)\\?[ \t]+)[^\r\n]+/gi,
    to: `$1${MASK}`,
    value: "after",
  },
  {
    name: "authz-header",
    re: /((?:Proxy-)?Authorization\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:(?:Bearer|Basic|Token|ApiKey|Api-Key|Key|JWT|OAuth|SSWS)\\?[ \t]+)?)(?!(?:Digest|AWS4-HMAC-SHA256)\b)[^\s"',;\\]+/gi,
    to: `$1${MASK}`,
    value: "after",
  },
  {
    name: "bearer/basic/token",
    re: /\b(Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{8,})/gi,
    to: (match, scheme, value) =>
      looksSecret(scheme, value) ? `${scheme} ${MASK}` : match,
    value: "second",
  },
  {
    name: "generic-assignment",
    re: /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;]{4,}/gi,
    to: `$1${MASK}`,
    value: "after",
  },
  {
    // the scheme is looked for backwards from "://", not from every letter
    name: "url-password",
    re: /(:\/\/(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:)[^\s@/]+@/gi,
    to: `$1${MASK}@`,
  },
]

/** Where the first registered secret is in the text, or -1. */
export function knownSecretAt(text: string): number {
  for (const value of known) {
    const at = text.indexOf(value)
    if (at >= 0) return at
  }
  return -1
}

/** Masks known secret shapes and every registered secret. */
export function filterSecrets(text: string): string {
  let out = text
  for (const value of known) out = out.split(value).join(MASK)
  for (const { re, to } of PATTERNS) out = out.replace(re, to as string)
  return out
}

/** Filters secrets, then applies the configured redaction. */
export function redact(text: string, mode: Redact): string {
  const clean = filterSecrets(text)
  if (mode.mode === "title") return "(details hidden, open OpenCode)"
  if (mode.mode === "head" && clean.length > mode.n)
    return `${clean.slice(0, mode.n)}…`
  return clean
}

export function parseRedact(value: unknown): Redact | undefined {
  if (value === undefined || value === "full") return { mode: "full" }
  if (value === "title") return { mode: "title" }
  const m = typeof value === "string" ? /^head:(\d+)$/.exec(value) : null
  if (m && Number(m[1]) > 0) return { mode: "head", n: Number(m[1]) }
  return undefined
}
