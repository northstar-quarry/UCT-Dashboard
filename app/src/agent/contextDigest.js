// ── P0 OBSERVABILITY: WHAT CONTEXT A TURN HAD, AND WHO ASKED (C:/w/DESIGN-CONVERSATIONAL-CONTEXT-1207.md §4 P0) ────────────────
//
// A turn that asks "Which chart?" or loses the previous turn's target is today unattributable from outside: the bench sees the
// question, never whether the conversation HAD a referent, nor whether the model or a browser rail asked. This module turns the
// session memory and the live board into a few CODES per turn, read once at the turn's start, plus the ask's source when one
// is asked. It changes no behaviour: nothing here is read by a planner, a rail or the model.
//
// ⛔ CODES ONLY. Never a word the member typed, a ticker, a label, a ref, an id or a value: booleans, small counts, enums and the
// names of conversation_memory keys. The digest rides the turn trace (window.__uctAgentTurns(), memory only) and the telemetry
// of the browser's own records (the server stores only its known telemetry columns and drops `ctx`; a harness reads it from
// the request body).

const clampN = (n) => (Number.isInteger(n) && n >= 0 ? Math.min(n, 99) : null)

/** The context this turn starts with. `memory`: the panel's session memory (beginTurn already called for THIS turn). */
export function contextDigest({ memory, host, epoch = null } = {}) {
  const out = { prev: 'none', prevCharts: 0, pronounLive: false, subject: false, sel: false, charts: null, sets: 0, mem: [] }
  try {
    const now = memory?.currentTurn?.()
    const t = memory?.lastTurn?.(epoch)
    if (t) {
      out.prev = typeof now === 'number' && t.id === now - 1 ? 'previous' : 'older'
      out.prevCharts = clampN((t.charts || []).length) ?? 0
    }
    out.pronounLive = !!memory?.pronounLive?.()
    out.subject = !!memory?.subject?.('chart', epoch)
    out.sets = clampN((memory?.resultSets?.() || []).length) ?? 0
    const m = memory?.forModel?.()
    out.mem = m ? Object.keys(m).sort() : []
  } catch { out.prev = 'unreadable' }
  try { out.sel = !!host?.charts?.selected?.() } catch { out.sel = false }
  try { out.charts = clampN((host?.charts?.list?.() || []).length) } catch { out.charts = null }
  return out
}

/** Who asked, as a code: a browser rail / reader's outcome kind ("clarify-unnamed-chart", "clarify-target", …), a demoting card
 *  ("card"), the model ("model"), or null for anything that is not an ask. Kinds are UCT's own fixed enum, never text. */
export function askCode(kind) {
  const k = String(kind || '')
  if (/^clarify-[a-z0-9-]{1,40}$/.test(k)) return `rail:${k}`
  if (k === 'proposed') return 'card'
  return null
}

/** The outside-budget actions a routed model request was offered vs dropped for size (counts only). */
export function outsideCounts(manifest, outside) {
  const ext = Array.isArray(outside) ? outside : []
  if (!ext.length) return { offered: 0, dropped: 0 }
  const names = new Set((manifest || []).map(c => c?.name))
  const offered = ext.filter(c => names.has(c?.name)).length
  return { offered, dropped: ext.length - offered }
}
