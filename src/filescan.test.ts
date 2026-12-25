import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { findSecret } from "./filescan.ts"
import { filterSecrets } from "./filter.ts"
import { MAX_SCAN_BYTES, scanContents } from "./sendfile.ts"

// built here, so that no line of this file is a secret to a scanner
const eq = (name: string, value: string, sep = " = ") => name + sep + value
const q = (v: string) => `"${v}"`
const PW = "pass" + "word"
const AUTH = "Author" + "ization: "

const REFERENCES: Array<[string, string]> = [
  ["a.ts", "const " + eq("token", "process.env.API_TOKEN2")],
  ["a.go", eq("token", 'os.Getenv("API_TOKEN")', " := ")],
  ["a.go", eq("token", "r.Header.Get(name)", " := ")],
  ["a.ts", eq("token", "getToken()")],
  ["a.go", eq("secret", "[]byte(v)")],
  ["a.md", eq("Secret", "[]byte")],
  ["a.md", eq("Token", "[]string,", ": ")],
  ["a.go", eq("secret", "map[string]string")],
  ["a.go", eq("Secret", "[32]byte")],
  ["a.go", eq("Token", "[]*auth.Key)")],
  ["a.go", eq("secret", "[]interface{}")],
  ["a.ts", eq("token", "cfg.token")],
  ["a.go", eq("Token", "accessToken,", ": ")],
  ["a.py", eq("secret", "self.secrets[i]")],
  ["a.sh", eq("TOKEN", q("$OTHER_TOKEN"), "=")],
  ["a.sh", eq("TOKEN", "${OTHER}", "=")],
  ["a.sh", eq("TOKEN", "$(cat file)", "=")],
  ["a.yaml", eq("token", "<your-token>", ": ")],
  ["a.py", eq("api_key", q("xxxxxxxx"))],
  ["a.yaml", eq(PW, "changeme", ": ")],
  ["a.yaml", eq("secret", "[]byte", ": ")],
  ["a.md", eq(PW, "string", ": ")],
  ["a.py", eq(PW, "Optional[str]", ": ")],
  ["a.ts", eq(PW, "string = process.env.DB_PASSWORD", ": ")],
  ["a.sh", eq("DB_PASSWORD", "${DB_PASSWORD:-}", "=")],
  ["a.sh", eq("DB_PASSWORD", "${DB_PASSWORD:-${OTHER}}", "=")],
  ["a.sh", eq("DB_PASSWORD", "${DB_PASSWORD:-changeme}", "=")],
  ["a.yaml", eq("token", "${{secrets.API}}", ": ")],
  ["a.env", eq(PW, "%DB_PASS%", "=")],
  ["a.md", "https://host/x?token=${T}&page=2"],
  ["a.md", AUTH + "Bearer {{ token }}"],
  ["a.py", "h = f" + q("Bearer {token}")],
  ["a.md", AUTH + "Bearer $TOKEN"],
  ["a.ts", "authorization: `Bearer ${token}`"],
  ["a.md", AUTH + "Bearer <token>"],
  ["a.go", "h.Set(" + q(AUTH + "Bearer ") + " + tok)"],
  ["a.go", "usage: Token args.Token"],
]

const LITERALS: Array<[string, string, string]> = [
  // a type annotation in front of the literal
  [
    "a.ts",
    "const " + eq(PW + ": string", q("Sup3rS3cret!9")),
    "generic-assignment",
  ],
  [
    "a.py",
    eq(PW + ": Optional[str]", q("Sup3rS3cret!9")),
    "generic-assignment",
  ],
  [
    "a.go",
    eq("secret []byte; token", "[]byte = " + q("hunter2x")),
    "generic-assignment",
  ],
  [
    "a.md",
    eq("secret: map[string]string", q("Sup3rS3cret!9")),
    "generic-assignment",
  ],
  // a typed literal wrapped to the next line
  [
    "a.ts",
    "const " + eq(PW + ": string", "\n  " + q("Sup3rS3cret!9"), " ="),
    "generic-assignment",
  ],
  [
    "a.py",
    eq(PW + ": str", "(\n    " + q("Sup3rS3cret!9") + "\n)"),
    "generic-assignment",
  ],
  // half a placeholder is a literal
  [
    "a.sh",
    eq("DB_PASSWORD", "${DB_PASSWORD:-Sup3rS3cret9}", "="),
    "generic-assignment",
  ],
  ["a.py", eq(PW, q("%Xk9vQ2mZ")), "generic-assignment"],
  ["a.yaml", eq(PW, "'{Xk9vQ2mZ}'", ": "), "generic-assignment"],
  [".env", eq(PW, "$Tr0ub4dor", "="), "generic-assignment"],
  ["a.sh", eq(PW, "${A}Sup3rS3cret9", "="), "generic-assignment"],
  ["a.md", eq("secret", "[]Sup3rS3cret9"), "generic-assignment"],
  // an exempt value does not hide the next one
  [
    "a.sh",
    "u=?token=${T}&" + eq(PW, "Sup3rS3cret9", "="),
    "generic-assignment",
  ],
  ["a.go", "x(token=f(&" + eq(PW, "Sup3rS3cret9", "="), "generic-assignment"],
  // names and calls are references only in source code
  ["a.md", eq(PW, "correcthorsebattery", ": "), "generic-assignment"],
  [".my.cnf", eq(PW, "correcthorsebattery", ": "), "generic-assignment"],
  ["a.txt", eq(PW, "Summer2024(!)", ": "), "generic-assignment"],
  ["a.py", "h = " + q("Bearer QwErTyUiOpAsDf"), "bearer/basic/token"],
  ["a.py", "h = " + q(AUTH + "Bearer QwErTyUiOpAsDf"), "authz-header"],

  ["a.ts", eq("token", q("s3cr3tvalue")), "generic-assignment"],
  ["a.md", eq("secret", "[x9]kQ7rT2"), "generic-assignment"],
  ["a.go", eq("secret", "[]byte(" + q("hunter2x") + ")"), "generic-assignment"],
  ["a.go", eq("secret", "[]byte{0x41,0x42}"), "generic-assignment"],
  ["a.ts", eq("token", "'abcdefgh'", ": "), "generic-assignment"],
  ["a.go", eq(PW, q("correcthorse")), "generic-assignment"],
  ["a.go", "dsn := " + q(eq(PW, "hunter2x", "=")), "generic-assignment"],
  ["a.yaml", eq(PW, "correcthorse", ": "), "generic-assignment"],
  [".env", eq("API_TOKEN", "abc123def456", "="), "generic-assignment"],
  ["a.sh", eq("PASSWORD", "correcthorse", "="), "generic-assignment"],
  ["netrc", eq(PW, "correcthorse", ": "), "generic-assignment"],
  ["a.py", eq(PW, q("$2b$12$abcdefgh")), "generic-assignment"],
  ["a.md", AUTH + "Bearer abc123def456ghi", "authz-header"],
  ["a.sh", "curl -H " + q(AUTH + "Basic dXNlcjpwYXNz"), "authz-header"],
  ["a.md", "Bearer 9f8a7b6c5d4e3f2a1b", "bearer/basic/token"],
]

describe("the secret check of a sent file", () => {
  it("lets a variable, a call, an env lookup or a placeholder through", () => {
    for (const [name, line] of REFERENCES)
      assert.equal(findSecret(line, name), undefined, `${name}: ${line}`)
  })

  it("refuses a literal value, naming the pattern and the line", () => {
    for (const [name, line, pattern] of LITERALS)
      assert.deepEqual(
        findSecret("one\ntwo\n" + line + "\n", name),
        { pattern, line: 3 },
        `${name}: ${line}`,
      )
  })

  it("leaves message scrubbing as strict as it was", () => {
    for (const line of [
      eq("token", "cfg.token"),
      eq(PW, "getPassword()"),
      AUTH + "Bearer $TOKEN_2",
      eq("TOKEN", "$OTHER_TOKEN", "="),
    ])
      assert.notEqual(filterSecrets(line), line)
  })

  it("does not read UTF-32 as UTF-16", async () => {
    const bytes = Buffer.from([0xff, 0xfe, 0, 0, 0x61, 0, 0, 0])
    const { note } = await scanContents(bytes, undefined, "a.txt")
    assert.match(note ?? "", /Not scanned/)
  })

  it("never puts the value in the refusal, and reads UTF-16 by its mark", async () => {
    const line = eq("token", q("s3cr3tvalue"))
    const le = Buffer.from("\ufeff" + line, "utf16le")
    for (const data of [Buffer.from(line), le, Buffer.from(le).swap16()]) {
      const { error } = await scanContents(data, undefined, "a.ts")
      assert.match(error ?? "", /\(generic-assignment, line 1\)/)
      assert.doesNotMatch(error ?? "", /s3cr3t/)
    }
  })
})

/** One line of `size` characters of `unit`. */
const long = (unit: string, size: number) =>
  unit.repeat(Math.ceil(size / unit.length)).slice(0, size)

describe("a long unbroken line", () => {
  it("is scanned at the largest scanned size", async () => {
    for (const unit of ["a", "eyJ-", "eyJ.", "a://", "token=${A} "]) {
      const scan = await scanContents(
        Buffer.from(long(unit, MAX_SCAN_BYTES)),
        undefined,
        "a.txt",
      )
      assert.deepEqual(scan, {}, unit)
    }
  })

  it("is refused when the scan takes too long", async () => {
    const { error } = await scanContents(
      Buffer.from(long("a", MAX_SCAN_BYTES)),
      undefined,
      "a.txt",
      1,
    )
    assert.match(error ?? "", /in time, so not sent/)
  })
})
