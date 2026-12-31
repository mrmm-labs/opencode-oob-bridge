import assert from "node:assert/strict"
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { takeFiles } from "./sbinbound.ts"

const voice = async (program: string) => {
  const dir = await mkdtemp(join(tmpdir(), "voice-"))
  await mkdir(join(dir, "in", "s1"), { recursive: true })
  await writeFile(join(dir, "in", "s1", "1-voice-1.ogg"), "OggS")
  const transcribe = join(dir, "transcribe.sh")
  await writeFile(transcribe, `#!/bin/sh\n${program}\n`)
  await chmod(transcribe, 0o700)
  const told: string[] = []
  const got = await takeFiles(
    { dir, transcribe, tell: async (_s, text) => void told.push(text) },
    "s1",
    [
      {
        ref: "file/in/s1/1-voice-1.ogg",
        name: "voice-1.ogg",
        mime: "application/ogg",
      },
    ],
  )
  return { got, told }
}

test("a voice note reaches the session as its transcript, and the operator sees what was heard", async () => {
  const { got, told } = await voice('test -f "$1" && echo " restart the pod "')
  assert.deepEqual(got.notes, ["Voice note, transcribed: restart the pod"])
  assert.deepEqual(told, ["Heard: restart the pod"])
  assert.equal(got.files.length, 0)
})

for (const [name, program] of [
  ["fails", "exit 1"],
  ["hears nothing", "true"],
])
  test(`a voice note whose transcription ${name} is said, never dropped`, async () => {
    const { got, told } = await voice(program)
    assert.match(got.notes[0], /^File not received: voice-1\.ogg/)
    assert.equal(told.length, 1)
  })
