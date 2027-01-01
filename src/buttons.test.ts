import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { describe, it } from "node:test"

import {
  asks,
  COMMANDS,
  CONTROLS,
  DEFAULTS,
  FIELDS,
  lookup,
  parseButtons,
  rowsOf,
  WHEN,
  type Buttons,
} from "./buttons.ts"

const ok = (v: unknown): Buttons => {
  const r = parseButtons(JSON.stringify(v))
  assert.ok("buttons" in r, "error" in r ? r.error : "")
  return r.buttons
}
const why = (v: unknown): string => {
  const r = parseButtons(JSON.stringify(v))
  assert.ok("error" in r, "was accepted")
  return r.error
}
const act = (a: unknown) => ({ version: 1, actions: { x: a } })
const prompt = (text: string, more = {}) => ({
  type: "prompt",
  label: "Tests",
  text,
  ...more,
})
const OFF = { chat: false, busy: false, stuck: false }
const ON = { ...OFF, chat: true }
const labels = (
  b: Buttons,
  s: "status_card" | "turn_card",
  f = ON,
): string[][] => rowsOf(b, s, f).map((r) => r.map((x) => x.label))

const many = (n: number) =>
  Object.fromEntries(
    Array.from({ length: n }, (_, i) => ["a" + i, prompt("x")]),
  )

describe("button settings: defaults", () => {
  it("gives both cards the buttons they had", () => {
    for (const b of [DEFAULTS, ok({ version: 1 })]) {
      assert.deepEqual(labels(b, "status_card"), [
        ["QA", "Update"],
        ["🛑 Stop chat"],
        ["📱 Open"],
      ])
      assert.deepEqual(labels(b, "status_card", { ...ON, busy: true })[0], [
        "⏹ Interrupt",
      ])
      assert.deepEqual(labels(b, "status_card", OFF), [["📱 Open"]])
      assert.deepEqual(labels(b, "turn_card"), [
        ["Diff", "Continue", "QA", "Update", "Stop"],
      ])
      assert.deepEqual(labels(b, "turn_card", OFF), [["Diff", "Stop"]])
      assert.deepEqual(b.fields, [...FIELDS])
    }
  })

  it("keeps the surface the file does not name", () => {
    const b = ok({ version: 1, surfaces: { turn_card: { rows: [["diff"]] } } })
    assert.deepEqual(labels(b, "turn_card"), [["Diff"]])
    assert.deepEqual(labels(b, "status_card"), labels(DEFAULTS, "status_card"))
  })

  it("replaces a default action by its id", () => {
    const b = ok({ version: 1, actions: { continue: prompt("Go on") } })
    assert.ok(labels(b, "turn_card")[0].includes("Tests"))
    assert.ok(!labels(b, "turn_card")[0].includes("Continue"))
  })
})

describe("button settings: what is refused", () => {
  const rows = (r: unknown, s = "turn_card") => ({
    version: 1,
    surfaces: { [s]: { rows: r } },
  })
  for (const [name, file, re] of [
    ["no version", {}, /^version: .*1/],
    ["a newer version", { version: 2 }, /^version: .*reads version 1/],
    ["an unknown key", { version: 1, acts: {} }, /^acts: unknown key/],
    [
      "an unknown key of an action",
      act({ type: "prompt", lable: "x", text: "y" }),
      /^actions\.x\.lable: unknown key/,
    ],
    [
      "a shell action",
      act({ type: "shell", label: "x" }),
      /^actions\.x\.type: .*prompt, command, open, control/,
    ],
    ["a bad id", { version: 1, actions: { "A-b": prompt("x") } }, /^actions/],
    ["no label", act({ type: "prompt", text: "y" }), /x\.label/],
    ["a long label", act(prompt("y", { label: "l".repeat(25) })), /x\.label/],
    ["a label of two lines", act(prompt("y", { label: "a\nb" })), /x\.label/],
    ["a word as icon", act(prompt("y", { icon: "ab" })), /x\.icon/],
    ["two emoji", act(prompt("y", { icon: "🧪🧪" })), /x\.icon/],
    ["no text", act({ type: "prompt", label: "x" }), /x\.text/],
    ["a long text", act(prompt("t".repeat(2001))), /x\.text/],
    ["a delivery", act(prompt("t", { delivery: "now" })), /x\.delivery/],
    ["a condition", act(prompt("t", { when: ["night"] })), /x\.when/],
    ["busy with idle", act(prompt("t", { when: ["busy", "idle"] })), /x\.when/],
    ...["chat", "pick", "reply", "steer", "new", "rename"].map(
      (command) =>
        [
          `the command ${command}`,
          act({ type: "command", label: "x", command }),
          /x\.command/,
        ] as const,
    ),
    [
      "arguments of two lines",
      act({ type: "command", label: "x", command: "afk", args: "2h\n/x" }),
      /x\.args/,
    ],
    [
      "an argument for agent",
      act({ type: "command", label: "x", command: "agent", args: "build" }),
      /x\.args/,
    ],
    ["http", act({ type: "open", label: "x", url: "http://e.com" }), /x\.url/],
    [
      "credentials in a link",
      act({ type: "open", label: "x", url: "https://a:b@e.com" }),
      /x\.url/,
    ],
    [
      "a link and the app",
      act({ type: "open", label: "x", url: "https://e.com", to: "app" }),
      /^actions\.x/,
    ],
    [
      "a control",
      act({ type: "control", label: "x", control: "on" }),
      /control/,
    ],
    [
      "stop_chat as a prompt",
      { version: 1, actions: { stop_chat: prompt("x") } },
      /^actions\.stop_chat/,
    ],
    [
      "stop_chat with a condition",
      {
        version: 1,
        actions: {
          stop_chat: {
            type: "control",
            control: "stop_chat",
            label: "x",
            when: ["busy"],
          },
        },
      },
      /^actions\.stop_chat\.when/,
    ],
    [
      "stop_chat under another id",
      act({ type: "control", label: "x", control: "stop_chat" }),
      /^actions\.x\.control/,
    ],
    ["an id nobody declared", rows([["diff"], ["test"]]), /rows\[1\]\[0\]/],
    ["an id twice", rows([["diff", "diff"]]), /rows\[0\]\[1\]/],
    ["an empty row", rows([[]]), /rows\[0\]/],
    ["six in a row", rows([Array(6).fill("diff")]), /rows\[0\]/],
    ["stop_chat on the turn card", rows([["stop_chat"]]), /rows\[0\]\[0\]/],
    [
      "six rows with no room for stop_chat",
      rows(
        ["qa", "update", "diff", "stop", "continue", "open_app"].map((x) => [
          x,
        ]),
        "status_card",
      ),
      /rows: .*stop_chat/,
    ],
    [
      "an unknown line",
      { version: 1, surfaces: { status_card: { fields: ["cost"] } } },
      /fields\[0\].*title, agent, project, session, stuck, watch, time/,
    ],
    [
      "a surface that is not there",
      { version: 1, surfaces: { menu: {} } },
      /^surfaces\.menu/,
    ],
    [
      "lines on the turn card",
      { version: 1, surfaces: { turn_card: { fields: [] } } },
      /turn_card\.fields/,
    ],
    [
      "tap for an id nobody declared",
      { version: 1, tap: { actions: { nope: "group" } } },
      /^tap\.actions\.nope/,
    ],
    ["41 actions", { version: 1, actions: many(41) }, /^actions: .*40/],
    [
      "the app",
      { version: 1, surfaces: { app_session: {} } },
      /app_session: not available yet/,
    ],
    ["a list", [], /object/],
    ["null for a part", { version: 1, surfaces: null }, /^surfaces/],
    ["null for rows", rows(null), /rows/],
  ] as Array<[string, unknown, RegExp]>)
    it(name, () => assert.match(why(file), re))

  it("says nothing of what the file holds", () => {
    const secret = "hunter2"
    for (const text of [
      JSON.stringify(act(prompt(secret + "x".repeat(2000)))),
      JSON.stringify(
        act({ type: "open", label: "x", url: `http://e.com/${secret}` }),
      ),
      JSON.stringify(
        act({
          type: "command",
          label: "x",
          command: "afk",
          args: secret + "\n",
        }),
      ),
      JSON.stringify({ version: 1, [`k ${secret}`]: 1 }),
      `{"version": 1, "actions": ${secret}}`,
    ]) {
      const r = parseButtons(text)
      assert.ok("error" in r)
      assert.ok(!r.error.includes(secret), r.error)
    }
  })

  it("never throws and never makes another type of action", () => {
    // a fixed seed, so a failure can be run again
    let seed = 7
    const rnd = (n: number) =>
      (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
    const words = [
      "version",
      "actions",
      "tap",
      "surfaces",
      "type",
      "label",
      "text",
      "when",
      "prompt",
      "command",
      "open",
      "control",
      "shell",
      "interrupt",
      "stop_chat",
      "status_card",
      "rows",
      "qa",
      "default",
      "group",
      "constructor",
      "__proto__",
      "toString",
      1,
      null,
      true,
      "https://e.com",
      "url",
      "chat",
    ] as const
    const word = () => words[rnd(words.length)]
    const any = (d: number): unknown =>
      d === 0 || rnd(3) === 0
        ? word()
        : rnd(2)
          ? Array.from({ length: rnd(4) }, () => any(d - 1))
          : Object.fromEntries(
              Array.from({ length: rnd(5) }, () => [
                String(word()),
                any(d - 1),
              ]),
            )
    for (let i = 0; i < 5000; i++) {
      const r = parseButtons(
        JSON.stringify({
          version: 1,
          actions: {
            a: {
              type: word(),
              label: "x",
              text: any(1),
              command: word(),
              control: word(),
              ...(any(2) as object),
            },
            b: any(3),
          },
          ...(rnd(2) ? { surfaces: any(4) } : {}),
          ...(rnd(2) ? { tap: any(3) } : {}),
        }),
      )
      if ("error" in r) continue
      for (const { action } of r.buttons.actions.values())
        assert.match(action.type, /^(prompt|command|open|control)$/)
      assert.equal(r.buttons.actions.get("interrupt")!.tap, "owner")
    }
    for (const text of ["", "{", "//", "[[", "\u0000", '{"version":1,}'])
      parseButtons(text)
  })
})

describe("button settings: stop chat", () => {
  it("is added as the last row when left out", () => {
    const b = ok({
      version: 1,
      surfaces: { status_card: { rows: [["qa"], ["open_app"]] } },
    })
    assert.deepEqual(labels(b, "status_card"), [
      ["QA"],
      ["📱 Open"],
      ["🛑 Stop chat"],
    ])
    assert.deepEqual(labels(b, "status_card", OFF), [["📱 Open"]])
  })

  it("takes another label and place", () => {
    const b = ok({
      version: 1,
      actions: {
        stop_chat: { type: "control", control: "stop_chat", label: "Leave" },
      },
      surfaces: { status_card: { rows: [["stop_chat", "qa"]] } },
    })
    assert.deepEqual(labels(b, "status_card"), [["Leave", "QA"]])
  })
})

describe("button settings: who can tap", () => {
  const tap = (t: unknown) => {
    const r = parseButtons(
      JSON.stringify({
        version: 1,
        actions: { who: { type: "command", label: "Agent", command: "agent" } },
        tap: t,
      }),
    )
    assert.ok("buttons" in r)
    return {
      warnings: r.warnings,
      of: (id: string) => r.buttons.actions.get(id)!.tap,
    }
  }

  it("is the owner without a setting", () => {
    for (const { tap } of DEFAULTS.actions.values()) assert.equal(tap, "owner")
  })

  it("follows the default and the override of one action", () => {
    const t = tap({ default: "group", actions: { qa: "owner" } })
    assert.deepEqual(["qa", "update", "stop", "interrupt", "who"].map(t.of), [
      "owner",
      "group",
      "group",
      "owner",
      "owner",
    ])
    assert.deepEqual(t.warnings, [])
  })

  it("counts an unknown value as owner and says so", () => {
    for (const t of ["group", 1, null, [], { default: "everyone" }]) {
      const r = tap(t)
      assert.equal(r.of("qa"), "owner")
      assert.match(r.warnings[0], /^tap/)
    }
    const r = tap({ default: "group", actions: { qa: "Group" } })
    assert.deepEqual([r.of("qa"), r.of("update")], ["owner", "group"])
    assert.match(r.warnings[0], /^tap\.actions\.qa/)
    for (const actions of ["all", null])
      assert.equal(tap({ default: "group", actions }).of("qa"), "owner")
  })

  it("keeps Interrupt and the agent menu with the owner", () => {
    const r = tap({ actions: { interrupt: "group", who: "group" } })
    assert.deepEqual([r.of("interrupt"), r.of("who")], ["owner", "owner"])
    assert.equal(r.warnings.length, 2)
  })
})

describe("button settings: the reference on a card", () => {
  const ref = (b: Buttons, id: string) => `${id}:${b.actions.get(id)!.print}`
  const x = (a: unknown, more = {}) => ok({ ...act(a), ...more })

  it("holds for a change of label, icon or condition only", () => {
    const old = ref(x(prompt("one")), "x")
    assert.ok(
      lookup(
        x(prompt("one", { label: "Other", icon: "🧪", when: ["idle"] })),
        old,
      ),
    )
    for (const b of [
      x(prompt("two")),
      x(prompt("one", { delivery: "steer" })),
      x(prompt("one"), { tap: { default: "group" } }),
      x({ type: "command", label: "Tests", command: "status" }),
      DEFAULTS,
    ])
      assert.equal(lookup(b, old), undefined)
  })

  it("tells a command's argument from none", () => {
    const c = (args?: string) =>
      x({ type: "command", label: "a", command: "afk", args })
    assert.equal(lookup(c("3h"), ref(c("2h"), "x")), undefined)
    assert.equal(lookup(c(), ref(c("2h"), "x")), undefined)
  })

  it("fits the button of a channel with the longest id", () => {
    const id = "a".repeat(24)
    const b = ok({ version: 1, actions: { [id]: prompt("x") } })
    assert.ok(Buffer.byteLength("b:" + ref(b, id)) <= 64)
  })

  it("finds nothing for what is not a reference", () => {
    for (const r of ["", "qa", "qa:", "constructor:0", "qa:000000000000"])
      assert.equal(lookup(DEFAULTS, r), undefined)
  })
})

describe("button settings: asking first", () => {
  const ask = {
    question: "Review what?",
    choices: [
      { label: "Last", value: "Review your last change." },
      { label: "All", value: "Review the whole branch." },
    ],
  }
  const review = (more: object = {}) =>
    act({ type: "prompt", label: "Review", ask, ...more })
  const entry = (v: unknown) => ok(v).actions.get("x")!

  it("takes ask in place of the text or the argument", () => {
    assert.deepEqual(entry(review()).action, { type: "prompt", ask })
    assert.deepEqual(
      entry(act({ type: "command", command: "qa", label: "QA", ask })).action,
      { type: "command", command: "qa", ask },
    )
  })

  it("changes the fingerprint with the choices and with confirm", () => {
    const other = { ...ask, choices: [ask.choices[1], ask.choices[0]] }
    const prints = [
      review(),
      review({ ask: other }),
      act(prompt("x")),
      act(prompt("x", { confirm: true })),
    ].map((v) => entry(v).print)
    assert.equal(new Set(prints).size, 4)
    // a button that does not ask keeps its fingerprint
    assert.equal(
      entry(act(prompt("x", { confirm: false }))).print,
      entry(act(prompt("x"))).print,
    )
  })

  it("leaves interrupt and undo their own question", () => {
    for (const a of [
      { type: "control", control: "interrupt", label: "x" },
      { type: "command", command: "undo", label: "x" },
    ])
      for (const confirm of [true, false])
        assert.equal(asks(entry(act({ ...a, confirm })).action), false)
    assert.equal(asks(entry(review()).action), true)
  })

  const choices = (c: unknown) => review({ ask: { question: "q", choices: c } })
  for (const [name, file, re] of [
    ["ask with text", review({ text: "x" }), /^actions\.x\.ask: .*text/],
    [
      "ask with args",
      act({ type: "command", command: "qa", label: "x", args: "a", ask }),
      /^actions\.x\.ask: .*args/,
    ],
    ["ask with confirm", review({ confirm: true }), /^actions\.x\.confirm/],
    [
      "ask for an agent",
      act({ type: "command", command: "agent", label: "x", ask }),
      /^actions\.x\.ask/,
    ],
    [
      "confirm on a link",
      act({ type: "open", to: "app", label: "x", confirm: true }),
      /^actions\.x\.confirm/,
    ],
    [
      "confirm on stop_chat",
      {
        version: 1,
        actions: {
          stop_chat: {
            type: "control",
            control: "stop_chat",
            label: "x",
            confirm: true,
          },
        },
      },
      /^actions\.stop_chat\.confirm/,
    ],
    ["confirm as text", act(prompt("x", { confirm: "no" })), /x\.confirm/],
    ["one choice", choices([ask.choices[0]]), /ask\.choices: .*2 to 8/],
    ["nine", choices(Array(9).fill(ask.choices[0])), /ask\.choices: /],
    [
      "a choice without a value",
      choices([ask.choices[0], { label: "b" }]),
      /ask\.choices\[1\]\.value/,
    ],
    [
      "an unknown key in a choice",
      choices([{ ...ask.choices[0], run: "x" }, ask.choices[1]]),
      /ask\.choices\[0\]\.run: unknown key/,
    ],
    [
      "an argument over two lines",
      act({
        type: "command",
        command: "qa",
        label: "x",
        ask: {
          question: "q",
          choices: [ask.choices[0], { label: "b", value: "a\nb" }],
        },
      }),
      /choices\[1\]\.value/,
    ],
  ] as Array<[string, unknown, RegExp]>)
    it("refuses " + name, () => assert.match(why(file), re))
})

describe("button settings: the command list", () => {
  const list = (items: unknown, actions: object = {}) => ({
    version: 1,
    actions,
    surfaces: { command_list: { items } },
  })
  const tests = { tests: { type: "prompt", label: "Run tests", text: "x" } }
  const link = { board: { type: "open", label: "x", url: "https://e.com" } }

  it("keeps the order, and is not set without the key", () => {
    assert.deepEqual(ok(list(["status", "tests", "stop"], tests)).commands, [
      "status",
      "tests",
      "stop",
    ])
    assert.equal(DEFAULTS.commands, undefined)
  })

  it("lets an action have the name of the command it runs", () => {
    const a = {
      effort: { type: "command", command: "variant", label: "x" },
      interrupt: { type: "control", control: "interrupt", label: "x" },
    }
    assert.ok(ok({ version: 1, actions: a }))
  })

  // who may type a command is decided by its name, so a guarded one has no second name
  const targets = [
    ...COMMANDS.map((command) => ({ type: "command", command })),
    ...CONTROLS.filter((c) => c !== "stop_chat").map((control) => ({
      type: "control",
      control,
    })),
  ]
  for (const a of targets) {
    const name = "control" in a ? a.control : a.command
    const refused = name === "interrupt" || name === "diff"
    it(`${refused ? "refuses" : "takes"} another name for the ${a.type} ${name}`, () => {
      const file = list(["halt"], { halt: { ...a, label: "x" } })
      if (refused)
        assert.equal(
          why(file),
          'surfaces.command_list.items[0]: "halt" cannot be a command',
        )
      else assert.deepEqual(ok(file).commands, ["halt"])
    })
  }

  for (const [name, file, re] of [
    ["an unknown name", list(["nope"]), /command_list\.items\[0\]/],
    ["a name twice", list(["stop", "stop"]), /command_list\.items\[1\]/],
    ["a link", list(["board"], link), /command_list\.items\[0\]/],
    ["diff", list(["diff"]), /command_list\.items\[0\]/],
    ["stop_chat", list(["stop_chat"]), /command_list\.items\[0\]/],
    ["an internal command", list(["pick"]), /command_list\.items\[0\]/],
    ["41 items", list(Array(41).fill("stop")), /command_list\.items: .*40/],
    [
      "a prompt named like a command",
      { version: 1, actions: { model: prompt("x") } },
      /^actions\.model: .*command/,
    ],
    [
      "a prompt named like an alias",
      { version: 1, actions: { start: prompt("x") } },
      /^actions\.start: .*command/,
    ],
  ] as Array<[string, unknown, RegExp]>)
    it("refuses " + name, () => assert.match(why(file), re))
})

describe("docs/buttons", () => {
  const dir = new URL("../docs/buttons/", import.meta.url)
  const read = (f: string) => readFile(new URL(f, dir), "utf8")

  it("has examples with the result they name", async () => {
    const files = await readdir(new URL("examples/", dir))
    assert.ok(files.length >= 4)
    for (const f of files) {
      const text = await read("examples/" + f)
      const r = parseButtons(text)
      assert.equal("buttons" in r, f.startsWith("valid-"), f)
      // the first line of a refused example is the place of the error
      if ("error" in r)
        assert.equal(r.error.split(": ")[0], text.split("\n")[0].slice(3), f)
    }
  })

  it("has a schema with the lists of the code", async () => {
    const s = JSON.parse(await read("schema.json"))
    const a = s.$defs.action.properties
    assert.deepEqual(a.command.enum, [...COMMANDS])
    assert.deepEqual(a.control.enum, [...CONTROLS])
    assert.deepEqual(a.when.items.enum, [...WHEN])
    assert.deepEqual(
      s.properties.surfaces.properties.status_card.properties.fields.items.enum,
      [...FIELDS],
    )
  })
})
