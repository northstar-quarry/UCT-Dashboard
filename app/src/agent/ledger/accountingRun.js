// ── M1 PR3: THE ACCOUNTING HOOKS' LOGIC (what useAgent.js calls at its PR3 hook lines; one call per line) ─────────────────
//
// Built on PR1's extension points (C:/w/M1-HOOKS.md rev 2): registerAccounting({ canRun, accounting, remainder }), the
// settled content-free peekRow(), assign(step, kind) with the reserved ACCOUNTING_KINDS, one seeded step per follow-up
// (H12) and per not-done line (H23). Every function takes the turn's Ledger (L()) and does nothing when it is the NOOP
// (mode off): nothing is assigned, nothing labelled, no item returned — with the flag off the panel is master, byte for byte.
//
//   dependencyStop(L, step, ctx)  the dependency stop: true when the step must not run (under `on`; shadow only notes it)
//   markStep(L, step, kind)       an outcome the accounting decides (step-noop / step-refused / step-waits-card)
//   droppedStep(L, op, …)         a deferred step the pre-check dropped → its own refused step
//   accountingItem(L, words)      the ONE accounting item (M1-D12) to push under `on`; shadow keeps it for the report only
//   aggregateSaid(L)              false under `on`: the block replaces the loops' aggregate sentences ("All N steps done" …)
// What a step is SAID with when it has no span (a follow-up, a not-done line, a dropped step) and UCT's own reason it was
// not done are kept HERE, beside the row (by row id, in this browser's memory only) — never in the row: it stays text-free.

import { registerAccounting, peekRow, _wordsOf } from './ledger.js'
import { canRun as canRunRow, accountingBlock } from './accounting.js'
import { accountingView } from './accountingView.js'

// ── this module's side table: row id → { labels, reasons, deps, remainder, shadow } (the last few rows only) ──
const SIDE = new Map()
const SIDE_KEEP = 20
function sideOf(id) {
  if (!id) return null
  let s = SIDE.get(id)
  if (!s) {
    s = { labels: new Map(), reasons: new Map(), deps: new Map(), remainder: [], shadow: [], dropped: false, view: null }
    SIDE.set(id, s)
    while (SIDE.size > SIDE_KEEP) SIDE.delete(SIDE.keys().next().value)
  }
  return s
}
const rowIdOf = (L) => { try { return L?.rowId?.() ?? null } catch { return null } }
const live = (L) => !!L && L.mode !== 'off' && !!rowIdOf(L)
/** Under `on` (the flag's enforce mode), PR3 acts: the block is said, a dependency stop skips its step. */
export const enforcing = (L) => live(L) && L.mode === 'on'
/** For the shadow report and tests: what this module knows about a row (never exported off the browser). */
export const accountingSide = (id) => SIDE.get(id) || null
export const _clearAccountingSide = () => SIDE.clear()

// the row as the accounting reads it: PR1's settled export plus this module's declared dependencies
function withSide(row) {
  const s = row && SIDE.get(row.id)
  if (!s || !s.deps.size) return row
  return { ...row, steps: row.steps.map(st => (s.deps.has(st.id) ? { ...st, depends_on: [...(st.depends_on || []), ...s.deps.get(st.id)] } : st)) }
}

export function labelSteps(L, ids, labels) {
  if (!live(L) || !ids) return
  const s = sideOf(rowIdOf(L))
  ;(Array.isArray(ids) ? ids : [ids]).forEach((id, i) => { const l = Array.isArray(labels) ? labels[i] : labels; if (id && l) s.labels.set(id, String(l)) })
}
/** UCT's own reason a step was not done (the sentence a loop's stop said, which the block replaces under `on`). */
export function reasonStep(L, step, why) {
  if (!live(L) || !step || !why) return
  sideOf(rowIdOf(L)).reasons.set(step, String(why))
}

/**
 * THE DEPENDENCY STOP for one follow-up (H12) or loop step (H14). A follow-up's producer is any EARLIER follow-up of the same
 * request on the same chart that adds to it or creates it (design §1.4 DepRef sources: a creates-alias target, a
 * sequential step on a chart an earlier step grows). Two sibling follow-ups on different charts never depend on each
 * other — one refused never stops the other (master's `continue`). → true when the step must not run: under `on` its
 * outcome is assigned (refused/dependency) and the caller skips it; under shadow the would-be stop is only noted.
 */
export function dependencyStop(L, step, { op = null, earlier = [], producesFor = () => false, sameTarget = (a, b) => String(a?.target) === String(b?.target) } = {}) {
  if (!live(L) || !step) return false
  const s = sideOf(rowIdOf(L))
  if (op) {
    const deps = earlier.filter(e => e?.step && e.step !== step && e.op && producesFor(e.op) && sameTarget(e.op, op)).map(e => ({ step: e.step, field: 'done' }))
    if (deps.length) s.deps.set(step, deps)
  }
  const r = L.canRun(step)
  if (!r || r.ok) return false
  if (!enforcing(L)) { s.shadow.push({ would: 'dependency-stop', step, dep: r.because?.dep ?? null }); return false }
  L.assign(step, 'dependency-stopped')
  return true
}

/** An outcome the accounting decides for a step that recorded nothing of its own (ACCOUNTING_KINDS). */
export function markStep(L, step, kind) { if (live(L) && step) L.assign(step, kind) }

/** A deferred step the pre-check dropped before anything ran ("I'll do the rest, but not this part: …") → its own refused
 *  step, said with UCT's own reason, entered so the `partial` record lands on it. → a token for droppedStepDone.
 *  (PR1's seed() replaces the automatic whole-message step while nothing was said on it — it is seeded again beside the
 *  dropped one, so the rest of the request still has its own step.) */
export function droppedStep(L, op, { label = null, reason = null } = {}) {
  if (!live(L)) return null
  const at = L.current()
  const before = peekRow()
  const autoOnly = before?.steps?.length === 1 && before.steps[0].spanSource === 'whole' && !before.steps[0].outcome
  const seeds = [...(autoOnly ? [{ kind: 'write', span: null, spanSource: 'whole' }] : []), { kind: 'write', span: null, spanSource: 'derived', actions: [op?.action].filter(Boolean) }]
  const ids = L.seed(seeds) || []
  const id = ids[ids.length - 1] || null
  if (!id) return null
  const whole = autoOnly ? ids[0] : (before?.steps || []).find(st => st.spanSource === 'whole')?.id || null
  L.assign(id, 'step-refused')
  labelSteps(L, id, label)
  reasonStep(L, id, reason)
  sideOf(rowIdOf(L)).dropped = true
  L.enter(id)
  return { id, whole, at }
}
/** After the dropped step's record: the rest of the request is again what later records land on. */
export function droppedStepDone(L, tok) {
  if (!live(L) || !tok) return
  if (tok.whole) L.enter(tok.whole)
  L.enter(tok.at ?? null)
}

// ── THE REMAINDER OF A MODEL PLAN WITH NO ITEMS (registered: H21 L().remainder(ctx)) ──
/**
 * Design M1-D7 source 5, §1.4 part (c); S3: report-only. The typed words are cut at compound.js's own clause separators
 * (ctx.sep = CLAUSE_SEP); each clause is READ by the panel's own step reader (ctx.read, no execution). A clause the reader
 * reads as ops whose actions NO op of the model's plan carries is named "Not acted on". A clause the reader cannot read is
 * never named (unknown is not reported); a one-clause message gives nothing. Nothing here gates, skips, reorders or
 * changes the plan. → the spans (kept beside the row).
 */
export function remainderSpans(words, { ops = [], read, sep } = {}) {
  if (typeof words !== 'string' || !words || typeof read !== 'function' || !sep || !ops?.length) return []
  const planned = new Set(ops.map(o => o?.action).filter(Boolean))
  const parts = words.split(new RegExp(sep.source, sep.flags.includes('g') ? sep.flags : `${sep.flags}g`))
  const segs = []
  let at = 0
  for (let i = 0; i < parts.length; i++) {
    const t = parts[i] || ''
    if (i % 2 === 0 && t.trim()) segs.push({ start: at + (t.length - t.trimStart().length), end: at + t.trimEnd().length, text: t.trim() })
    at += t.length
  }
  if (segs.length < 2) return []
  const out = []
  for (const sg of segs) {
    let r = null
    try { r = read(sg.text) } catch { r = null }
    if (!r || r.noop || r.say || !r.ops?.length) continue
    if (!r.ops.some(o => planned.has(o?.action))) out.push({ start: sg.start, end: sg.end })
  }
  return out
}

// ── the words a step is said with ──
const FIRST_PART = 'the first part of your request (above)'
const REST_PART = 'the rest of your request (above)'
function labelsFor(row, side) {
  const labels = new Map(side?.labels || [])
  const whole = row.steps.find(st => st.spanSource === 'whole')
  // the whole-message step is no longer the whole request once parts are split off it: never said with words that were not
  // acted on (a remainder) or that another step speaks for (a follow-up, a not-done line, a dropped step)
  if (whole && !labels.has(whole.id)) {
    if (side?.remainder?.length || side?.dropped) labels.set(whole.id, REST_PART)
    else if (row.steps.some(st => st.spanSource === 'derived')) labels.set(whole.id, FIRST_PART)
  }
  return labels
}

/**
 * M1-D12: the ONE accounting item, at the outermost entry only (H3, H24). `words` = the typed message (the browser holds it;
 * the row does not). Under `on` → the item to push; under shadow → null (the block is kept beside the row for the shadow
 * report); off → null.
 */
export function accountingItem(L, words = null) {
  if (!live(L)) return null
  const row0 = peekRow()
  if (!row0) return null
  const side = sideOf(row0.id)
  const row = withSide({ ...row0, remainder: [...(row0.remainder || []), ...side.remainder] })
  const w = typeof words === 'string' ? words : (_wordsOf(row0.id) ?? undefined)
  const block = accountingBlock(row, w)
  if (!block) { side.view = { shown: false }; return null }
  const view = accountingView(block, w ?? null, row, labelsFor(row, side), side.reasons)
  side.view = { shown: true, final: block.final, counts: block.counts, templates: block.lines.map(l => l.template), remainder: block.remainder.length }
  if (!enforcing(L)) return null
  return { role: 'accounting', text: view.text, summary: view.summary, lines: view.lines }
}

/** Under `on`, the accounting block replaces the loops' aggregate sentences; off and shadow, they are said as on master. */
export const aggregateSaid = (L) => !enforcing(L)

// ── registration with PR1's ledger (rev 2 extension points) ──
registerAccounting({
  canRun: (row, step) => canRunRow(withSide(row), step),
  accounting: (row) => { const s = SIDE.get(row?.id); return accountingBlock(withSide({ ...row, remainder: [...(row?.remainder || []), ...(s?.remainder || [])] })) },
  remainder: (row, ctx, words) => {
    const spans = remainderSpans(words, ctx || {})
    if (spans.length && row?.id) sideOf(row.id).remainder.push(...spans)
    return spans
  },
})
