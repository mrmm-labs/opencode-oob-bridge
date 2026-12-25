/** The station view as Telegram draws it: HTML text and rows of buttons. */
import type { StationView } from "../station.ts"
import { esc } from "./telegram-render.ts"

export const STATION_DATA = "st:"

export function renderStation(view: StationView) {
  const at = new Date(view.at).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  })
  const lines = [`🖥 <b>${esc(view.title)}</b> · ${at}`]
  for (const s of view.sections) {
    lines.push("")
    if (s.title) lines.push(`<b>${esc(s.title)}</b>`)
    for (const f of s.fields) lines.push(`${esc(f.k)}: ${esc(f.v)}`)
  }
  const rows = new Map<number, Array<{ text: string; callback_data: string }>>()
  for (const b of [...view.buttons].sort((a, b) => a.row - b.row))
    rows.set(b.row, [
      ...(rows.get(b.row) ?? []),
      { text: b.label, callback_data: STATION_DATA + b.data },
    ])
  return {
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [...rows.values()] },
  }
}
