import assert from "node:assert/strict"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"

import { repoName } from "./bridge.ts"

describe("repoName", () => {
  it("a worktree is named after its main checkout; anything else after its folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "oobb-repo-"))
    const main = join(dir, "shop")
    const wt = join(dir, "shop.feat-x")
    await mkdir(join(main, ".git"), { recursive: true })
    await mkdir(wt)
    await writeFile(
      join(wt, ".git"),
      "gitdir: " + join(main, ".git", "worktrees", "shop.feat-x") + "\n",
    )
    assert.equal(await repoName(wt), "shop")
    assert.equal(await repoName(main), "shop")
    assert.equal(await repoName(join(dir, "missing")), "missing")
  })
})
