/** Permission requests as tools ask them, and what each mode must show of them. */
const MCP = { action: "tracker_create", resources: ["*"], save: ["*"] }
const WEB = {
  action: "webfetch",
  resources: ["https://example.com/a"],
  save: ["*"],
}
const CHANGE = "the change is not shown"
const UNKNOWN = "it has a part the bridge does not know"
const NO_INPUT = "its input is not known"
const MASKED = "a value was masked"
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
    "characters nobody sees",
    { ...MCP, metadata: { input: { t: "a\u202eb\u200b" } } },
    ['input: {"t":"a\\u202eb\\u200b"}'],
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
    { ...WEB, metadata: { url: "https://example.com/b" } },
    ['url: "https://example.com/b"'],
  ],
  [
    "external_directory asked for a patch",
    {
      action: "external_directory",
      resources: ["/srv/x/*"],
      metadata: { filepath: "/srv/x/a.ts", parentDir: "/srv/x" },
    },
    ['filepath: "/srv/x/a.ts"', 'parentDir: "/srv/x"'],
  ],
  [
    "glob of everything",
    { action: "glob", resources: ["*"], metadata: { root: "." } },
    ['root: "."'],
  ],
  [
    "bash, with the ids of its call",
    {
      action: "bash",
      resources: ["ls"],
      source: { type: "tool", messageID: "msg_1", id: "call_1" },
      metadata: undefined,
    },
    [],
  ],
]

/** Reject only, and the reason. */
export const HIDDEN: Array<[string, Record<string, unknown>, string]> = [
  ["no input", MCP, NO_INPUT],
  ["empty metadata", { ...MCP, metadata: {} }, NO_INPUT],
  ["no resources", { action: "bash", resources: undefined }, NO_INPUT],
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
