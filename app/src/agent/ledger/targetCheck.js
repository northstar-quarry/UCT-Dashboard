// ── M1 PR2a · the per-step target check, registered with the ledger (registerTargets — the PR3 / PR4 pattern) ────────────────
//
// Imported once by useAgent.js. The ledger calls check(row, ops, ctx, { words, stepOf }) from its checkTargets hook (the
// targetRailsRef `steps` rail, the model seam, the NLM-1 instant gate, the runCompound gate). Steps come from the ops' own
// STEP_TAGs; a legacy model plan whose ops all sit on the whole-message step, in a message of two or more clauses, is split
// into DERIVED steps (each clause read by the panel's own step reader: design M1-D7 source 5). → { verdict, hits, targets,
// derived, judged } — the ledger fills step.targets and counts the verdicts; in shadow nothing else happens (S9).
import { registerTargets } from './ledger'
import { checkSteps, deriveSteps, segmentSpans, writtenOn } from './stepTargets'
import { selectedChart } from '../deixis'
import { registerClauseCount } from './accountingRun.js'

const OWN_SOURCES = new Set(['compound', 'rewrite', 'stepPlan', 'derived', 'model', 'plan'])

export function checkRowTargets(row, ops, ctx, { words, stepOf, current = null, claimedOf = () => null }) {
  const host = ctx.host
  const message = String(words || ctx.typed || '')
  const live = (() => { try { return host?.charts?.list?.() || [] } catch { return [] } })()
  const sel = selectedChart(host)
  const byId = new Map((row?.steps || []).map(s => [s.id, s]))
  const groups = new Map()
  for (const op of ops) {
    // (an op not tagged yet — the NLM-1 gates read a step's ops BEFORE execute tags them — is the step the loop entered)
    const sid = stepOf(op) || current
    const key = sid && byId.has(sid) ? sid : '(none)'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(op)
  }
  const own = [...groups.keys()].filter(k => k !== '(none)' && OWN_SOURCES.has(byId.get(k)?.spanSource))
  let steps
  let derived = null
  let uncoveredWrite = 0
  // (fix A) the INSTANT reader's own per-clause items (stepTargets.readerItems, built by the gate from the reader's parse BEFORE
  // anything runs): each clause's span + the ops the reader decided for it. Taken only when they account for EXACTLY the ops
  // checked (each op, by identity, in one item; no item op outside them); otherwise rejected — the reading is checked as before.
  // `readerStep` (a number): one clause of that reading checked right before it runs (runCompound's gate) — its siblings keep
  // their spans (so a pronoun reaches the clause before it) with no ops of their own here.
  const reader = (() => {
    const items = ctx.instant && Array.isArray(ctx.readerItems) ? ctx.readerItems : null
    if (!items) return null
    const owner = new Map()
    const inPlan = new Set(ops)
    const okSpan = (sp) => sp && Number.isInteger(sp.start) && Number.isInteger(sp.end) && sp.start >= 0 && sp.start < sp.end && sp.end <= message.length
    for (let i = 0; i < items.length; i++) {
      if (!okSpan(items[i]?.span)) return 'rejected'
      for (const op of items[i].ops || []) { if (owner.has(op) || !inPlan.has(op)) return 'rejected'; owner.set(op, i) }
    }
    if (!ops.every(op => owner.has(op))) return 'rejected'
    const src = Number.isInteger(ctx.readerStep) ? 'readerStep' : 'reader'
    return items.map((it, i) => ({ id: `r${i + 1}`, span: { ...it.span }, spanSource: src, ops: ops.filter(op => owner.get(op) === i),
      creates: (it.ops || []).find(x => x?.args?.as)?.args?.as || null }))
  })()
  if (Array.isArray(reader)) {
    steps = reader
  } else if (!own.length && !ctx.instant && typeof ctx.read === 'function' && segmentSpans(message, { live, sel }).length >= 2) {
    const d = deriveSteps(message, ops, ctx.read, { live, sel })
    derived = d.steps.filter(s => s.ops.length)
    uncoveredWrite = d.uncoveredWrite || 0
    steps = derived.map((s, i) => ({ id: `d${i + 1}`, span: s.span, spanSource: 'derived', ops: s.ops, creates: s.ops.find(o => o?.args?.as)?.args?.as || null }))
    if (d.unmapped.length) steps.push({ id: 'd-unmapped', span: { start: 0, end: message.length }, spanSource: 'whole', ops: d.unmapped, unmapped: true })
  } else {
    steps = [...groups].map(([k, o]) => {
      const st = byId.get(k)
      return { id: k, span: st?.span ?? (st?.spanSource === 'click' ? null : { start: 0, end: message.length }), spanSource: st?.spanSource || 'whole', ops: o,
        creates: o.find(x => x?.args?.as)?.args?.as || null, unmapped: k === '(none)', ...(claimedOf(k) ? { claimed: claimedOf(k) } : {}) }
    })
  }
  const labelOf = (r) => live.find(c => c.ref === r)?.label || null
  const res = checkSteps(steps, { message, live, sel, subject: ctx.subjectAt ?? null, pickedRefs: ctx.pickedRefs || [], disposition: ctx.disposition || 'apply', instant: !!ctx.instant, labelOf },
    // (AUDIT F2) T3 — a plan writing 2+ charts its steps cannot place (no model items, or items ledger_check rejected) — is ENFORCED
    // on an `on` row (a card; an instant reading declines); a shadow row only counts it (S5)
    { writtenOf: (o) => writtenOn(host, o), recheck: ctx.recheck || null, enforceT3: row?.mode === 'on' })
  const targets = [...res.grounded].filter(([k]) => byId.has(k)).map(([k, v]) => [k, v])
  const derivedOut = derived ? derived.map((s, i) => ({ span: s.span, ops: s.ops, targets: res.grounded.get(`d${i + 1}`) || [] })) : null
  return { verdict: res.verdict, hits: res.hits, targets, derived: derivedOut, uncoveredWrite, judged: steps.length > 0, failed: !!res.failed,
    reader: Array.isArray(reader) ? 'used' : reader }
}

registerTargets({ check: checkRowTargets })
// (criterion F) the accounting's one-clause test, registered here so accountingRun.js never imports stepTargets (census setup)
registerClauseCount((w) => segmentSpans(w).length)
