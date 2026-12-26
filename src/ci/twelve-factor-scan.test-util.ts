// The scans behind twelve-factor.yaml. Each takes the sources and returns its violations as "file: what".
import { glob, readFile } from "node:fs/promises"
import { join } from "node:path"

import ts from "typescript"

const ROOT = join(import.meta.dirname, "../..")

export type Source = { path: string; text: string; ast?: ts.SourceFile }

export const parse = (path: string, text: string): Source => ({
  path,
  text,
  ast: /\.(html|css)$/.test(path)
    ? undefined
    : ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true),
})

/** Every file of the plugin, the relay and the Mini App that runs somewhere: a new one is read without being listed. */
export async function shipped(): Promise<Source[]> {
  const out: Source[] = []
  const all = [
    "*.{js,ts,tsx}",
    "src/**/*.{js,ts,tsx}",
    "relay/src/**/*.{js,ts}",
    "miniapp/**/*.{js,html,css}",
  ]
  for await (const p of glob(all, { cwd: ROOT }))
    if (!/\.test(-util)?\./.test(p))
      out.push(parse(p, await readFile(join(ROOT, p), "utf8")))
  return out.toSorted((a, b) => (a.path < b.path ? -1 : 1))
}

function* walk(node: ts.Node): Generator<ts.Node> {
  yield node
  const children: ts.Node[] = []
  node.forEachChild((c) => void children.push(c))
  for (const c of children) yield* walk(c)
}

const scan = (
  sources: Source[],
  find: (s: Source, add: (what: string) => void) => void,
): string[] => {
  const out: string[] = []
  for (const s of sources) find(s, (what) => out.push(`${s.path}: ${what}`))
  return out
}

// Factor 2: outside programs.

const CHILD = /^(node:)?child_process$/
const STARTERS = /^(exec|execFile|spawn|fork)(Sync)?$/

/** The value is only tested (`!err`, `err ? a : b`, `if (err)`), so what went wrong is lost. */
function onlyTested(ref: ts.Node): boolean {
  const p = ref.parent
  if (ts.isPropertyAccessExpression(p) || ts.isParenthesizedExpression(p))
    return onlyTested(p)
  if (ts.isPrefixUnaryExpression(p) || ts.isTypeOfExpression(p)) return true
  if (ts.isBinaryExpression(p)) return p.left === ref || onlyTested(p)
  if (ts.isConditionalExpression(p)) return p.condition === ref
  return ts.isIfStatement(p)
}

const reads = (name: ts.Node | undefined, body: ts.Node): boolean =>
  name !== undefined &&
  [...walk(body)].some(
    (n) =>
      ts.isIdentifier(n) &&
      n.text === name.getText() &&
      !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
      !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
      !onlyTested(n),
  )

const isFn = (n?: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression =>
  n !== undefined && (ts.isArrowFunction(n) || ts.isFunctionExpression(n))

/** A handler reads its error. One that is only named is not followed, so it counts as not reading it. */
const handles = (fn?: ts.Node): boolean =>
  isFn(fn) && reads(fn.parameters[0]?.name, fn.body)

/** The error of a start that throws or rejects reaches a caller or a handler that reads it. */
function surfaces(call: ts.Node): boolean {
  for (let n = call; n.parent; n = n.parent) {
    const p = n.parent
    if (
      ts.isPropertyAccessExpression(p) &&
      p.expression === n &&
      ts.isCallExpression(p.parent)
    ) {
      const args = p.parent.arguments
      if (p.name.text === "catch") return handles(args[0])
      if (p.name.text === "then" && args[1]) return handles(args[1])
    }
    if (ts.isTryStatement(p) && p.tryBlock === n && p.catchClause)
      return reads(p.catchClause.variableDeclaration?.name, p.catchClause.block)
    if (ts.isFunctionLike(p)) return true
  }
  return true
}

/** A started child whose "error" event has a listener, or a spawnSync result whose `error` is read. */
function watched(call: ts.CallExpression, file: ts.SourceFile): boolean {
  const child = ts.isVariableDeclaration(call.parent)
    ? call.parent.name.getText()
    : call.getText()
  const text = file.text.replaceAll(/\s+/g, "")
  const c = child.replaceAll(/\s+/g, "")
  return [`${c}.on("error",`, `${c}.once("error",`, `${c}.error`].some((x) =>
    text.includes(x),
  )
}

export const programs = (sources: Source[], readme: string): string[] =>
  scan(sources, ({ ast }, add) => {
    if (!ast) return
    const starters = new Map<string, string>()
    const spaces = new Set<string>()
    const promised = new Set<string>()
    for (const n of ast.statements) {
      if (!ts.isImportDeclaration(n) || !n.importClause) continue
      if (!CHILD.test((n.moduleSpecifier as ts.StringLiteral).text)) continue
      const { name, namedBindings: b } = n.importClause
      if (name) spaces.add(name.text)
      if (b && ts.isNamespaceImport(b)) spaces.add(b.name.text)
      if (b && ts.isNamedImports(b))
        for (const e of b.elements) {
          const what = (e.propertyName ?? e.name).text
          if (STARTERS.test(what)) starters.set(e.name.text, what)
        }
    }
    const starter = (n: ts.Node): string | undefined => {
      if (ts.isIdentifier(n)) return starters.get(n.text)
      return ts.isPropertyAccessExpression(n) &&
        spaces.has(n.expression.getText()) &&
        STARTERS.test(n.name.text)
        ? n.name.text
        : undefined
    }

    for (const n of walk(ast)) {
      if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
        if (CHILD.test((n.moduleSpecifier as ts.StringLiteral).text))
          add("hands on child_process")
        continue
      }
      const what = starter(n)
      const up = n.parent
      if (what && !(ts.isCallExpression(up) && up.expression === n)) {
        const wrapped =
          ts.isCallExpression(up) &&
          up.expression.getText() === "promisify" &&
          ts.isVariableDeclaration(up.parent)
        if (wrapped)
          promised.add((up.parent as ts.VariableDeclaration).name.getText())
        else if (
          !ts.isImportSpecifier(up) &&
          !ts.isPropertyAccessExpression(up)
        )
          add(`hands on ${what}`)
      }
      if (!ts.isCallExpression(n)) continue
      const callee = n.expression
      const [first] = n.arguments
      if (
        (callee.kind === ts.SyntaxKind.ImportKeyword ||
          callee.getText() === "require") &&
        first &&
        ts.isStringLiteralLike(first) &&
        CHILD.test(first.text)
      )
        add(`loads ${first.text} at run time`)
      const how =
        starter(callee) ?? (promised.has(callee.getText()) ? "await" : "")
      if (!how || !first) continue

      const literal = ts.isStringLiteralLike(first)
      const program = literal ? first.text.split(" ")[0] : first.getText()
      if (!literal || !readme.includes(`\`${program}\``)) add(`runs ${program}`)
      const last = n.arguments.at(-1)
      const reported =
        how === "await" || /^exec.*Sync$/.test(how)
          ? surfaces(n)
          : how.startsWith("exec") && isFn(last)
            ? handles(last)
            : watched(n, ast)
      if (!reported) add(`drops the error of ${program}`)
    }
  })

// Factors 3 and 4: addresses. A URL is a default (3) when a setting can replace it, and fixed (4) when none can.

const URLS = /\b(?:https?|wss?):\/\/[\w[][^\s"'`<>;)]*/g

type Literal = { text: string; node?: ts.Node }

function literals({ ast, text }: Source): Literal[] {
  if (!ast) return [{ text: text.replaceAll(/<!--.*?-->|\/\*.*?\*\//gs, "") }]
  const out: Literal[] = []
  for (const n of walk(ast))
    if (
      ts.isStringLiteralLike(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddleOrTemplateTail(n) ||
      ts.isJsxText(n)
    )
      out.push({ text: n.text, node: n })
  return out
}

function isDefault(n?: ts.Node): boolean {
  const p = n?.parent
  if (!p) return false
  if (ts.isBinaryExpression(p))
    return (
      p.right === n &&
      [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(
        p.operatorToken.kind,
      )
    )
  return (ts.isParameter(p) || ts.isBindingElement(p)) && p.initializer === n
}

/** `new URL(path, "http://x")`: a base that only makes a path parse, a name no resolver knows. */
const isPlaceholder = (url: string, n?: ts.Node): boolean =>
  n !== undefined &&
  ts.isNewExpression(n.parent) &&
  n.parent.expression.getText() === "URL" &&
  /^http:\/\/(?!localhost)[a-z]+$/.test(url)

const PRIVATE = [
  /(?:\/Users|\/home)\/[\w.-]+[^\s"'`]*/g,
  /\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b)(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /\b[\w-]+(?:\.[\w-]+)*\.(?:internal|local|lan|corp|ts\.net)\b(?![.\w])/g,
]
const TOKENS =
  /\b\d{8,10}:[\w-]{35}|\bgh[pousr]_\w{30,}|\bgithub_pat_\w{30,}|\bxox[abp]-[\w-]{10,}|\bAKIA[A-Z0-9]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY/g

export const addresses = (sources: Source[]): string[] =>
  scan(sources, (s, add) => {
    for (const { text, node } of literals(s)) {
      for (const re of PRIVATE) for (const [m] of text.matchAll(re)) add(m)
      // Never the value: this ends in a public log.
      for (const _ of text.matchAll(TOKENS)) add("a token")
      if (isDefault(node)) for (const [m] of text.matchAll(URLS)) add(m)
    }
  })

export const services = (sources: Source[]): string[] =>
  scan(sources, (s, add) => {
    for (const { text, node } of literals(s))
      if (!isDefault(node))
        for (const [m] of text.matchAll(URLS))
          if (!isPlaceholder(m, node)) add(m)
  })

// Factor 11: logs.

const SHARED = ["ts", "level", "svc"]

export const logs = (sources: Source[]): string[] =>
  scan(sources, ({ ast }, add) => {
    if (!ast) return
    const isLogger = ast.statements.some(
      (n) =>
        ts.isFunctionDeclaration(n) &&
        n.name?.text === "log" &&
        n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
    )
    for (const n of walk(ast)) {
      if (!ts.isCallExpression(n)) continue
      const callee = n.expression.getText().replace(/^globalThis\./, "")
      if (callee.startsWith("console.")) add(`logs with ${callee}`)
      if (!isLogger) {
        if (/^process\.std(out|err)\.write$/.test(callee))
          add(`logs with ${callee}`)
        continue
      }
      if (/(^|\.)(appendFile|writeFile|createWriteStream)(Sync)?$/.test(callee))
        add(`logs to a file with ${callee}`)
      const [line] = n.arguments
      if (callee !== "JSON.stringify" || !line) continue
      const has = ts.isObjectLiteralExpression(line)
        ? line.properties.map((p) => p.name?.getText())
        : []
      const missing = SHARED.filter((f) => !has.includes(f))
      if (missing.length) add(`log lines have no ${missing.join(", ")}`)
    }
  })
