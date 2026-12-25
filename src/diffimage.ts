import { filterSecrets } from "./filter.ts"
import { glyph, WRAP_MARK } from "./font.ts"
import { encodePng, type Rgb } from "./png.ts"
import { access, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { globToRegExp } from "./routing.ts"
import { type Scrub, scrubAll } from "./scrub.ts"

export type DiffFile = {
  file: string
  status: string
  additions: number
  deletions: number
  patch: string
  /** The rule that hides the content. */
  hide?: string
}

export type DiffTheme = "dark" | "light"

export type DiffOptions = {
  /** Globs of files that are named and not drawn. */
  exclude: string[]
  theme: DiffTheme
  /** Applied to every file name that is shown. */
  name?: (file: string) => string
}

export const DEFAULT_EXCLUDE = [
  "**/.env*",
  "**/*.pem",
  "**/*.key",
  "**/*secret*",
  "**/*secret*/**",
  "**/id_*",
  "**/.npmrc",
  "**/.netrc",
  "**/credentials.json",
  "**/*.p12",
  "**/*kubeconfig*",
  "**/.kube/config",
  "**/.pgpass",
  "**/.git-credentials",
  "**/*.tfstate",
  "**/*.tfstate.*",
]

/** 56 columns of 16 px: a phone shows the image about 390 pt wide. */
export const COLUMNS = 56
const NUMBER_COLS = 4
const TEXT_COLS = COLUMNS - NUMBER_COLS - 1
const CELL_W = 16
const CELL_H = 32
const PAD_X = 2
const PAD_Y = 4
export const IMAGE_WIDTH = COLUMNS * CELL_W + 2 * PAD_X
/**
 * Telegram shrinks a photo longer than 1280 px, which would make the text
 * unreadable; 38 rows of 32 px and the padding stay under it.
 */
export const ROWS_PER_IMAGE = 38
export const MAX_IMAGES = 3
export const MAX_PATCH_BYTES = 20 * 1024 * 1024

type Kind = "file" | "hunk" | "add" | "del" | "ctx" | "note"
type Row = {
  kind: Kind
  /** One code point a cell. */
  text: string[]
  number?: number
  /** Continues the row above. */
  cont?: boolean
}

// Indices into the palette.
const BG = 0
const ADD = 1
const DEL = 2
const FILE = 3
const HUNK = 4
const FG = 5
const GUTTER = 6
const HDR = 7

const hex = (s: string): Rgb => [
  parseInt(s.slice(1, 3), 16),
  parseInt(s.slice(3, 5), 16),
  parseInt(s.slice(5, 7), 16),
]

const PALETTES: Record<DiffTheme, string[]> = {
  dark: [
    "#0d1117",
    "#0f3d1f",
    "#4a1519",
    "#1f4e8c",
    "#16273d",
    "#e6edf3",
    "#b1bac4",
    "#ffffff",
  ],
  light: [
    "#ffffff",
    "#ccf0d3",
    "#ffd7d5",
    "#0550ae",
    "#ddf4ff",
    "#1f2328",
    "#57606a",
    "#ffffff",
  ],
}

export function palette(theme: DiffTheme): Rgb[] {
  return PALETTES[theme].map(hex)
}

/** The text and background colours that are drawn together. */
export const COLOUR_PAIRS: Array<[text: number, background: number]> = [
  [FG, BG],
  [FG, ADD],
  [FG, DEL],
  [FG, HUNK],
  [GUTTER, BG],
  [GUTTER, ADD],
  [GUTTER, DEL],
  [HDR, FILE],
]

const BACKGROUND: Record<Kind, number> = {
  file: FILE,
  hunk: HUNK,
  add: ADD,
  del: DEL,
  ctx: BG,
  note: BG,
}

// a configured list adds to the built-in one, never replaces it
type Rule = { name: string; re: RegExp }

const rule = (glob: string, name = glob): Rule => ({
  name,
  re: new RegExp(globToRegExp(glob).source, "i"),
})

const BUILT_IN = DEFAULT_EXCLUDE.map((g) => rule(g))

/** The configured globs that are not built in: they add, never replace. */
const added = (exclude: string[]) =>
  exclude
    .filter((g) => !DEFAULT_EXCLUDE.includes(g))
    .map((g) => rule(g, `diff.exclude ${g}`))

/** Folders that hold credentials: everything under one is hidden, at any level. */
const KNOWN =
  /(?:^|\/)(\.ssh|\.kube|\.gnupg|\.aws|\.azure|\.password-store|\.config\/gh|\.config\/gcloud)(?=\/|$)/i

const ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
}

/** A name as git quotes it, C escapes and octal bytes, back to the name. */
function unquote(name: string) {
  const quoted = /^"(.*)"$/s.exec(name)?.[1]
  if (quoted === undefined) return name
  const bytes = Buffer.from(quoted, "utf8")
    .toString("latin1")
    .replace(/\\([0-7]{3}|.)/gs, (_, c: string) =>
      c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : (ESCAPES[c] ?? c),
    )
  return Buffer.from(bytes, "latin1").toString("utf8")
}

const slashed = (path: string) => path.replace(/\\/g, "/")

/** The first rule the path, or a folder on the way to it, falls under. */
function matching(path: string, rules: Rule[]): string | undefined {
  const parts = slashed(path).split("/")
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join("/"))
  return rules.find((r) => paths.some((p) => p !== "" && r.re.test(p)))?.name
}

const known = (path: string) => {
  const found = KNOWN.exec(slashed(path))?.[1]
  return found && `folder ${found}`
}

/**
 * The path from `base`, when it is under it. Letter case is ignored: a file
 * system may not tell the two apart, and more is hidden that way.
 */
const under = (base: string, path: string) => {
  const prefix = slashed(base).replace(/\/?$/, "/")
  return path.toLowerCase().startsWith(prefix.toLowerCase())
    ? path.slice(prefix.length) || undefined
    : undefined
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

const resolved = (path: string) => realpath(path).catch(() => resolve(path))

async function repository(path: string): Promise<string | undefined> {
  for (let at = dirname(path); ; at = dirname(at)) {
    if (await exists(join(at, ".git"))) return at
    if (at === dirname(at)) return undefined
  }
}

/**
 * Which secret-file rule a path falls under. Built-in name globs see the path
 * from the session's repository root, never that folder or above; with no
 * repository, every level under home. A `.git` further down moves nothing, so
 * a file cannot hide a folder's name. Outside the session's tree, the file's own
 * repository counts. Configured globs also see it in full and
 * from the session's folder `dir`.
 */
export function secretCheck(exclude: string[], dir: string, home = homedir()) {
  const own = added(exclude)
  const all = [...BUILT_IN, ...own]
  const homes = Promise.all([resolve(home), resolved(home)])
  const dirs = Promise.all([resolve(dir), resolved(dir)])

  /** The session's folders, each with the root of its repository. */
  const trees = dirs.then((all) =>
    Promise.all(
      all.map(async (d) => ({ d, root: await repository(join(d, "x")) })),
    ),
  )

  /** For an absolute path, as it is given. */
  const path = async (abs: string): Promise<string | undefined> => {
    const folder = known(abs)
    if (folder) return folder
    const tree = (await trees).find((t) => under(t.root ?? t.d, abs))
    const root = tree ? tree.root : await repository(abs)
    const from = root
      ? under(root, abs)
      : (await homes).map((h) => under(h, abs)).find(Boolean)
    const found = matching(from ?? abs, BUILT_IN)
    if (found) return found
    for (const p of [
      abs,
      root && under(root, abs),
      ...(await dirs).map((d) => under(d, abs)),
    ]) {
      const custom = p && matching(p, own)
      if (custom) return custom
    }
    return undefined
  }

  /** For a name in a diff: relative to the session's folder or its repository. */
  const name = async (file: string): Promise<string | undefined> => {
    const found = known(file) ?? matching(file, all)
    if (found) return found
    const bases = new Set(
      (await trees).flatMap((t) => [t.d, ...(t.root ? [t.root] : [])]),
    )
    for (const b of bases) {
      const at = await path(join(b, file))
      if (at) return at
    }
    return undefined
  }

  return { path, name }
}

/** The names in a patch's head: a renamed or copied file keeps its old one there. */
const HEAD_NAME =
  /^(?:(?:rename|copy) (?:from|to) |(?:---|\+\+\+) (?:[ab]\/)?)([^\t\n]+)/gm

/** A line of a hunk: added, removed or context. File head lines are not. */
const BODY = /^(?![-+]{3} )([-+ ])(.*)$/gm

/**
 * The files with the hidden ones marked, and every line or assigned value of a
 * hidden file masked in the others: a secret renamed or copied keeps its text.
 */
/** A file's names, old and new, as git may write them. */
const names = (f: DiffFile) =>
  [
    f.file,
    ...[...f.patch.split(/^@@/m)[0].matchAll(HEAD_NAME)].map((m) => m[1]),
  ]
    .map(unquote)
    // git heads a name with a/ or b/; the folder may also be really named so
    .flatMap((n) => [n, n.replace(/^[ab]\//, "")])

function guard(files: DiffFile[], o: Pick<DiffOptions, "exclude">) {
  const rules = [...BUILT_IN, ...added(o.exclude)]
  const marked = files.map((f) => ({
    ...f,
    hide:
      f.hide ??
      names(f)
        .map((n) => known(n) ?? matching(n, rules))
        .find(Boolean),
  }))
  const secrets = new Set<string>()
  for (const f of marked.filter((f) => f.hide))
    for (const [, , line] of f.patch.matchAll(BODY)) {
      const text = line.trim()
      if (text.length >= 8) secrets.add(text)
      const value = /[=:]\s*["']?([^"'\s,;]{6,})/.exec(text)?.[1]
      if (value) secrets.add(value)
    }
  // longest first, so a whole line goes before the value inside it
  const masked = [...secrets].sort((a, b) => b.length - a.length)
  return marked.map((f) =>
    f.hide
      ? f
      : {
          ...f,
          patch: f.patch.replace(BODY, (_, sign: string, line: string) => {
            for (const s of masked) line = line.split(s).join("[redacted]")
            return sign + line
          }),
        },
  )
}

/** What is said instead of a hidden file's content. */
export const leftOut = (file: string, rule: string) =>
  `content of ${file} left out: ${rule}`

/**
 * What of a diff may leave: a hidden file keeps only the names in its head, the
 * rest is masked, by the scrubber too. It throws when the scrubber cannot answer.
 */
export async function showable(
  files: DiffFile[],
  exclude: string[],
  scrub?: Scrub,
  /** The folder the diff was taken in; unknown, nothing is shown. */
  dir?: string,
) {
  const check = dir ? secretCheck(exclude, dir) : undefined
  const ruled = await Promise.all(
    files.map(async (f) => {
      if (!check) return { ...f, hide: "the session's folder is unknown" }
      for (const n of names(f)) {
        const hide = await check.name(n)
        if (hide) return { ...f, hide }
      }
      return f
    }),
  )
  const safe = guard(ruled, { exclude }).map((f) => ({
    ...f,
    patch: f.hide
      ? [...f.patch.split(/^@@/m)[0].matchAll(HEAD_NAME)]
          .map((m) => m[0])
          .join("\n")
      : filterSecrets(f.patch),
  }))
  if (!scrub) return safe
  const out = await scrubAll(scrub, [
    ...safe.map((f) => f.patch),
    ...safe.map((f) => f.file),
  ])
  return safe.map((f, i) => ({
    ...f,
    patch: out[i],
    file: out[safe.length + i],
  }))
}

const BINARY = /^Binary files .* differ$|^GIT binary patch/m
const HUNK_HEAD = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

function header(f: DiffFile, name: string): string {
  const status = !f.status || f.status === "modified" ? "" : f.status + " "
  return `${status}${name} +${f.additions} -${f.deletions}`
}

/** Splits a line over rows of `first` cells, then `rest` cells; the continuations are marked. */
function wrap(kind: Kind, text: string, width: number, number?: number): Row[] {
  const cells = Array.from(text.replace(/\r/g, "").replace(/\t/g, "    "))
  const rows: Row[] = []
  for (let i = 0; i === 0 || i < cells.length; i += width)
    rows.push({
      kind,
      text: cells.slice(i, i + width),
      number: i === 0 ? number : undefined,
      cont: i > 0 || undefined,
    })
  return rows
}

function rowsOf(f: DiffFile, o: DiffOptions): Row[] {
  const name = o.name ? o.name(f.file) : f.file
  const out = wrap("file", header(f, name), COLUMNS)
  if (f.hide)
    return [...out, ...wrap("note", `content hidden: ${f.hide}`, COLUMNS)]
  const patch = filterSecrets(f.patch)
  if (BINARY.test(patch) || (!patch.trim() && !f.additions && !f.deletions))
    return [...out, ...wrap("note", "binary, not shown", COLUMNS)]
  let oldAt = 0
  let newAt = 0
  let inHunk = false
  const lines = patch.split("\n")
  lines.forEach((line, i) => {
    const h = HUNK_HEAD.exec(line)
    if (h) {
      oldAt = Number(h[1])
      newAt = Number(h[2])
      inHunk = true
      out.push(...wrap("hunk", line, COLUMNS))
    } else if (!inHunk || line.startsWith("\\")) return
    else if (line.startsWith("+"))
      out.push(...wrap("add", line.slice(1), TEXT_COLS, newAt++))
    else if (line.startsWith("-"))
      out.push(...wrap("del", line.slice(1), TEXT_COLS, oldAt++))
    else if (line.startsWith(" ") || (line === "" && i < lines.length - 1)) {
      out.push(...wrap("ctx", line.slice(1), TEXT_COLS, newAt++))
      oldAt++
    }
  })
  return out
}

function paint(rows: Row[]): {
  width: number
  height: number
  pixels: Uint8Array
} {
  const width = IMAGE_WIDTH
  const height = rows.length * CELL_H + 2 * PAD_Y
  const pixels = new Uint8Array(width * height) // BG is 0
  const cell = (col: number, rowAt: number, ch: string, color: number) => {
    const g = glyph(ch.codePointAt(0) ?? 0x20)
    const x0 = PAD_X + col * CELL_W
    const y0 = PAD_Y + rowAt * CELL_H
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 8; x++)
        if (g[y] & (0x80 >> x))
          for (let dy = 0; dy < 2; dy++)
            pixels.fill(
              color,
              (y0 + y * 2 + dy) * width + x0 + x * 2,
              (y0 + y * 2 + dy) * width + x0 + x * 2 + 2,
            )
  }
  rows.forEach((r, i) => {
    const bg = BACKGROUND[r.kind]
    if (bg !== BG)
      pixels.fill(
        bg,
        (PAD_Y + i * CELL_H) * width,
        (PAD_Y + (i + 1) * CELL_H) * width,
      )
    const wide = r.kind === "file" || r.kind === "hunk" || r.kind === "note"
    const color = r.kind === "file" ? HDR : r.kind === "note" ? GUTTER : FG
    if (wide) {
      const text = r.cont ? [WRAP_MARK, ...r.text] : r.text
      text.slice(0, COLUMNS).forEach((ch, c) => cell(c, i, ch, color))
      return
    }
    if (r.number !== undefined)
      String(r.number)
        .slice(-NUMBER_COLS)
        .padStart(NUMBER_COLS)
        .split("")
        .forEach((ch, c) => cell(c, i, ch, GUTTER))
    const marker = r.cont
      ? WRAP_MARK
      : r.kind === "add"
        ? "+"
        : r.kind === "del"
          ? "-"
          : " "
    cell(NUMBER_COLS, i, marker, FG)
    r.text.forEach((ch, c) => cell(NUMBER_COLS + 1 + c, i, ch, FG))
  })
  return { width, height, pixels }
}

export type Drawn = {
  images: Uint8Array[]
  /** Lines that did not fit in the images; they are only in the patch. */
  omitted: number
}

/** Draws the diff as up to three phone-sized PNGs. */
export async function drawDiff(
  files: DiffFile[],
  o: DiffOptions,
  encode: typeof encodePng = encodePng,
): Promise<Drawn> {
  const rows = guard(files, o).flatMap((f) => rowsOf(f, o))
  const pages: Row[][] = []
  for (let i = 0; i < rows.length; i += ROWS_PER_IMAGE)
    pages.push(rows.slice(i, i + ROWS_PER_IMAGE))
  const shown = pages.slice(0, MAX_IMAGES)
  const images: Uint8Array[] = []
  for (const page of shown) {
    const p = paint(page)
    images.push(await encode(p.width, p.height, p.pixels, palette(o.theme)))
  }
  const omitted = pages
    .slice(MAX_IMAGES)
    .flat()
    .filter((r) => !r.cont).length
  return { images, omitted }
}

/** The patch of every file that is not hidden, with secret shapes masked, cut at 20 MB. */
export function buildPatch(
  files: DiffFile[],
  o: DiffOptions,
  limit = MAX_PATCH_BYTES,
): string {
  const safe = guard(files, o)
  // the notes come first, so a cut never takes them
  const text = [
    ...safe
      .filter((f) => f.hide)
      .map((f) => "# " + leftOut(o.name ? o.name(f.file) : f.file, f.hide!)),
    ...safe
      .filter((f) => !f.hide)
      .map((f) => filterSecrets(f.patch).replace(/\s+$/, "")),
  ]
    .filter(Boolean)
    .join("\n")
  if (Buffer.byteLength(text) <= limit) return text
  return (
    Buffer.from(text).subarray(0, limit).toString("utf8") +
    "\n[cut: the patch is longer than 20 MB]\n"
  )
}

/** The files by name, and which are hidden. */
export function fileList(files: DiffFile[], o: DiffOptions): string[] {
  return guard(files, o).map((f) => {
    const name = o.name ? o.name(f.file) : f.file
    return f.hide ? `${name} (content hidden: ${f.hide})` : name
  })
}
