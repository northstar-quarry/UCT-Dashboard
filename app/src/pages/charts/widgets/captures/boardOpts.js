// The member's own widget of a kind on /charts: the slash insert freezes what THAT widget is set to show (its universe,
// axes, filters, range), so `/nhnl` in a note and the widget's own Send to Journal agree. The first widget or widget tab
// of the kind on the board, or null when the board has none (the capture then uses the widget's own defaults).
import { readPreferences } from './captureFetch'

export function boardOptsOf(layoutRaw, type) {
  try {
    const layout = typeof layoutRaw === 'string' ? JSON.parse(layoutRaw) : layoutRaw
    for (const w of Array.isArray(layout?.widgets) ? layout.widgets : []) {
      for (const slot of [w, ...(Array.isArray(w?.wtabs) ? w.wtabs : [])]) {
        if (slot?.type === type) return slot.opts && typeof slot.opts === 'object' ? slot.opts : {}
      }
    }
  } catch { /* an unreadable board: the widget's defaults */ }
  return null
}

/** `{prefs, opts}` for a slash insert: opts is never null. Never throws. */
export async function readBoardOpts(type) {
  const prefs = await readPreferences()
  return { prefs, opts: boardOptsOf(prefs?.charts_workspace_layout, type) || {} }
}

const STAMP = { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
/** "Dec 23, 1:26 PM ET" for an ISO string, epoch ms or epoch seconds; '' when there is no time. */
export function fmtStamp(v) {
  if (v == null || v === '') return ''
  const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v)
  if (Number.isNaN(d.getTime())) return ''
  try { return `${d.toLocaleString('en-US', STAMP)} ET` } catch { return '' }
}
