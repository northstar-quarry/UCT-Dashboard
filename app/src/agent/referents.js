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
//   • the turn changed several charts (two subjects: family 2's set, not this)                     → none
//   • the words name / point at / exclude any chart, name a set, a place or a count                 → not `referent`
//   • an INDEFINITE chart object ("a chart", "another one", "close one") — a W1 question stays one  → none
//   • a plan op whose charts `opCharts` cannot read (a board op: resize, move, link, remove)       → none

import { getCapability, getTargetKind } from './capabilities'
import { chartsNamedBy, chartRefOf, pointsAtChart, wordsNameASet, saysOtherChart, chartishWord, POS_WORDS } from './deixis'
import { excludedCharts, spatialConstraints, UNPLACED, XO_INDEF_BEFORE } from './spatialCheck'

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
    if (!chartishWord(m[0]) && m[0].toLowerCase() !== 'one') continue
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

export function resolveReferent({ host, text, ops, memory, epoch = null, selected = null, opCharts: oc = opCharts }) {
  try {
    const live = host?.charts?.list?.() || []
    const said = wordsSayWhich(text, live, selected, null)
    if (said === 'named') return { kind: 'named', charts: null }
    if (selected) return { kind: 'click', charts: new Set([selected]) }
    if (said) return { kind: 'none', why: said }
    if (indefiniteChart(text)) return { kind: 'none', why: 'indefinite' }
    const r = liveChartReferent({ host, memory, epoch })
    if (!r.ref) return { kind: 'none', why: r.why }
    const planned = planCharts(host, ops, oc)
    if (!planned) return { kind: 'none', why: 'plan-unreadable' }
    if (planned.size !== 1 || !planned.has(r.ref)) return { kind: 'none', why: 'plan-not-referent' }
    return { kind: 'referent', charts: new Set([r.ref]), from: 'chart' }
  } catch { return { kind: 'none', why: 'unreadable' } }
}
