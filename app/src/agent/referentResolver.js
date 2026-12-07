// ── S1: THE SHARED REFERENT RESOLVER API (C:/w/S1-RESOLVER-API-1207.md; C:/w/DESIGN-CONVERSATIONAL-CONTEXT-1207.md §3.2) ──────────
//
// ONE question, asked the same way by every caller: "which chart(s) does this request mean, and does this plan write exactly
// them?" This module adds NO rule and NO word of its own. It is a thin, stable API over referents.js (REFERENT-RESOLVER.md rev 2,
// R1–R5: families 1 chart, 2 set, 3 company name), so the callers stop reading memory / the `\bit\b` gate / the click each their
// own way:
//   • rails.onSubject (useAgent targetRailsRef) — which the deictic, unnamed and spatial rails and the NLM-1 instant gate consult;
//   • the F1 fast-path "Which chart?" (a single-chart referent only; a set still asks in S1).
//
//   resolve({ slot, words, plan, state, host }) → { status: 'named' | 'click' | 'referent' | 'none', ids, why, alternatives }
//   stateFromMemory({ memory, host, epoch })    → state   (S1's adapter; P1 replaces it with the ConversationState, same shape)
//   identifies(result, planCharts)              → boolean (the rails' one question)
//
// Precedence (referents.js, unchanged): words that name a chart → a live click (click-first: `selection.turn` is null in S1, P5
// fills it) → a company name grounded to exactly one chart (family 3, reported as `named`/'company-name') → the live referent of
// the IMMEDIATELY previous turn (landed, board unchanged, exactly one referent, words that say nothing else) → none (ask).
// ⛔ NEVER BROADEN: a `referent` identifies a plan only when the plan's charts EQUAL its ids — never a superset, never a subset.
// ⛔ FAIL CLOSED: anything unreadable is `none` (the caller asks exactly as before).

import { resolveReferent, liveReferent, planCharts, opCharts } from './referents'
import { chartsNamedBy, changeWordsOf, selectedChart } from './deixis'

const NONE = (why) => ({ status: 'none', ids: [], why, alternatives: [] })

/** S1's adapter: the conversation state the resolver reads, built from today's session memory and the live board. P1 builds the
 *  same shape from the ConversationState. `source` carries the memory handle referents.js reads its rules from (R1 landed, R2 the
 *  board recorded with the change, `pronounLive` via the previous-turn rule) — the descriptive fields are for callers and tests. */
export function stateFromMemory({ memory, host, epoch = null }) {
  let last = null
  try {
    const t = memory?.lastTurn?.(epoch)
    if (t) last = { turn: t.id, charts: [...(t.charts || [])], landed: !!memory.turnLanded?.(t.id), epoch, board: t.board ? [...t.board] : null }
  } catch { last = null }
  let live = null
  try { const lr = liveReferent({ host, memory, epoch }); live = lr.refs ? [...lr.refs] : null } catch { live = null }
  const sel = selectedChart(host)
  return { last, live, selection: sel ? { ref: sel, turn: null } : null, source: { memory, epoch } }
}

/** The one resolver. S1: `slot.kind` 'chart' (and chart-backed target kinds, read through the plan's charts) only. */
export function resolve({ slot = { kind: 'chart', role: 'target' }, words = '', plan = null, state = null, host = null } = {}) {
  try {
    if (slot?.kind && slot.kind !== 'chart') return NONE('kind')
    if (!state?.source) return NONE('no-state')
    const { memory, epoch } = state.source
    const selected = state.selection?.ref || null
    const r = resolveReferent({ host, text: words, ops: plan || [], memory, epoch, selected, opCharts })
    if (r.kind === 'named') {
      const live = host?.charts?.list?.() || []
      let ids = []
      try { ids = [...chartsNamedBy(changeWordsOf(words), live, selected)] } catch { ids = [] }
      return { status: 'named', ids, why: 'words', alternatives: [] }
    }
    if (r.kind === 'name') return { status: 'named', ids: [...r.charts], why: 'company-name', alternatives: [] }
    if (r.kind === 'click') return { status: 'click', ids: [...r.charts], why: 'click', alternatives: [] }
    if (r.kind === 'referent') return { status: 'referent', ids: [...r.charts], why: r.from === 'set' ? 'previous-turn-set' : 'previous-turn', alternatives: [] }
    return NONE(r.why || 'none')
  } catch { return NONE('unreadable') }
}

/** Does `result` identify a plan writing `charts` (a Set or array of chart refs; null = unreadable)? `referent`: EXACT equality
 *  (never broaden). `named` / `click`: every written chart is among the ids. `none`, an empty or unreadable plan: false. */
export function identifies(result, charts) {
  if (!result || !charts) return false
  const written = [...charts]
  if (!written.length || !Array.isArray(result.ids) || !result.ids.length) return false
  const ids = new Set(result.ids)
  if (result.status === 'referent') return written.length === ids.size && written.every(c => ids.has(c))
  if (result.status === 'named' || result.status === 'click') return written.every(c => ids.has(c))
  return false
}

/** The charts a plan writes, through the resolver's own op→charts reader (null when any op's charts cannot be read). */
export const chartsWrittenBy = (host, ops) => planCharts(host, ops, opCharts)

/** onSubject's question: is this plan exactly on the conversation's live referent (or on the one chart a company name grounds)?
 *  Only those two outcomes skip the deictic / unnamed / spatial rails — `named` by deixis readers and `click` stay the rails' own. */
export function onReferent({ host, words, ops, state }) {
  const r = resolve({ slot: { kind: 'chart', role: 'target' }, words, plan: ops, state, host })
  if (r.status !== 'referent' && r.why !== 'company-name') return false
  return identifies(r, chartsWrittenBy(host, ops))
}
