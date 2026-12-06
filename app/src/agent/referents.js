// ── REFERENT RESOLVER (C:/w/REFERENT-RESOLVER.md rev 2) ─────────────────────────────────────────────────────────────────
//
// "Which chart(s) does this request mean?", answered from what is KNOWN — never from a new phrase list (it reuses the
// existing readers only). Family 1 (this module's first version): the LIVE REFERENT — the one chart the immediately
// previous member turn changed — identifies a plan whose words name no chart ("now log scale", "line chart too",
// "switch that to log") instead of asking "Which chart?" again.
//
// FROZEN SIGNATURE (C1 plugs its attribute resolver into the `named` outcome; family 3 adds `name`):
//   resolveReferent({ host, text, ops, memory, epoch, selected, opCharts }) →
//     { kind: 'named', charts }  — the words name a chart: today's readers decide (C1 will fill `charts`; null for now)
//     { kind: 'click', charts }  — a live click: today's rule decides
//     { kind: 'referent', charts, from: 'chart' }   — the live referent, valid by every rule below
//     { kind: 'none', why }      — the caller asks exactly as it does today
// Callers act ONLY on `referent`, and only when the plan's charts EQUAL `charts` (never broadened from one chart to many).
//
// ⛔ SAFETY (each a pinned negative case, agentReferentResolver.test.js / agentReferentFollowUp.test.jsx):
//   • no referent, or not the IMMEDIATELY previous turn (an unrelated message since)           → none
//   • that turn did not LAND cleanly (AUDIT R1): a card, a failure, a stop, a later fault          → none
//   • the board changed since, read LIVE (AUDIT R2): a chart added / removed, the chart re-symboled → none
//   • the turn changed several charts: family 2's SET referent instead (below) — never the single-chart one
// FAMILY 2 (the SET the previous turn changed: "put those two on a log scale", "log scale as well", "switch them to …"): the same
// validity rules, every chart of the set re-checked on the live board, and the plan's charts EQUAL to the set. The words may
// point back at the set ("them", "those (two)", "both") but never at the board ("all", "every chart", "the rest / others"), a
// place, a name, an exclusion or a count that differs from the set.
//   • the words name / point at / exclude any chart, name a set, a place or a count                 → not `referent`
//   • an INDEFINITE chart object ("a chart", "another one", "close one") — a W1 question stays one  → none
//   • a plan op whose charts `opCharts` cannot read (a board op: resize, move, link, remove)       → none

import { getCapability, getTargetKind } from './capabilities'
import { chartsNamedBy, chartRefOf, pointsAtChart, wordsNameASet, saysOtherChart, chartishWord, POS_WORDS, MANY_COUNT, OTHER_CHARTS, REST_OF_BOARD, COUNT_WORDS } from './deixis'
import { excludedCharts, spatialConstraints, UNPLACED, XO_INDEF_BEFORE, bareQuantifier, exceptMatches, exceptForm, NEG_EXCEPT, NEG_GEN_RE, NEG_GEN_STAY_RE } from './spatialCheck'

const upper = (s) => String(s || '').trim().toUpperCase()

/** ⏳ STUB until W3 lands its shared op→charts helper (same signature): the chart refs one op writes, or null when they
 *  cannot be read — a target kind that is not chart-backed (a board op: resize, move, link, a widget removal) is unreadable
 *  here, so it never passes as "identified". */
export function opCharts(host, op) {
  try {
    const cap = getCapability(op?.action)
    const kind = cap ? getTargetKind(cap.target) : null
    if (!cap || !kind) return null
    if (cap.query) return new Set()
    const snap = (kind.list(host) || []).find(s => s.ref === op.target)
    const c = snap ? chartRefOf(kind, snap) : null
    return c ? new Set([c]) : null
  } catch { return null }
}

/** The charts a whole plan writes, or null when any op's charts are unreadable. */
export function planCharts(host, ops, oc = opCharts) {
  const out = new Set()
  for (const o of ops || []) {
    const s = oc(host, o)
    if (!s) return null
    for (const c of s) out.add(c)
  }
  return out
}

/** An INDEFINITE chart object in the words ("make a chart weekly", "another one", "close one"): spatialCheck's own
 *  indefinite reader (XO_INDEF_BEFORE) ending on a chart word, or deixis's "another / a different" chart. */
export function indefiniteChart(text) {
  const s = String(text || '')
  if (saysOtherChart(s)) return true
  for (const m of s.matchAll(/[A-Za-z]+/g)) {
    if (!chartishWord(m[0])) continue
    if (XO_INDEF_BEFORE.test(`${s.slice(0, m.index + m[0].length)} `)) return true
  }
  return false
}

/** Do the words themselves say anything about WHICH chart (a name anywhere — an excluded one included —, a pointer, a set,
 *  a place, a count, an exclusion)? Then the live referent is never consulted. */
function wordsSayWhich(text, live, sel, subject) {
  const s = String(text || '')
  if (chartsNamedBy(s, live, sel).size) return 'named'
  if (pointsAtChart(s, { chartOp: false, charts: live })) return 'pointer'
  if (wordsNameASet(s)) return 'set'
  // any position word at all ("the top two", "on the left"): a place is the words' to say (the spatial rail / C1), never the referent's
  if (new RegExp(POS_WORDS.source, 'i').test(s)) return 'place'
  const k = spatialConstraints(s, live, sel, { subject })
  if (k.allowed || k.excluded.size || k.count != null) return 'spatial'
  const ex = excludedCharts(s, live, sel, { subject })
  if (ex.size || ex.unoffered?.size || ex.unoffered?.length || ex.has?.(UNPLACED)) return 'excluded'
  return null
}

/** The live referent: the one chart the immediately previous member turn changed, landed cleanly, on this unchanged board. */
export function liveChartReferent({ host, memory, epoch }) {
  try {
    const now = memory?.currentTurn?.()
    const t = memory?.lastTurn?.(epoch)
    if (!t || typeof now !== 'number' || t.id !== now - 1) return { why: 'no-previous-change' }
    if (!memory.turnLanded?.(t.id)) return { why: 'not-landed' }
    if (t.charts.length !== 1) return { why: 'several-charts' }
    const s = memory.subject?.('chart', epoch)
    if (!s?.ref || s.ref !== t.charts[0]) return { why: 'no-subject' }
    // ⛔ R2: the LIVE board, now — never a stored flag
    const live = host?.charts?.list?.() || []
    const chart = live.find(c => c.ref === s.ref)
    if (!chart) return { why: 'board-changed' }
    if (s.symbol && upper(chart.symbol) !== s.symbol) return { why: 'board-changed' }
    if (!Array.isArray(s.board)) return { why: 'board-unknown' }
    const was = [...s.board].sort().join('|'), is = live.map(c => c.ref).sort().join('|')
    if (was !== is) return { why: 'board-changed' }
    return { ref: s.ref }
  } catch { return { why: 'unreadable' } }
}

/** family 2: the SET (2+ charts) the immediately previous member turn changed, landed cleanly, every chart of it on the LIVE board
 *  showing the symbol it showed then, on an unchanged board. → { refs } | { why } */
export function liveSetReferent({ host, memory, epoch }) {
  try {
    const now = memory?.currentTurn?.()
    const t = memory?.lastTurn?.(epoch)
    if (!t || typeof now !== 'number' || t.id !== now - 1) return { why: 'no-previous-change' }
    if (!memory.turnLanded?.(t.id)) return { why: 'not-landed' }
    if (t.charts.length < 2) return { why: 'not-a-set' }
    const live = host?.charts?.list?.() || []
    for (const c of t.charts) if (!live.some(x => x.ref === c)) return { why: 'board-changed' }
    if (!Array.isArray(t.board) || !t.symbols) return { why: 'board-unknown' }
    for (const c of t.charts) {
      if (!t.symbols[c]) return { why: 'board-unknown' }
      if (upper(live.find(x => x.ref === c).symbol) !== upper(t.symbols[c])) return { why: 'board-changed' }
    }
    const was = [...t.board].sort().join('|'), is = live.map(c => c.ref).sort().join('|')
    if (was !== is) return { why: 'board-changed' }
    return { refs: new Set(t.charts) }
  } catch { return { why: 'unreadable' } }
}

/** What the conversation's live referent is now — one chart or the set — or why there is none. (The prompt's `subject_charts`.) */
export function liveReferent({ host, memory, epoch }) {
  const one = liveChartReferent({ host, memory, epoch })
  if (one.ref) return { refs: new Set([one.ref]), from: 'chart' }
  if (one.why !== 'several-charts') return { why: one.why }
  const set = liveSetReferent({ host, memory, epoch })
  return set.refs ? { refs: set.refs, from: 'set' } : { why: set.why }
}

/** (#4010) Does the text carry ANY exclusion / keep cue the rails' readers know, placed or not? The raw matches of the same readers
 *  (spatialCheck's EXCEPT, NEG_EXCEPT, the general negation cue NEG_GEN_RE, the keep cue NEG_GEN_STAY_RE) before any placement:
 *  "but leave the first" is a cue even when no reader can say which chart it means. No new phrase literals. */
export function hasExclusionCue(text) {
  const s = String(text || '')
  if (exceptMatches(s).length) return true
  if ([...exceptForm(s).matchAll(NEG_EXCEPT)].length) return true
  return [...s.matchAll(NEG_GEN_RE)].length > 0 || [...s.matchAll(NEG_GEN_STAY_RE)].length > 0
}

/** For a SET referent of `size` charts: do the words point anywhere but back at that set? → a reason, or null. */
function setWordsElsewhere(text, live, size) {
  const s = String(text || '')
  if (pointsAtChart(s, { chartOp: false, charts: live })) return 'pointer'
  if (new RegExp(POS_WORDS.source, 'i').test(s)) return 'place'
  if (new RegExp(REST_OF_BOARD.source, 'i').test(s) || new RegExp(OTHER_CHARTS.source, 'i').test(s) || bareQuantifier(s, { rest: true })) return 'board'
  const many = new RegExp(MANY_COUNT.source, 'i').exec(s)
  if (many && !many[1]) return 'board'
  if (many && many[1] && size !== 2) return 'count'
  for (const m of s.matchAll(/[A-Za-z]+/g)) { const n = COUNT_WORDS[m[0].toLowerCase()]; if (n && n !== size) return 'count' }
  const k = spatialConstraints(s, live, null, {})
  if (k.allowed || k.excluded.size) return 'spatial'
  if (k.count != null && k.count !== size) return 'count'
  const ex = excludedCharts(s, live, null, {})
  if (ex.size || ex.unoffered?.size || ex.unoffered?.length || ex.has?.(UNPLACED)) return 'excluded'
  // ⛔ (#4010) any exclusion / keep cue the readers know but could not place ("…but leave the first"): a plan on the whole set would
  // write the chart the member set aside, so the set never authorises it (the normal card / question instead)
  if (hasExclusionCue(s)) return 'exclusion-cue'
  return null
}

export function resolveReferent({ host, text, ops, memory, epoch = null, selected = null, opCharts: oc = opCharts }) {
  try {
    const live = host?.charts?.list?.() || []
    const said = wordsSayWhich(text, live, selected, null)
    if (said === 'named') return { kind: 'named', charts: null }
    if (selected) return { kind: 'click', charts: new Set([selected]) }
    if (indefiniteChart(text)) return { kind: 'none', why: 'indefinite' }
    const r = liveChartReferent({ host, memory, epoch })
    if (!r.ref && r.why === 'several-charts') {
      // ⭐ family 2: the SET the previous turn changed
      const set = liveSetReferent({ host, memory, epoch })
      if (!set.refs) return { kind: 'none', why: set.why }
      const elsewhere = setWordsElsewhere(text, live, set.refs.size)
      if (elsewhere) return { kind: 'none', why: elsewhere }
      const planned = planCharts(host, ops, oc)
      if (!planned) return { kind: 'none', why: 'plan-unreadable' }
      if (planned.size !== set.refs.size || [...planned].some(c => !set.refs.has(c))) return { kind: 'none', why: 'plan-not-referent' }
      return { kind: 'referent', charts: new Set(set.refs), from: 'set' }
    }
    if (said) return { kind: 'none', why: said }
    if (!r.ref) return { kind: 'none', why: r.why }
    const planned = planCharts(host, ops, oc)
    if (!planned) return { kind: 'none', why: 'plan-unreadable' }
    if (planned.size !== 1 || !planned.has(r.ref)) return { kind: 'none', why: 'plan-not-referent' }
    return { kind: 'referent', charts: new Set([r.ref]), from: 'chart' }
  } catch { return { kind: 'none', why: 'unreadable' } }
}
