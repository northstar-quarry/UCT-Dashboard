// ── M1 PR3: THE ACCOUNTING HOOKS' LOGIC (what useAgent.js calls at its PR3 hook lines; one call per line) ─────────────────
//
// Every function takes the turn's Ledger (ledgerFor(turnId)) and does nothing when it is the NOOP (mode off): no step is
// seeded, nothing is labelled, no item is returned — so with the flag off the panel is master, byte for byte.
//   followUpStep(L, op, ctx)    one deferred step of a request → its own ledger step, depending on what produced it
//   dependencyStop(L, step)     the dependency stop: { stop: DepStop } when it must not run; under shadow, recorded only
//   stoppedSteps(L, n)          the steps a loop never started (the loop's own stop) — accounted, never silent
//   notDoneSteps(L, lines)      the fixed "Not done: …" lines (notDone.js, NL-1 repair) → one unsupported step each
//   accountingItem(L)           the ONE accounting item (M1-D12) to push under `on`; under shadow, kept on the row only
//   aggregateSaid(L)            false under `on`: the block replaces the loops' aggregate sentences ("All N steps done" …)
// Labels (the words a step without a span is said with) are kept beside the row in a WeakMap, never in the row itself:
// the row stays text-free (M1-D5).

import { stopForDependency } from './accounting.js'
import { accountingView } from './accountingView.js'

const LABELS = new WeakMap()                    // row → Map(stepId → label)
const REASONS = new WeakMap()                   // row → Map(stepId → UCT's own reason it was not done)
const live = (L) => !!L && L.mode !== 'off' && typeof L.row === 'function' && !!L.row()
const labelsOf = (row) => { let m = LABELS.get(row); if (!m) { m = new Map(); LABELS.set(row, m) }; return m }

export function labelStep(L, step, label) {
  if (!live(L) || !step || !label) return
  labelsOf(L.row()).set(step, String(label))
}
/** UCT's own reason a step was not done (the sentence a loop's stop said, which the block replaces under `on`). */
export function reasonStep(L, step, why) {
  if (!live(L) || !step || !why) return
  const row = L.row()
  let m = REASONS.get(row)
  if (!m) { m = new Map(); REASONS.set(row, m) }
  m.set(step, String(why))
}
const FIRST_PART = 'the first part of your request (above)'

/**
 * A follow-up (a deferred op that runs after the request's first execution) → its step id. Its producer is the step the
 * first execution ran as (`parent`), and any EARLIER follow-up on the same target that adds to it or creates it (design
 * §1.4 DepRef sources: a creates-alias target, a sequential step on a chart an earlier step grows). Two sibling follow-ups
 * on different targets never depend on each other — one being refused never stops the other (master's `continue`).
 */
export function followUpStep(L, op, { parent = null, earlier = [], producesFor = () => false, sameTarget = (a, b) => String(a?.target) === String(b?.target), label = null } = {}) {
  if (!live(L)) return null
  const tagged = L.stepOf(op)
  const row = L.row()
  // the step that produced the follow-ups is no longer the whole request once its parts are split off: said as the first part
  const ps = parent ? row.steps.find(s => s.id === parent) : null
  if (ps?.spanSource === 'whole' && !labelsOf(row).has(parent)) labelStep(L, parent, FIRST_PART)
  const deps = []
  if (parent) deps.push({ step: parent, field: 'done' })
  for (const e of earlier) if (e?.step && e.op && producesFor(e.op) && sameTarget(e.op, op)) deps.push({ step: e.step, field: 'done' })
  if (tagged && row.steps.some(s => s.id === tagged && s.spanSource !== 'whole')) {
    const s = row.steps.find(x => x.id === tagged)
    s.depends_on = [...(s.depends_on || []), ...deps.filter(d => d.step !== tagged)]
    return tagged
  }
  const [id] = L.seed([{ kind: 'write', span: null, spanSource: 'derived', actions: [op?.action].filter(Boolean), depends_on: deps }])
  if (label) labelStep(L, id, label)
  return id
}

/** The dependency stop for one step. → null (runs) | { stop } (must not run: under `on` the caller skips it; under shadow the
 *  would-be stop is only noted on the row and the step runs exactly as master). */
export function dependencyStop(L, step) {
  if (!live(L) || !step) return null
  const r = L.canRun(step)
  if (!r || r.ok) return null
  const row = L.row()
  const s = row.steps.find(x => x.id === step)
  if (!L.on) { row.shadow = [...(row.shadow || []), { would: 'dependency-stop', step, dep: r.because.dep }]; return null }
  stopForDependency(s, r.because)
  return { stop: r.because }
}

/** A loop stopped: the `n` steps after it that were never started each get their own step (refused/stopped). */
export function stoppedSteps(L, labels = []) {
  if (!live(L)) return []
  const ids = L.seed(labels.map(() => ({ kind: 'write', span: null, spanSource: 'derived', outcome: { outcome: 'refused', cause: 'stopped', kinds: [] } })))
  ids.forEach((id, i) => labelStep(L, id, labels[i]))
  return ids
}

/** The fixed "Not done: …" sentences → one unsupported step each (the sentence's own part is the step's label). */
const REPAIR_LINE = /^Not done: one part of your request \(/
export function notDoneSteps(L, lines) {
  if (!live(L) || !lines?.length) return []
  // the NL-1 repair's own line (interpreter.repairDroppedLines) → repair-dropped; notDone.js's fixed lines → no-capability
  const ids = L.seed(lines.map(t => ({ kind: 'write', span: null, spanSource: 'derived', outcome: { outcome: 'unsupported', cause: REPAIR_LINE.test(String(t || '')) ? 'repair-dropped' : 'no-capability', kinds: [] } })))
  ids.forEach((id, i) => {
    const t = String(lines[i] || '')
    const part = /^Not done: one part of your request \(([^)]+)\)/.exec(t)?.[1] || /^Not done: (I can[’']t [^—.]+)/.exec(t)?.[1] || null
    labelStep(L, id, part)
  })
  return ids
}

/** The steps the request said nothing about at all are labelled from their ops, when the caller knows them. */
export function stepLabels(L) { return live(L) ? labelsOf(L.row()) : new Map() }

/** M1-D12: the ONE accounting item. Under `on` → the item to push; under shadow → null (the block is kept on the row for
 *  the shadow report); off → null. */
export function accountingItem(L) {
  if (!live(L)) return null
  const block = L.accounting()
  const row = L.row()
  if (!block) { row.accounting = null; return null }
  const view = accountingView(block, L.text(), row, labelsOf(row), REASONS.get(row) || null)
  row.accounting = { final: block.final, counts: block.counts, templates: block.lines.map(l => l.template), remainder: block.remainder.length }
  if (!L.on) return null
  return { role: 'accounting', text: view.text, summary: view.summary, lines: view.lines }
}

/** Under `on`, the accounting block replaces the loops' aggregate sentences; off and shadow, they are said as on master. */
export const aggregateSaid = (L) => !(live(L) && L.on)

/** A multi-step request's own steps (runCompound's clauses, the split loop's parts) replace the whole-message default
 *  step. `parts` = [{ text?, label? }]: a part's span is found in the typed message in order (its own words), else it
 *  is said by its label. → step ids, in order. */
export function compoundSteps(L, parts) {
  if (!live(L) || !parts?.length) return []
  // nested (a split inside one of runCompound's steps): its parts are that step's — never a second set of steps
  if (L.current()) return parts.map(() => L.current())
  const typed = L.text() || ''
  let from = 0
  const seeds = parts.map(p => {
    const t = String(p?.text || '').trim()
    const at = t ? typed.indexOf(t, from) : -1
    if (at < 0) return { kind: 'write', span: null, spanSource: 'derived' }
    from = at + t.length
    return { kind: 'write', span: { start: at, end: at + t.length }, spanSource: 'compound' }
  })
  const ids = typeof L.reseed === 'function' ? L.reseed(seeds) : L.seed(seeds)
  ids.forEach((id, i) => { if (parts[i]?.label) labelStep(L, id, parts[i].label) })
  return ids
}

/** The step a nested execute() runs for (its records are attributed to it). → the step it replaces (for leaveStep). */
export function enterStep(L, step) { return live(L) && step && typeof L.enter === 'function' ? L.enter(step) : null }
export function leaveStep(L, prev) { if (live(L) && typeof L.leave === 'function') L.leave(prev) }
/** The step the request's first execution ran as: the loop's current step, else the row's first step. */
export function parentStep(L) { return live(L) ? (L.current() || L.row().steps[0]?.id || null) : null }

/** A reading taken back (runCompound's fallBack: the message goes on to the model) — its steps go, the whole-message step
 *  is the request's again. */
export function wholeAgain(L) {
  if (!live(L)) return
  if (typeof L.leave === 'function') L.leave(null)
  const typed = L.text()
  if (typeof L.reseed === 'function') L.reseed([{ kind: 'write', span: typed == null ? null : { start: 0, end: typed.length }, spanSource: typed == null ? 'click' : 'whole' }])
  const row = L.row()
  row.steps = row.steps.filter(s => s.spanSource === 'whole' || s.spanSource === 'click' || s.outcome?.kinds?.length)
}

/** A step that ended with no record of its own (a step with nothing to change) is given its outcome directly. */
export function markStep(L, step, outcome, cause) {
  if (!live(L) || !step) return
  const s = L.row().steps.find(x => x.id === step)
  if (s && !s.outcome?.kinds?.length) { s.outcome = { outcome, cause, kinds: [] }; s.status = outcome === 'asked' ? 'waiting' : 'terminal' }
}

/** Steps that wait on a card a step before them opened (they run when it is approved): asked/card, never "not acted on". */
export function waitingSteps(L, ids) { for (const id of ids || []) markStep(L, id, 'asked', 'card') }

/**
 * THE REMAINDER OF A MODEL PLAN WITH NO ITEMS (design M1-D7 source 5, §1.4 part (c); S3: report-only). The typed message is
 * cut at compound.js's own clause separators; each clause is READ by the panel's own step reader (`read`, no execution).
 * A clause the reader reads as ops whose actions NO op of the model's plan carries is named "Not acted on". A clause the
 * reader cannot read is never named (unknown is not reported), and a one-clause message gives nothing (the whole step).
 * Nothing here gates, skips, reorders or changes the plan. → the spans added (row.remainder).
 */
export function derivedRemainder(L, { ops = [], read, sep } = {}) {
  if (!live(L) || typeof read !== 'function' || !sep || !ops?.length) return []
  const typed = L.text()
  if (!typed) return []
  const planned = new Set(ops.map(o => o?.action).filter(Boolean))
  const parts = typed.split(new RegExp(sep.source, sep.flags.includes('g') ? sep.flags : `${sep.flags}g`))
  const segs = []
  let at = 0
  for (let i = 0; i < parts.length; i++) {
    const t = parts[i] || ''
    if (i % 2 === 0 && t.trim()) segs.push({ text: t.trim(), start: at + (t.length - t.trimStart().length), end: at + t.trimEnd().length })
    at += t.length
  }
  if (segs.length < 2) return []
  const out = []
  for (const s of segs) {
    let r = null
    try { r = read(s.text) } catch { r = null }
    if (!r || r.noop || r.say || !r.ops?.length) continue
    if (!r.ops.some(o => planned.has(o?.action))) out.push({ start: s.start, end: s.end })
  }
  const row = L.row()
  row.remainder = [...(row.remainder || []), ...out]
  return out
}
