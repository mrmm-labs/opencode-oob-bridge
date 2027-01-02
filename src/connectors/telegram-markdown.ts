/**
 * Markdown to Telegram HTML for what an assistant writes: fenced and inline
 * code, bold, italic, strikethrough, links, headings, lists and quotes.
 * Everything else is plain text, and all text is escaped first, so nothing the
 * model writes can become markup. A line whose tags do not balance falls back
 * to plain escaped text.
 */
import { esc } from "./telegram-render.ts"

export const LIMIT = 4096

const LANG = /^[\w+#.-]{1,20}$/
const SAFE_URL = /^(https?:\/\/|mailto:|tg:\/\/)[^\s"'<>()]+$/i

const balanced = (html: string): boolean => {
  const stack: string[] = []
  for (const m of html.matchAll(/<(\/?)([a-z]+)(?:\s[^>]*)?>/g)) {
    if (m[1]) {
      if (stack.pop() !== m[2]) return false
    } else stack.push(m[2])
  }
  return stack.length === 0
}

/** One line of inline markdown. */
export function inline(line: string): string {
  const codes: string[] = []
  const held = line.replace(/`([^`\n]+)`/g, (_, c: string) => {
    codes.push(`<code>${esc(c)}</code>`)
    return `\uE000${codes.length - 1}\uE000`
  })
  let t = esc(held)
  t = t.replace(
    /\[([^\]\n]+)\]\(([^)\s]+)\)/g,
    (all, text: string, url: string) => {
      // The url has been escaped as text: undo it for the check, keep it escaped for the attribute.
      const raw = url.replace(/&amp;/g, "&")
      return SAFE_URL.test(raw) ? `<a href="${url}">${text}</a>` : all
    },
  )
  t = t
    .replace(/\*\*(?=\S)([^\n]+?)(?<=\S)\*\*/g, "<b>$1</b>")
    .replace(/(?<![\w_])__(?=\S)([^\n]+?)(?<=\S)__(?![\w_])/g, "<b>$1</b>")
    .replace(/~~(?=\S)([^\n]+?)(?<=\S)~~/g, "<s>$1</s>")
    .replace(
      /(?<![\w*])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![\w*])/g,
      "<i>$1</i>",
    )
    .replace(/(?<![\w_])_(?![\s_])([^_\n]+?)(?<![\s_])_(?![\w_])/g, "<i>$1</i>")
  t = t.replace(/\uE000(\d+)\uE000/g, (_, i: string) => codes[Number(i)])
  return balanced(t) ? t : esc(line)
}

function textBlock(lines: string[]): string {
  const out: string[] = []
  let quote: string[] = []
  const flush = () => {
    if (quote.length) out.push(`<blockquote>${quote.join("\n")}</blockquote>`)
    quote = []
  }
  for (const line of lines) {
    const q = /^>\s?(.*)$/.exec(line)
    if (q) {
      quote.push(inline(q[1]))
      continue
    }
    flush()
    const h = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)
    if (h) {
      const body = inline(h[1])
      out.push(/<b>/.test(body) ? body : `<b>${body}</b>`)
      continue
    }
    const li = /^(\s*)[-*+]\s+(.*)$/.exec(line)
    if (li) {
      out.push(`${li[1]}• ${inline(li[2])}`)
      continue
    }
    out.push(inline(line))
  }
  flush()
  return out.join("\n")
}

const fence = /^```\s*([^\s`]*)\s*$/

type Block = {
  code: boolean
  lang: string
  lines: string[]
  /** A GFM table: the header row, the separator, then the rows. */
  table?: boolean
}

/** Widest a table can be, in monospace characters, to stay a `<pre>` grid. */
export const NARROW = 26

/** The cells of a table row; a pipe in a code span or after a backslash belongs to the cell. */
function cells(row: string): string[] {
  const out: string[] = []
  let cur = ""
  // An escaped backslash or pipe, a code span (closed by as many backticks as opened it), other backticks, a pipe.
  const parts = /\\[\\|]|(?<!`)(`+)(?!`)(?:.*?[^`])\1(?!`)|`+|\|/g
  let at = 0
  const s = row.trim().replace(/^\|/, "")
  for (const m of s.matchAll(parts)) {
    cur += s.slice(at, m.index)
    at = m.index + m[0].length
    if (m[0] === "|") {
      out.push(cur.trim())
      cur = ""
    } else cur += m[0].replaceAll("\\|", "|")
  }
  cur += s.slice(at)
  // A trailing pipe closes the last cell; without one the last cell is still open.
  if (cur.trim() || !/\|\s*$/.test(row)) out.push(cur.trim())
  return out
}

/** Whether `head` and `sep` start a GFM table. */
function startsTable(head: string, sep: string): boolean {
  if (!head.includes("|") || !sep.includes("|")) return false
  const marks = cells(sep)
  return (
    marks.every((c) => /^:?-+:?$/.test(c)) &&
    cells(head).length === marks.length
  )
}

/** A table grows by its longest line for each row: one past this many characters is left as text. */
const TABLE_MAX = 1_000_000

/** A longer text keeps its tables as they are: it could not be sent whole anyway. */
const TEXT_MAX = 100_000

/** Markdown reads a line indented this far as code. */
const INDENTED = /^(?: {4}| {0,3}\t)/

/** The table that starts at `from`: the line after its last row, and whether it is too big to rewrite. */
function tableAt(
  lines: string[],
  from: number,
): { end: number; big: boolean } | undefined {
  if (
    from + 1 >= lines.length ||
    INDENTED.test(lines[from]) ||
    !startsTable(lines[from], lines[from + 1])
  )
    return
  let j = from + 2
  let longest = lines[from].length
  while (j < lines.length && lines[j].trim() && lines[j].includes("|"))
    longest = Math.max(longest, lines[j++].length)
  return { end: j, big: (j - from) * longest > TABLE_MAX }
}

/** Cuts the tables out of a run of text lines. */
function carve(lines: string[]): Block[] {
  const out: Block[] = []
  let text: string[] = []
  const flush = () => {
    if (text.length) out.push({ code: false, lang: "", lines: text })
    text = []
  }
  for (let i = 0; i < lines.length; i++) {
    const t = tableAt(lines, i)
    if (!t) {
      text.push(lines[i])
      continue
    }
    const rows = lines.slice(i, t.end)
    if (t.big) for (const row of rows) text.push(row)
    else {
      flush()
      out.push({ code: false, lang: "", lines: rows, table: true })
    }
    i = t.end - 1
  }
  flush()
  return out
}

/** A cell with more markdown than this is too wide for the grid. */
const CELL_MAX = 200

/** A cell without its markdown, for the monospace grid. Slow on a long one: see CELL_MAX. */
const plain = (s: string): string =>
  s
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*\*(?=\S)([^\n]+?)(?<=\S)\*\*/g, "$1")
    .replace(/(?<![\w_])__(?=\S)([^\n]+?)(?<=\S)__(?![\w_])/g, "$1")
    .replace(/~~(?=\S)([^\n]+?)(?<=\S)~~/g, "$1")
    .replace(/(?<![\w*])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![\w*])/g, "$1")
    .replace(/(?<![\w_])_(?![\s_])([^_\n]+?)(?<![\s_])_(?![\w_])/g, "$1")

/** Columns a text takes: an emoji or a CJK character takes two. */
const width = (s: string) =>
  [...s].length +
  (s.match(
    /\p{Emoji_Presentation}|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/gu,
  )?.length ?? 0)

function pad(s: string, w: number, align: string): string {
  const gap = " ".repeat(Math.max(0, w - width(s)))
  if (align === "r") return gap + s
  if (align === "c") {
    const left = Math.floor(gap.length / 2)
    return gap.slice(0, left) + s + gap.slice(left)
  }
  return s + gap
}

type Table = {
  head: string[]
  rows: string[][]
  /** The table as aligned columns, when they fit and hide nothing. */
  grid?: string
}

function readTable(lines: string[]): Table {
  const body = lines.slice(2).map(cells)
  // A row may have more cells than the header: they are shown too.
  const n = body.reduce((m, r) => Math.max(m, r.length), cells(lines[0]).length)
  const fill = (r: string[]) => Array.from({ length: n }, (_, i) => r[i] ?? "")
  const head = fill(cells(lines[0]))
  const rows = body.map(fill)
  if ([head, ...rows].some((r) => r.some((c) => c.length > CELL_MAX)))
    return { head, rows }
  const aligns = fill(cells(lines[1])).map((c) =>
    c.startsWith(":") && c.endsWith(":") ? "c" : c.endsWith(":") ? "r" : "l",
  )
  const all = [head.map(plain), ...rows.map((r) => r.map(plain))]
  const widths = head.map((_, i) =>
    all.reduce((m, r) => Math.max(m, width(r[i])), 0),
  )
  // A grid is plain text: a link would lose its address, and bold its weight.
  const marked =
    head.some((c) => /\]\(/.test(c)) ||
    rows.some((r) =>
      r.some((c) => plain(c) !== c.replace(/`([^`\n]+)`/g, "$1")),
    )
  if (marked || widths.reduce((a, b) => a + b, 0) + 2 * (n - 1) > NARROW)
    return { head, rows }
  const line = (r: string[]) =>
    r
      .map((c, i) => pad(c, widths[i], aligns[i]))
      .join("  ")
      .trimEnd()
  const rule = widths.map((w) => "─".repeat(w)).join("  ")
  const grid = [line(all[0]), rule, ...all.slice(1).map(line)].join("\n")
  return { head, rows, grid }
}

/** One block per row: its first cell as a title, then a line for each other cell. */
function rowBlocks(
  { head, rows }: Table,
  cell: (c: string) => string,
  title: (c: string) => string,
): string {
  const full = rows.filter((r) => r.some(Boolean))
  if (!full.length) return head.filter(Boolean).map(cell).join("\n")
  const line = (c: string, i: number) =>
    !head[i] ? cell(c) : `${cell(head[i])}: ${c ? cell(c) : "–"}`
  return [
    ...(head[0] ? [`${cell(head[0])}:`] : []),
    ...full.map((r) =>
      [r[0] && title(r[0]), ...r.slice(1).map((c, i) => line(c, i + 1))]
        .filter(Boolean)
        .join("\n"),
    ),
  ].join("\n\n")
}

/** A table as a monospace grid when it is narrow, and as one block per row when it is not. */
function renderTable(lines: string[]): string {
  const t = readTable(lines)
  if (t.grid) return `<pre>${esc(t.grid)}</pre>`
  return rowBlocks(t, inline, (c) => {
    const html = inline(c)
    return /<b>/.test(html) ? html : `<b>${html}</b>`
  })
}

/** The same as Markdown, for a chat that has no tables. Nothing when a line of it would be read as something else. */
function tableText(lines: string[]): string | undefined {
  const t = readTable(lines)
  if (t.grid)
    return /^\s*(`{3}|~{3})/m.test(t.grid)
      ? undefined
      : `\`\`\`\n${t.grid}\n\`\`\``
  // Bold around other markup is not read by every chat.
  const s = rowBlocks(
    t,
    (c) => c,
    (c) => (/[*`[\]]|\\$/.test(c) ? c : `**${c}**`),
  )
  return /^\s*(\||`{3}|~{3}|#{1,6}\s)/m.test(s) ? undefined : s
}

/**
 * Markdown with each table rewritten for a narrow screen, and everything else
 * as it was. With `open` the text is still being written: a table at its end is
 * left out until it is whole.
 */
export function phoneTables(md: string, open = false): string {
  if (md.length > TEXT_MAX) return md
  const lines = md.split("\n")
  const out: string[] = []
  let mark = ""
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const f = /^\s*(`{3,}|~{3,})(.*)$/.exec(line)
    const table = mark || f ? undefined : tableAt(lines, i)
    if (mark) {
      if (f?.[1].startsWith(mark) && !f[2].trim()) mark = ""
    } else if (f) mark = f[1]
    else if (table) {
      const { end, big } = table
      if (open && end === lines.length) break
      const rows = lines.slice(i, end)
      const text = big ? undefined : tableText(rows)
      if (text === undefined) for (const row of rows) out.push(row)
      else {
        if (out.at(-1)?.trim()) out.push("")
        out.push(text)
        if (lines[end]?.trim()) out.push("")
      }
      i = end - 1
      continue
    } else if (
      open &&
      !INDENTED.test(line) &&
      line.trim().startsWith("|") &&
      (i === lines.length - 1 ||
        (i === lines.length - 2 && /^[\s|:-]*$/.test(lines[i + 1])))
    )
      break
    out.push(line)
  }
  return out.join("\n")
}

/** Splits markdown into fenced code blocks and runs of text lines. */
function blocks(md: string): Block[] {
  const out: Block[] = []
  let cur: Block | undefined
  for (const line of md.replace(/\r\n?/g, "\n").split("\n")) {
    const f = fence.exec(line)
    if (cur?.code) {
      if (f && !f[1]) {
        out.push(cur)
        cur = undefined
      } else cur.lines.push(line)
    } else if (f) {
      if (cur) out.push(cur)
      cur = { code: true, lang: f[1], lines: [] }
    } else {
      if (!cur) cur = { code: false, lang: "", lines: [] }
      cur.lines.push(line)
    }
  }
  // An unclosed fence (a reply still streaming) is shown as code too.
  if (cur) out.push(cur)
  return out.flatMap((b) => (b.code ? [b] : carve(b.lines)))
}

const renderBlock = (b: Block): string => {
  if (b.table) return renderTable(b.lines)
  if (b.code) {
    const body = esc(b.lines.join("\n"))
    return LANG.test(b.lang)
      ? `<pre><code class="language-${b.lang}">${body}</code></pre>`
      : `<pre>${body}</pre>`
  }
  // Blank lines at the ends only add gaps between blocks.
  let from = 0
  let to = b.lines.length
  while (from < to && !b.lines[from].trim()) from++
  while (to > from && !b.lines[to - 1].trim()) to--
  return textBlock(b.lines.slice(from, to))
}

/** The whole markdown as HTML. */
export function markdownToHtml(md: string): string {
  return blocks(md)
    .map(renderBlock)
    .filter((h) => h.trim())
    .join("\n")
    .trim()
}

/** The markdown with any code fence left open closed, for a render of a reply still being written. */
export function closeFences(md: string): string {
  let open = false
  for (const line of md.split("\n")) {
    const f = fence.exec(line)
    if (f && (open ? !f[1] : true)) open = !open
  }
  return open ? `${md}\n\`\`\`` : md
}

/** Pieces of markdown, each of which renders to at most `limit` characters. */
function pieces(md: string, limit: number): string[] {
  const out: string[] = []
  const fits = (s: string) => markdownToHtml(s).length <= limit
  const cut = (s: string, wrap: (t: string) => string) => {
    // Lines first; a line longer than the limit is cut by characters.
    let cur: string[] = []
    const emit = () => {
      if (cur.length) out.push(wrap(cur.join("\n")))
      cur = []
    }
    const add = (line: string) => {
      if (fits(wrap([...cur, line].join("\n")))) return void cur.push(line)
      emit()
      if (fits(wrap(line))) return void cur.push(line)
      let n = line.length
      while (n > 1 && !fits(wrap(line.slice(0, n)))) n = Math.floor(n * 0.8)
      cur.push(line.slice(0, n))
      emit()
      add(line.slice(n))
    }
    for (const line of s.split("\n")) add(line)
    emit()
  }
  for (const b of blocks(md)) {
    const text = b.lines.join("\n")
    const whole = b.code ? `\`\`\`${b.lang}\n${text}\n\`\`\`` : text
    if (!whole.trim()) continue
    if (fits(whole)) out.push(whole)
    else if (b.table) {
      // Between rows, each piece with the header again.
      const [head, sep, ...rows] = b.lines
      let cur: string[] = []
      const emit = () => {
        const t = [head, sep, ...cur].join("\n")
        if (fits(t)) out.push(t)
        else cut(tableText([head, sep, ...cur]) ?? t, (x) => x)
        cur = []
      }
      for (const row of rows) {
        if (cur.length && !fits([head, sep, ...cur, row].join("\n"))) emit()
        cur.push(row)
      }
      emit()
    } else if (b.code) cut(text, (t) => `\`\`\`${b.lang}\n${t}\n\`\`\``)
    else {
      // Paragraphs, then lines.
      for (const para of text.split(/\n{2,}/))
        if (fits(para)) out.push(para)
        else cut(para, (t) => t)
    }
  }
  return out
}

export type Split = { messages: string[]; rest?: string }

/**
 * A reply as at most `max` messages of HTML, split between blocks where it can.
 * What does not fit in them comes back as `rest`, in markdown.
 */
export function splitReply(md: string, max = 3, limit = LIMIT - 96): Split {
  const chunks: string[] = []
  let cur: string[] = []
  const list = pieces(md, limit)
  let i = 0
  for (; i < list.length; i++) {
    const next = [...cur, list[i]].join("\n\n")
    if (cur.length && markdownToHtml(next).length > limit) {
      if (chunks.length === max - 1) break
      chunks.push(cur.join("\n\n"))
      cur = [list[i]]
    } else cur = [...cur, list[i]]
  }
  if (i < list.length) {
    chunks.push(cur.join("\n\n"))
    return {
      messages: chunks.map(markdownToHtml),
      rest: list.slice(i).join("\n\n"),
    }
  }
  if (cur.length) chunks.push(cur.join("\n\n"))
  return { messages: chunks.map(markdownToHtml) }
}
