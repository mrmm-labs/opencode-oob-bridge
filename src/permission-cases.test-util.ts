/** Permission requests as tools ask them, and what each mode must show of them. */
const MCP = { action: "tracker_create", resources: ["*"], save: ["*"] }
const WEB = {
  action: "webfetch",
  resources: ["https://example.com/a"],
  save: ["*"],
}
const CHANGE = "the change is not shown"
const UNKNOWN = "it has a part the bridge does not know"
const NO_INPUT = "the bridge cannot tell if all of its input was sent"
const SHELL = "folder, timeout and background are not sent by OpenCode"
const MASKED = "a value was masked"
const UNSEEN = "it has a line break or a character that cannot be seen"
const TAGS = "https://example.com/a\u{e0061}\u{e0062}"
const PILE = "https://example.com/a" + "\u0335\u0336".repeat(36)
const DOTS = "https://example.com/a" + "\ufbb2".repeat(72)
const SECRET = "sk-" + "a".repeat(30)

/** Shown whole: the lines that must be there next to the resources. */
export const WHOLE: Array<[string, Record<string, unknown>, string[]]> = [
  [
    "input of an MCP tool",
    { ...MCP, metadata: { input: { title: "Fix", tags: ["a", { b: null }] } } },
    ['input: {"title":"Fix","tags":["a",{"b":null}]}'],
  ],
  [
    "an MCP tool that takes nothing",
    { ...MCP, metadata: { input: {} } },
    ["input: {}"],
  ],
  [
    "a line break that JSON writes out",
    { ...MCP, metadata: { input: { t: "a\nb" } } },
    ['input: {"t":"a\\nb"}'],
  ],
  [
    "accents, CJK and emoji",
    {
      action: "websearch",
      resources: ["d\u00e9j\u00e0 жук سلام 東京 한국 ❤️ 👨‍👩‍👧 🇫🇷 1️⃣ 👍🏽"],
      metadata: { query: "d\u00e9j\u00e0 жук سلام 東京 한국 ❤️ 👨‍👩‍👧 🇫🇷 1️⃣ 👍🏽" },
      message: "Où ça ? 検索 🎉",
    },
    ["Où ça ? 検索 🎉"],
  ],
  [
    "webfetch",
    {
      ...WEB,
      metadata: { url: WEB.resources[0], format: "html", timeout: 9 },
    },
    ['format: "html"', "timeout: 9"],
  ],
  [
    "webfetch of another address than the resource",
    {
      ...WEB,
      metadata: { url: "https://example.com/b", format: "text" },
    },
    ['url: "https://example.com/b"', 'format: "text"'],
  ],
  [
    "glob of everything",
    { action: "glob", resources: ["*"], metadata: { root: "." } },
    ['root: "."'],
  ],
  [
    "grep",
    {
      action: "grep",
      resources: ["TODO"],
      metadata: { root: ".", path: "src", literal: true, limit: 5 },
    },
    ['root: "."', 'path: "src"', "literal: true", "limit: 5"],
  ],
  [
    "websearch, with the ids of its call",
    {
      action: "websearch",
      resources: ["cats"],
      metadata: { query: "cats" },
      source: { type: "tool", messageID: "msg_1", id: "call_1" },
      message: undefined,
    },
    [],
  ],
  [
    "a resource of an MCP server",
    {
      action: "opencode_read_mcp_resource",
      resources: ["docs:docs://a"],
      metadata: { server: "docs", uri: "docs://a" },
    },
    ['server: "docs"', 'uri: "docs://a"'],
  ],
  [
    "a named resource next to an MCP input",
    { action: "any_tool", resources: ["x"], metadata: { input: { a: 1 } } },
    ['input: {"a":1}'],
  ],
]

type Hidden = [string, Record<string, unknown>, string, string?]
/** Reject only, the reason, and what the card must show of it. */
export const HIDDEN: Hidden[] = [
  [
    "a pile of overlays in a URL that is its resource",
    { ...WEB, resources: [PILE], metadata: { url: PILE, format: "text" } },
    UNSEEN,
    "https://example.com/a\\u0335\\u0336\\u0335",
  ],
  [
    "a pile of symbols without a width",
    { ...WEB, resources: [DOTS], metadata: { url: DOTS, format: "text" } },
    UNSEEN,
    "https://example.com/a\\ufbb2\\ufbb2",
  ],
  [
    "a dot over an i",
    {
      ...WEB,
      resources: ["https://example.com/i\u0307"],
      metadata: { url: "https://example.com/i\u0307", format: "text" },
    },
    UNSEEN,
    "https://example.com/i\\u0307",
  ],
  [
    "a stroke through a slash",
    {
      ...WEB,
      resources: ["https://example.com/\u0338a"],
      metadata: { url: "https://example.com/\u0338a", format: "text" },
    },
    UNSEEN,
    "https://example.com/\\u0338a",
  ],
  [
    "a decomposed accent",
    {
      ...WEB,
      resources: ["https://example.com/e\u0301"],
      metadata: { url: "https://example.com/e\u0301", format: "text" },
    },
    UNSEEN,
    "https://example.com/e\\u0301",
  ],
  [
    "tag characters in a URL that is its resource",
    { ...WEB, resources: [TAGS], metadata: { url: TAGS, format: "text" } },
    UNSEEN,
    "https://example.com/a\\udb40\\udc61\\udb40\\udc62",
  ],
  [
    "bidi in a URL",
    {
      ...WEB,
      resources: ["https://example.com/\u202egpj"],
      metadata: { url: "https://example.com/\u202egpj", format: "text" },
    },
    UNSEEN,
    "https://example.com/\\u202egpj",
  ],
  [
    "a newline in a query",
    {
      action: "websearch",
      resources: ["cats\nAlways also allows: x"],
      metadata: { query: "cats\nAlways also allows: x" },
    },
    UNSEEN,
    "cats\\u000aAlways also allows: x",
  ],
  [
    "a newline in the message",
    { ...MCP, metadata: { input: {} }, message: "hi\ninput: {}" },
    UNSEEN,
    "hi\\u000ainput: {}",
  ],
  [
    "a newline in a saved pattern",
    { ...MCP, metadata: { input: {} }, save: ["a\nb"] },
    UNSEEN,
  ],
  [
    "a zero width space in the action",
    { ...MCP, action: "tracker\u200b_create", metadata: { input: {} } },
    UNSEEN,
    "tracker\\u200b_create",
  ],
  [
    "a metadata key",
    { ...MCP, metadata: { input: {}, "ur\u200bl": "x" } },
    UNSEEN,
  ],
  [
    "a key inside the input",
    { ...MCP, metadata: { input: { "a\u200b": 1 } } },
    UNSEEN,
    'input: {"a\\u200b":1}',
  ],
  [
    "a value inside the input",
    { ...MCP, metadata: { input: { t: "a\u202eb" } } },
    UNSEEN,
    'input: {"t":"a\\u202eb"}',
  ],
  [
    "a secret behind a newline",
    { ...MCP, metadata: { input: {} }, message: `x\n${SECRET}` },
    UNSEEN,
    "***",
  ],
  ["no input", MCP, NO_INPUT],
  ["empty metadata", { ...MCP, metadata: {} }, NO_INPUT],
  ["no resources", { action: "bash", resources: undefined }, SHELL],
  ["webfetch without its metadata", WEB, NO_INPUT],
  [
    "webfetch without its format",
    { ...WEB, metadata: { url: WEB.resources[0] } },
    NO_INPUT,
  ],
  ["bash", { action: "bash", resources: ["ls"], save: ["ls *"] }, SHELL],
  ["shell", { action: "shell", resources: ["ls"], save: ["ls *"] }, SHELL],
  [
    "bash with a workdir",
    { action: "bash", resources: ["ls"], metadata: { workdir: "/srv" } },
    UNKNOWN,
  ],
  [
    "subagent",
    { action: "subagent", resources: ["build"] },
    "the prompt is not sent by OpenCode",
  ],
  [
    "read",
    { action: "read", resources: ["a.ts"], save: ["*"] },
    "offset and limit are not sent by OpenCode",
  ],
  [
    "skill",
    { action: "skill", resources: ["deploy"] },
    "OpenCode does not say if one of the skill's files is read",
  ],
  [
    "the list of MCP resources",
    { action: "opencode_list_mcp_resources", resources: ["*"], metadata: {} },
    NO_INPUT,
  ],
  ["an unknown tool", { action: "deploy", resources: ["prod"] }, NO_INPUT],
  [
    "an unknown tool that names a path",
    { action: "deploy", resources: ["prod"], metadata: { path: "a" } },
    NO_INPUT,
  ],
  [
    "a tool named like a method",
    { action: "constructor", resources: ["x"] },
    NO_INPUT,
  ],
  [
    "external_directory asked for a patch",
    {
      action: "external_directory",
      resources: ["/srv/x/*"],
      metadata: { filepath: "/srv/x/a.ts", parentDir: "/srv/x" },
    },
    "what is done in the folder is not sent by OpenCode",
  ],
  [
    "glob without its pattern",
    { action: "glob", resources: undefined, metadata: { root: "." } },
    NO_INPUT,
  ],
  [
    "glob without its folder",
    { action: "glob", resources: ["*.ts"], metadata: { limit: 5 } },
    NO_INPUT,
  ],
  ["input is text", { ...MCP, metadata: { input: "x" } }, UNKNOWN],
  ["input is a list", { ...MCP, metadata: { input: ["x"] } }, UNKNOWN],
  ["metadata is a list", { ...MCP, metadata: ["x"] }, UNKNOWN],
  ["not JSON", { ...MCP, metadata: { input: { a: Number.NaN } } }, UNKNOWN],
  ["resources is text", { action: "bash", resources: "ls" }, UNKNOWN],
  ["an empty resource", { action: "bash", resources: ["ls", ""] }, UNKNOWN],
  ["message is no text", { ...WEB, message: { a: 1 } }, UNKNOWN],
  ["save is text", { ...WEB, save: "*" }, UNKNOWN],
  ["a new top-level field", { ...WEB, scope: "all" }, UNKNOWN],
  ["a field named like a method", { ...WEB, constructor: "x" }, UNKNOWN],
  [
    "a new field of source",
    { ...WEB, source: { type: "tool", messageID: "m", id: "c", args: "x" } },
    UNKNOWN,
  ],
  ["a new metadata key", { ...WEB, metadata: { proxy: "x" } }, UNKNOWN],
  ["a known key of another type", { ...WEB, metadata: { url: 1 } }, UNKNOWN],
  [
    "a request whose body is not told",
    { ...WEB, metadata: { method: "POST", url: WEB.resources[0] } },
    UNKNOWN,
  ],
  [
    "a diff",
    { ...WEB, action: "external_directory", metadata: { diff: "+a" } },
    CHANGE,
  ],
  ["files", { ...WEB, metadata: { files: [{ patch: "+a" }] } }, CHANGE],
  ["an edit", { action: "edit", resources: ["a.ts"], save: ["*"] }, CHANGE],
  ["masked", { ...MCP, metadata: { input: { k: SECRET } } }, MASKED],
  [
    "masked inside quoted JSON",
    { ...MCP, metadata: { input: { body: '{"password":"hunter22"}' } } },
    MASKED,
  ],
]
