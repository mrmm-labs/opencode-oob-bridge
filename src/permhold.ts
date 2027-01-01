/**
 * Holds a permission request back until it has waited a while. OpenCode's TUI, set to accept permissions,
 * answers them by itself: within milliseconds, or seconds on a loaded machine. Those are never told.
 */
import type { BridgeEvent } from "./bridge.ts"
import { log } from "./logger.ts"
import { openStore } from "./sbopen.ts"
import { withTimeout } from "./util.ts"

/** Of 1114 requests a TUI answered by itself the slowest took 9.9 s. */
export const PERMISSION_HOLD_MS = 15_000
/** How long OpenCode may take to say what is open before the request is told anyway. */
const CHECK_MS = 8_000

type Asked = Extract<BridgeEvent, { type: "permission.asked" }>

export async function permissionHold(o: {
  ms: number
  /** What is held, so that a restart does not lose it. */
  file: string
  /** The requests OpenCode holds open for a session, undefined when it does not say. */
  open(sessionID: string): Promise<Set<string> | undefined>
  tell(e: Asked): void
}) {
  const kept = await openStore<Asked>(
    o.file,
    Date.now,
    (event) => log("permission_hold_store", { event }),
    Infinity,
  )
  const held = new Map<string, ReturnType<typeof setTimeout>>()
  let written: Promise<unknown> = Promise.resolve()

  const drop = (id: string) => {
    clearTimeout(held.get(id))
    if (!held.delete(id)) return
    written = kept.delete(id)
  }
  const due = async (e: Asked) => {
    const { id, sessionID } = e.data
    const open = await withTimeout(
      (async () => o.open(sessionID))(),
      CHECK_MS,
      "permission.list",
    ).catch(() => undefined)
    // answered, or the bridge stopped, while OpenCode was asked
    if (!held.has(id)) return
    if (!open || open.has(id)) o.tell(e)
    drop(id)
  }
  const arm = (e: Asked) =>
    held.set(
      e.data.id,
      setTimeout(() => void due(e), o.ms),
    )

  return {
    /** Whether the event is held here: it is told later, or never. */
    take(e: BridgeEvent): boolean {
      if (e.type === "permission.replied") drop(e.data.requestID)
      if (e.type !== "permission.asked") return false
      const { id, sessionID } = e.data
      if (!held.has(id)) {
        arm(e)
        written = kept.set(id, sessionID, e)
      }
      return true
    },
    /** Holds again, for the whole time, what the last run still held. */
    resume() {
      for (const [id, e] of kept.entries()) if (!held.has(id)) arm(e)
    },
    /** What is held stays in the file for the next start. */
    async stop() {
      for (const timer of held.values()) clearTimeout(timer)
      held.clear()
      await written
    },
  }
}
