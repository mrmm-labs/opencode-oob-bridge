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

/** Reject only, and the reason. */
export const HIDDEN: Array<[string, Record<string, unknown>, string]> = [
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
