/** The fixed instructions behind `/qa` and `/update`, and the buttons that send them. */
const INSTRUCTIONS = {
  qa: "Run an interactive Q&A on the open decisions now. Collect them from everywhere this project tracks them: questions you raised in this session and have not had answered, pending question forms, and the project's own records in whatever shape they take (an open-questions file, OpenSpec specs, changes and tasks, ADRs or decision logs, the active run or ticket, TODO or checklist items, review comments). A project may have none: then use only this session. Ask them with the question tool, never as plain text: at most 4 questions per form, 2 to 4 short options each, the recommended option first marked (Recommended), with what each option costs in its description. Record every answer where that decision lives, or say it was only kept in this session. Do not act on anything not decided and do not re-ask a recorded decision.",
  update:
    'Give a short progress update now: what is live, what is running, what is planned, what needs me. If my rules or instructions define a "Progress update format", follow it and its template exactly: it sets the shape and the length. Check live facts first, never answer from memory. Without such a format: a bold headline with the time, then one code block with lines of at most 26 characters, short indented details and the groups live, now, agents and planned (leave out empty ones), then below the block what needs me, or "Nothing needed".',
} as const

export type Instruction = keyof typeof INSTRUCTIONS

export const isInstruction = (name: string): name is Instruction =>
  Object.hasOwn(INSTRUCTIONS, name)

export const MAX_FOCUS = 200

/** The prompt for an instruction, with the typed topic (capped, on one line) as a focus. It is only ever text for the session. */
export function instructionText(kind: Instruction, topic = ""): string {
  const focus = topic.replace(/\s+/g, " ").trim().slice(0, MAX_FOCUS)
  return focus ? `${INSTRUCTIONS[kind]} Focus: ${focus}` : INSTRUCTIONS[kind]
}
