import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  closeFences,
  markdownToHtml,
  phoneTables,
  splitReply,
} from "./telegram-markdown.ts"

const wellFormed = (html: string) => {
  const stack: string[] = []
  for (const m of html.matchAll(/<(\/?)([a-z]+)(?:\s[^>]*)?>/g)) {
    if (m[1]) assert.equal(stack.pop(), m[2], `unbalanced </${m[2]}>`)
    else stack.push(m[2])
  }
  assert.deepEqual(stack, [])
  const text = html
    .replace(/<\/?[a-z]+(?:\s[^>]*)?>/g, "")
    .replace(/&(amp|lt|gt|quot);/g, "")
  assert.doesNotMatch(text, /[<>&]/)
}

describe("markdownToHtml", () => {
  it("formats code, bold, italic, links, lists, headings and quotes", () => {
    const html = markdownToHtml(
      "# Title\nSome **bold**, *it*, `a<b>&c`, ~~x~~ and [l](https://x.io/a?b=1&c=2)\n- one\n- **two**\n> quote",
    )
    assert.equal(
      html,
      [
        "<b>Title</b>",
        'Some <b>bold</b>, <i>it</i>, <code>a&lt;b&gt;&amp;c</code>, <s>x</s> and <a href="https://x.io/a?b=1&amp;c=2">l</a>',
        "• one",
        "• <b>two</b>",
        "<blockquote>quote</blockquote>",
      ].join("\n"),
    )
  })

  it("escapes HTML in text and in code, and keeps code blocks verbatim", () => {
    const html = markdownToHtml(
      '<script>alert(1)</script> & **<b>**\n\n```html\n<div class="a">**not bold**</div> &amp;\n```',
    )
    assert.match(
      html,
      /^&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; <b>&lt;b&gt;<\/b>/,
    )
    assert.match(
      html,
      /<pre><code class="language-html">&lt;div class="a"&gt;\*\*not bold\*\*&lt;\/div&gt; &amp;amp;<\/code><\/pre>/,
    )
    wellFormed(html)
  })

  it("refuses unsafe link targets and odd languages", () => {
    assert.equal(
      markdownToHtml("[x](javascript:alert(1))"),
      "[x](javascript:alert(1))",
    )
    assert.match(markdownToHtml('```a"><b>\nx\n```'), /^<pre>x<\/pre>$/)
  })

  it("never produces unbalanced tags, whatever the input", () => {
    for (const md of [
      "**a *b** c*",
      "`open",
      "*a **b* c**",
      "_a_b_",
      "~~",
      "[a](https://x.io",
      "```\nx",
      "> **q\n> r**",
    ])
      wellFormed(markdownToHtml(md))
  })

  it("closes a code fence left open by a reply still being written", () => {
    assert.equal(closeFences("hi\n```js\nlet x"), "hi\n```js\nlet x\n```")
    assert.equal(closeFences("```\nx\n```\nok"), "```\nx\n```\nok")
    wellFormed(markdownToHtml(closeFences("a\n```js\nlet x <")))
  })
})

describe("splitReply", () => {
  const para = (i: number) => `Paragraph ${i} ${"word ".repeat(40)}`

  it("is one message when it fits", () => {
    const r = splitReply("hello\n\nworld")
    assert.deepEqual(r.messages, ["hello\n\nworld"])
    assert.equal(r.rest, undefined)
  })

  it("splits between paragraphs, at most 3 messages of at most 4096 characters", () => {
    const md = Array.from({ length: 50 }, (_, i) => para(i)).join("\n\n")
    const r = splitReply(md)
    assert.ok(r.messages.length >= 2 && r.messages.length <= 3)
    for (const m of r.messages) {
      assert.ok(m.length <= 4096, String(m.length))
      assert.ok(m.startsWith("Paragraph"), "starts on a paragraph boundary")
      assert.ok(m.trimEnd().endsWith("word"), "ends on a paragraph boundary")
    }
  })

  it("returns what does not fit in three messages as rest", () => {
    const md = Array.from({ length: 200 }, (_, i) => para(i)).join("\n\n")
    const r = splitReply(md)
    assert.equal(r.messages.length, 3)
    assert.ok(r.rest && r.rest.startsWith("Paragraph"))
    const shown = r.messages.join("\n\n").match(/Paragraph \d+/g)!.length
    const left = r.rest.match(/Paragraph \d+/g)!.length
    assert.equal(shown + left, 200, "nothing lost")
  })

  it("cuts a code block on line boundaries and keeps every piece a closed block", () => {
    const code = Array.from(
      { length: 400 },
      (_, i) => `line ${i} <x> & ${"y".repeat(20)}`,
    ).join("\n")
    const r = splitReply(`intro\n\n\`\`\`go\n${code}\n\`\`\`\n\noutro`)
    assert.ok(r.messages.length >= 2)
    for (const m of r.messages) {
      assert.ok(m.length <= 4096)
      wellFormed(m)
    }
    assert.ok(r.messages.slice(1, -1).every((m) => m.startsWith("<pre>")))
  })

  it("cuts a single enormous line by characters", () => {
    const r = splitReply("x".repeat(9000))
    assert.equal(r.rest, undefined)
    assert.equal(r.messages.join("").length, 9000)
    for (const m of r.messages) assert.ok(m.length <= 4096)
  })
})

describe("tables", () => {
  const narrow = "| Name | Qty |\n| --- | ---: |\n| apples | 3 |\n| figs | 12 |"

  it("renders a narrow table as an aligned grid", () => {
    const html = markdownToHtml(narrow)
    assert.equal(
      html,
      "<pre>Name    Qty\n──────  ───\napples    3\nfigs     12</pre>",
    )
    wellFormed(html)
  })

  it("renders a wide table as one block per row, first column bold, inline markdown kept", () => {
    const md = [
      "| Service | Status | Notes |",
      "| --- | --- | --- |",
      "| `api` | **up** | answers on the public edge and the private one |",
      "| worker | down | restarting after the last deploy, see the log |",
    ].join("\n")
    const html = markdownToHtml(md)
    assert.equal(
      html,
      [
        "Service:",
        "",
        "<b><code>api</code></b>",
        "Status: <b>up</b>",
        "Notes: answers on the public edge and the private one",
        "",
        "<b>worker</b>",
        "Status: down",
        "Notes: restarting after the last deploy, see the log",
      ].join("\n"),
    )
    wellFormed(html)
  })

  it("keeps a pipe inside a code span or after a backslash in its cell", () => {
    const md =
      "| cmd | meaning |\n|---|---|\n| `a | b` | pipe |\n| x \\| y | escaped |"
    const html = markdownToHtml(md)
    assert.match(html, /a \| b {2}pipe/)
    assert.match(html, /x \| y {2}escaped/)
    wellFormed(html)
  })

  it("escapes HTML in cells", () => {
    const html = markdownToHtml("| a | b |\n|---|---|\n| <i>x</i> | & |")
    assert.match(html, /&lt;i&gt;x&lt;\/i&gt;/)
    wellFormed(html)
  })

  it("leaves text around a table, and a lone pipe line, alone", () => {
    const html = markdownToHtml(`before\n\n${narrow}\n\nafter | not a table`)
    assert.match(html, /^before\n<pre>/)
    assert.match(html, /<\/pre>\nafter \| not a table$/)
  })

  it("is well formed at every point of a streamed reply, and settles on the table", () => {
    const md = `Here:\n\n${narrow}\n\nDone.`
    for (let i = 1; i <= md.length; i++)
      wellFormed(markdownToHtml(md.slice(0, i)))
    const mid = markdownToHtml(md.slice(0, md.indexOf("figs") + 3))
    assert.match(mid, /<pre>/)
    assert.equal(markdownToHtml(md), `Here:\n${markdownToHtml(narrow)}\nDone.`)
  })

  it("splits a long table between rows, each message with its header, within the limit", () => {
    const rows = Array.from(
      { length: 400 },
      (_, i) =>
        `| row-${i} | value number ${i} that is long enough to push the width past the grid | ok |`,
    )
    const md = ["| Key | Detail | State |", "|---|---|---|", ...rows].join("\n")
    const out = splitReply(md, 20)
    assert.equal(out.rest, undefined)
    assert.ok(out.messages.length > 1, "more than one message")
    const seen: string[] = []
    for (const m of out.messages) {
      assert.ok(m.length <= 4096, "within the limit")
      wellFormed(m)
      for (const mm of m.matchAll(/<b>(row-\d+)<\/b>/g)) seen.push(mm[1])
    }
    assert.deepEqual(
      seen,
      rows.map((_, i) => `row-${i}`),
      "every row once, in order",
    )
  })

  it("splits a long narrow table too, repeating the header", () => {
    const rows = Array.from({ length: 1200 }, (_, i) => `| ${i} | x |`)
    const out = splitReply(["| n | v |", "|---|---|", ...rows].join("\n"), 20)
    assert.ok(out.messages.length > 1)
    for (const m of out.messages) {
      assert.ok(m.length <= 4096)
      assert.match(m, /^<pre>n +v\n/)
    }
  })
})

/** The same numbers each run, so a failure can be repeated. */
const seeded = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 2 ** 32
}

describe("phoneTables", () => {
  const sizes = [
    "| Lines changed | Week of 14 Dec | Week of 21 Dec | Week of 28 Dec | |",
    "|---|---|---|---|---|",
    "| up to 30 | 8 min | 15 min | 26 min | 🔺 |",
    "| 31 to 300 | 9 min | 22 min | 51 min | 🔺 |",
  ].join("\n")

  it("makes a wide table one block per row, with no pipe and no cell lost", () => {
    assert.equal(
      phoneTables(`Times:\n${sizes}\nDone.`),
      [
        "Times:",
        "",
        "Lines changed:",
        "",
        "**up to 30**",
        "Week of 14 Dec: 8 min",
        "Week of 21 Dec: 15 min",
        "Week of 28 Dec: 26 min",
        "🔺",
        "",
        "**31 to 300**",
        "Week of 14 Dec: 9 min",
        "Week of 21 Dec: 22 min",
        "Week of 28 Dec: 51 min",
        "🔺",
        "",
        "Done.",
      ].join("\n"),
    )
  })

  it("keeps a table of at most 26 columns aligned, in a code block", () => {
    assert.equal(
      phoneTables("| Job | Time |\n|---|---:|\n| build | 8 s |\n| 🔺 | 12 s |"),
      "```\nJob    Time\n─────  ────\nbuild   8 s\n🔺     12 s\n```",
    )
    const at = (n: number) =>
      phoneTables(`| a | b |\n|---|---|\n| ${"x".repeat(n)} | yy |`)
    assert.match(at(22), /^```\n/)
    assert.match(at(23), /^a:\n\n\*\*x{23}\*\*\nb: yy$/)
  })

  it("keeps links, bold, code and escaped pipes of a cell", () => {
    const out = phoneTables(
      [
        "| PR | State |",
        "|---|---|",
        "| [one](https://example.com/1) | **ok** |",
        "| `a | b` | x \\| y |",
        "| `c \\| d` | it` |",
        "| ``e ` f`` | g |",
      ].join("\n"),
    )
    assert.equal(
      out,
      "PR:\n\n[one](https://example.com/1)\nState: **ok**\n\n`a | b`\nState: x | y\n\n`c | d`\nState: it`\n\n``e ` f``\nState: g",
    )
  })

  it("shows cells past the header, and an empty cell as a dash", () => {
    const wide = "a value that is too wide for a grid"
    assert.equal(
      phoneTables(`| a | b |\n|---|---|\n| 1 | | ${wide} |\n| | 2 |`),
      `a:\n\n**1**\nb: –\n${wide}\n\nb: 2`,
    )
  })

  it("leaves code fences, broken tables and plain text as they are", () => {
    for (const s of [
      "```\n" + sizes + "\n```",
      "  ```text title=x\n" + sizes + "\n  ```",
      "~~~\n" + sizes + "\n~~~",
      "````\n```\n" + sizes + "\n````",
      "```\n" + sizes,
      "| a | b |\n| 1 | 2 |",
      "| a | b |\n|---|\n| 1 | 2 |",
      "a | b",
      "one\r\ntwo  \n\n\n- three\n",
      // its first cell would open a fence, or be read as a table line again
      "| a | b |\n|---|---|\n| ```x | " + "y".repeat(30) + " |",
      "| a | b |\n|---|---|\n| \\| `x` | " + "y".repeat(30) + " |",
    ])
      assert.equal(phoneTables(s), s)
  })

  it("holds back a table that is still being written", () => {
    const md = `Times:\n\n${sizes}\n\nDone.`
    const from = md.indexOf("|")
    const end = from + sizes.length
    for (let i = from + 1; i <= end; i++)
      assert.equal(phoneTables(md.slice(0, i).trim(), true), "Times:\n")
    assert.equal(phoneTables(md, true), phoneTables(md))
    assert.equal(phoneTables("a | b", true), "a | b")
  })

  it("leaves a table alone that would grow without bound", () => {
    for (const s of [
      `| ${"h".repeat(30_000)} | b |\n|---|---|\n${"| 1 | 2 |\n".repeat(6000)}`,
      `| a |\n|---|\n|${" 1 |".repeat(8_000)}\n${"| 1 |\n".repeat(6000)}`,
    ])
      assert.ok(phoneTables(s) === s)
  })

  it("leaves a table indented by four spaces as the code it is", () => {
    for (const pad of ["    ", "\t"]) {
      const s = sizes.replace(/^/gm, pad)
      assert.equal(
        phoneTables(`Run:\n\n${s}\n\nDone.`),
        `Run:\n\n${s}\n\nDone.`,
      )
      assert.equal(phoneTables(`Run:\n\n${s}`, true), `Run:\n\n${s}`)
    }
  })

  it("keeps a cell that ends in a backslash apart from the next, and out of bold", () => {
    const wide = "a value that is too wide for a grid"
    assert.equal(
      phoneTables(
        `| dir | use |\n|---|---|\n| C:\\ | ${wide} |\n|D:\\\\|${wide}|`,
      ),
      `dir:\n\nC:\\\nuse: ${wide}\n\nD:\\\\\nuse: ${wide}`,
    )
  })

  it("takes any number of rows without a stack overflow", () => {
    const rows = (n: number) => `|a|\n|-|\n|\`\`\`|\n${"|1|\n".repeat(n)}`
    for (const n of [24_000, 130_000])
      assert.ok(phoneTables(rows(n)) === rows(n), `${n} rows`)
    assert.ok(markdownToHtml(rows(130_000)).includes("\n1\n"))
  })

  it("is fast on input made to be slow", () => {
    const took = (name: string, f: () => unknown) => {
      const from = performance.now()
      f()
      const ms = performance.now() - from
      assert.ok(ms < 1000, `${name}: ${Math.round(ms)} ms`)
    }
    const starts = (rows: number, long: number) =>
      `${"|-|\n".repeat(rows)}|${"x".repeat(long)}|`
    took("separators, 161 KB", () => phoneTables(starts(15_000, 100_000)))
    took("separators, 99 KB", () => phoneTables(starts(20_000, 19_000)))
    took("separators, as HTML", () => markdownToHtml(starts(15_000, 100_000)))
    for (const bit of ["[", "[a](", "**a ", "`` ` ", "__a ", "_a ", "~~a "])
      for (const size of [99_000, 101_000])
        took(`a cell of ${bit} ${size}`, () =>
          phoneTables(`|a|\n|-|\n|${bit.repeat(size / bit.length)}|`),
        )
    took("many cells", () =>
      phoneTables(
        `${"|a".repeat(300)}|\n${"|-".repeat(300)}|\n${"|1|\n".repeat(1400)}`.repeat(
          14,
        ),
      ),
    )
  })

  it("loses no cell and keeps every limit, for any table", () => {
    const rnd = seeded(7)
    const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)]
    const bits = [
      "x", "min", "🔺", "<b>", "&", "\\|", "`c|d`", "**b**", "_i_", "`", "*",
      "[l](https://e.io/a_b)", "#", "-", ">", "1.", "a_b", "é", "漢字", ":", "~~s~~",
      "w".repeat(40), "```",
    ] // prettier-ignore
    let n = 0
    const cell = () => {
      if (rnd() < 0.15) return ""
      const more = Array.from({ length: Math.floor(rnd() * 3) }, () =>
        pick(bits),
      )
      return [`k${n++}k`, ...more].sort(() => rnd() - 0.5).join(" ")
    }
    let changed = 0
    for (let round = 0; round < 3000; round++) {
      const cols = 1 + Math.floor(rnd() * 5)
      const row = (k = cols) =>
        `| ${Array.from({ length: k }, cell).join(" | ")} |`
      const table = [
        row(),
        `|${Array.from({ length: cols }, () => pick(["---", ":-:", "--:"])).join("|")}|`,
        ...Array.from({ length: Math.floor(rnd() * 5) }, () =>
          row(Math.max(1, cols + Math.floor(rnd() * 3) - 1)),
        ),
      ].join("\n")
      const md = `before\n\n${table}\n\nafter`
      const ids = (s: string) => s.match(/k\d+k/g) ?? []
      const out = phoneTables(md)
      for (const id of ids(table))
        assert.ok(ids(out).includes(id), `${id} lost\n${md}\n=>\n${out}`)
      for (const url of table.match(/https:\S+?\)/g) ?? [])
        assert.ok(out.includes(url), md)
      assert.ok(out.startsWith("before\n\n") && out.endsWith("\n\nafter"), md)
      if (out !== md) {
        changed++
        const at = 9 + Math.floor(rnd() * table.length)
        assert.equal(phoneTables(md.slice(0, at).trim(), true).trim(), "before")
        assert.doesNotMatch(out.replace(/```[^]*```/, ""), /^\s*\|/m)
        assert.equal(phoneTables(out), out, "a second pass changes nothing")
        const fences = out.match(/^\s*```/gm)?.length ?? 0
        assert.ok(fences === 0 || fences === 2, out)
        if (fences)
          for (const l of out.split("```")[1].split("\n"))
            assert.ok([...l].length <= 26, l)
      }
      const sent = splitReply(md, 50, 300)
      assert.equal(sent.rest, undefined)
      for (const id of ids(table))
        assert.ok(sent.messages.join("").includes(id), `${id} not sent\n${md}`)
      for (const m of sent.messages) {
        assert.ok(m.length <= 300, `${m.length}\n${m}`)
        wellFormed(m)
      }
    }
    assert.ok(changed > 1500, `${changed} tables were changed`)
  })
})
