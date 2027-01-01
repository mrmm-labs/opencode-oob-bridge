import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { describe, it } from "node:test"

import { parseButtons } from "./buttons.ts"
import { buildCommands } from "./menu.ts"
import { helpMarkdown } from "./subcommands.ts"

describe("README", () => {
  it("lists the /oob sub-commands exactly as the registry does", async () => {
    const readme = await readFile(
      new URL("../README.md", import.meta.url),
      "utf8",
    )
    // Only names, usage and descriptions are read: no host is needed to build the list.
    const table = helpMarkdown(buildCommands({} as never, {} as never))
    // The formatter pads the cells: compare the rows without the padding.
    const flat = (t: string) => t.replace(/ +/g, " ").replace(/-+/g, "-")
    for (const row of table.split("\n"))
      assert.ok(flat(readme).includes(flat(row)), `README lacks: ${row}`)
  })

  it("shows a button settings file that is accepted as it is", async () => {
    const readme = await readFile(
      new URL("../README.md", import.meta.url),
      "utf8",
    )
    const section = readme.split("### Buttons on the cards\n")[1]
    const example = /```jsonc\n([\s\S]*?)```/.exec(section ?? "")?.[1]
    assert.ok(example, "README has no button example")
    const r = parseButtons(example)
    assert.ok("buttons" in r, JSON.stringify(r))
    assert.deepEqual(r.warnings, [])
  })
})
