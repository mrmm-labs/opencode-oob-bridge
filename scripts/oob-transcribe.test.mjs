import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"

const run = promisify(execFile)

// The script as it is, with the two programs it calls replaced by stand-ins.
async function setup(
  t,
  whisper,
  ffmpeg = 'for out; do :; done; echo wav >"$out"',
) {
  const dir = await mkdtemp(join(tmpdir(), "oob-transcribe-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, "tmp"))
  const program = (name, body) =>
    writeFile(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 })
  await program("ffmpeg", ffmpeg)
  await program("whisper-cli", whisper)
  const source = await readFile(
    new URL("oob-transcribe", import.meta.url),
    "utf8",
  )
  const script = join(dir, "oob-transcribe")
  await writeFile(script, source.replaceAll("/opt/homebrew/bin", dir), {
    mode: 0o700,
  })
  const env = { ...process.env, TMPDIR: join(dir, "tmp"), HOME: dir, DIR: dir }
  return { dir, script, env, left: () => readdir(join(dir, "tmp")) }
}

test("prints what was said and leaves no file", async (t) => {
  const s = await setup(t, "echo ' restart the pod'")
  const { stdout } = await run(s.script, ["note.ogg"], { env: s.env })
  assert.equal(stdout.trim(), "restart the pod")
  assert.deepEqual(await s.left(), [])
})

test("no speech prints nothing and is no failure", async (t) => {
  const s = await setup(t, "echo ' ... '")
  const { stdout } = await run(s.script, ["note.ogg"], { env: s.env })
  assert.equal(stdout, "")
  assert.deepEqual(await s.left(), [])
})

for (const [name, whisper, ffmpeg] of [
  ["ffmpeg", "echo never", "exit 3"],
  ["whisper-cli", "exit 3"],
])
  test(`a failure of ${name} is a failure and prints no text`, async (t) => {
    const s = await setup(t, whisper, ffmpeg)
    await assert.rejects(run(s.script, ["note.ogg"], { env: s.env }), {
      code: 3,
      stdout: "",
    })
    assert.deepEqual(await s.left(), [])
  })

test("TERM ends the running program and removes the temp folder", async (t) => {
  const s = await setup(
    t,
    'echo $$ >"$DIR/pid.new"; mv "$DIR/pid.new" "$DIR/pid"; exec sleep 60',
  )
  const child = spawn(s.script, ["note.ogg"], { env: s.env, stdio: "ignore" })
  t.after(() => child.kill("SIGKILL"))
  const exited = once(child, "exit")
  const until = async (what, check) => {
    for (let i = 0; i < 500; i++) {
      if (await check()) return
      await sleep(20)
    }
    assert.fail(`not in 10 s: ${what}`)
  }
  await until("whisper-cli runs", () =>
    access(join(s.dir, "pid")).then(
      () => true,
      () => false,
    ),
  )
  const pid = Number(await readFile(join(s.dir, "pid"), "utf8"))
  assert.equal((await s.left()).length, 1)
  child.kill("SIGTERM")
  assert.deepEqual(await exited, [143, null])
  await until("whisper-cli is gone", () => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  })
  assert.deepEqual(await s.left(), [])
})
