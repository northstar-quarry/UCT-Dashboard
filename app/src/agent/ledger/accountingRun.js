// ── M1 PR3: THE ACCOUNTING HOOKS' LOGIC (what useAgent.js calls at its PR3 hook lines; one call per line) ─────────────────
//
// Built on PR1's extension points (C:/w/M1-HOOKS.md rev 2): registerAccounting({ canRun, accounting, remainder }), the
// settled content-free peekRow(), assign(step, kind) with the reserved ACCOUNTING_KINDS, one seeded step per follow-up
// (H12) and per not-done line (H23). Every function takes the turn's Ledger (L()) and does nothing when it is the NOOP
// (mode off): nothing is assigned, nothing labelled, no item returned — with the flag off the panel is master, byte for byte.
//
// S1 (PR1's hook census): useAgent.js touches the ledger only as `L().<method>(…)` statements / const initializers, so the
// hook lines are `const dep = L().canRun(id)` and `const acc = L().accounting()`; the logic is in the callbacks registered
// below. The helpers here never take the ledger as an argument — they find the open row themselves:
//   followUpDeps(ids, ops, ctx)   declares which follow-up depends on which (read by the registered canRun)
//   canRun (registered)           the dependency stop: { ok:false } only under `on` (its outcome assigned); shadow notes it
//   accounting (registered)       the block + { item }: the ONE accounting item (M1-D12) to push under `on`
//   remainder (registered)        the derived "Not acted on" spans of a model plan with no items (report-only)
//   droppedStep(op, …)            a deferred step the pre-check dropped → its own refused step
//   labelSteps / reasonStep       how a step without a span is said; UCT's own reason it was not done
//   aggregateSaid()               false under `on`: the block replaces the loops' aggregate sentences ("All N steps done" …)
// What a step is SAID with when it has no span (a follow-up, a not-done line, a dropped step) and UCT's own reason it was
// not done are kept HERE, beside the row (by row id, in this browser's memory only) — never in the row: it stays text-free.

import { registerAccounting, peekRow, ledgerFor, _wordsOf } from './ledger.js'
import { currentTurnId } from '../trace'
import { canRun as canRunRow, accountingBlock } from './accounting.js'
import { accountingView } from './accountingView.js'

// ── this module's side table: row id → { labels, reasons, deps, remainder, shadow } (the last few rows only) ──
const SIDE = new Map()
const SIDE_KEEP = 200
function sideOf(id) {
  if (!id) return null
  let s = SIDE.get(id)
  if (!s) {
    s = { labels: new Map(), reasons: new Map(), deps: new Map(), parents: new Map(), remainder: [], shadow: [], dropped: false, view: null }
    SIDE.set(id, s)
    while (SIDE.size > SIDE_KEEP) SIDE.delete(SIDE.keys().next().value)
  }
  return s
}
const ledgerNow = () => ledgerFor(currentTurnId())
const openRow = () => { try { return peekRow() } catch { return null } }
const rowIdNow = () => openRow()?.id ?? null
/** Under `on` (the row's mode, decided once at open), PR3 acts: the block is said, a dependency stop skips its step. */
const enforcingRow = (row) => !!row && row.mode === 'on'
/** For the shadow report and tests: what this module knows about a row (never exported off the browser). */
export const accountingSide = (id) => SIDE.get(id) || null
export const _clearAccountingSide = () => SIDE.clear()

// the row as the accounting reads it: PR1's settled export plus this module's declared dependencies
function withSide(row) {
  const s = row && SIDE.get(row.id)
  if (!s || (!s.deps.size && !s.parents.size)) return row
  return { ...row, steps: row.steps.map(st => ({
    ...st,
    ...(s.deps.has(st.id) ? { depends_on: [...(st.depends_on || []), ...s.deps.get(st.id)] } : {}),
    ...(s.parents.has(st.id) && !st.parent ? { parent: s.parents.get(st.id) } : {}),
  })) }
}

export function labelSteps(ids, labels) {
  const id0 = ids ? rowIdNow() : null
  if (!id0) return
  const s = sideOf(id0)
  ;(Array.isArray(ids) ? ids : [ids]).forEach((id, i) => { const l = Array.isArray(labels) ? labels[i] : labels; if (id && l) s.labels.set(id, String(l)) })
}
/** UCT's own reason a step was not done (the sentence a loop's stop said, which the block replaces under `on`). */
export function reasonStep(step, why) {
  const id0 = step && why ? rowIdNow() : null
  if (id0) sideOf(id0).reasons.set(step, String(why))
}

/**
 * WHICH FOLLOW-UP DEPENDS ON WHICH (H12). A follow-up's producer is any EARLIER follow-up of the same request on the same
 * chart that adds to it or creates it (design §1.4 DepRef sources: a creates-alias target, a sequential step on a chart an
 * earlier step grows). Two sibling follow-ups on different charts never depend on each other — one refused never stops
 * the other (master's `continue`). Declared beside the row; the registered canRun reads it.
 */
export function followUpDeps(ids, ops, { parent = null, producesFor = () => false, sameTarget = (a, b) => String(a?.target) === String(b?.target) } = {}) {
  const id0 = Array.isArray(ids) && ids.length ? rowIdNow() : null
  if (!id0) return
  const s = sideOf(id0)
  // follow-ups of a step that has its own words (one of runCompound's clauses) are PARTS of it (accounting.folded)
  const p0 = Array.isArray(parent) ? parent[0] : parent
  if (p0) for (const id of ids) if (id && id !== p0) s.parents.set(id, p0)
  ;(ops || []).forEach((op, i) => {
    const deps = []
    for (let j = 0; j < i; j++) if (ids[j] && producesFor(ops[j]) && sameTarget(ops[j], op)) deps.push({ step: ids[j], field: 'done' })
    if (ids[i] && deps.length) s.deps.set(ids[i], deps)
  })
}

/** THE DEPENDENCY STOP (registered canRun; H11/H12/H14 `const dep = L().canRun(id)`). → { ok:false, because } only under
 *  `on` — the step's outcome is assigned (refused/dependency) and the caller skips it; under shadow the would-be stop is
 *  noted beside the row and null comes back (the step runs exactly as master); a step free to run → null. */
function canRunNow(row, step) {
  if (!row || !step) return null
  const r = canRunRow(withSide(row), step)
  if (!r || r.ok) return null
  const s = sideOf(row.id)
  if (!enforcingRow(row)) { s.shadow.push({ would: 'dependency-stop', step, dep: r.because?.dep ?? null }); return null }
  ledgerNow().assign(step, 'dependency-stopped')
  return r
}

/** A deferred step the pre-check dropped before anything ran ("I'll do the rest, but not this part: …") → its own refused
 *  step, said with UCT's own reason, entered so the `partial` record lands on it. → a token for droppedStepDone.
 *  (PR1's seed() replaces the automatic whole-message step while nothing was said on it — it is seeded again beside the
 *  dropped one, so the rest of the request still has its own step.) */
export function droppedStep(op, { label = null, reason = null } = {}) {
  const before = openRow()
  if (!before) return null
  const L = ledgerNow()
  const at = L.current()
  const autoOnly = before?.steps?.length === 1 && before.steps[0].spanSource === 'whole' && !before.steps[0].outcome
  const seeds = [...(autoOnly ? [{ kind: 'write', span: null, spanSource: 'whole' }] : []), { kind: 'write', span: null, spanSource: 'derived', actions: [op?.action].filter(Boolean) }]
  const ids = L.seed(seeds) || []
  const id = ids[ids.length - 1] || null
  if (!id) return null
  const whole = autoOnly ? ids[0] : (before?.steps || []).find(st => st.spanSource === 'whole')?.id || null
  L.assign(id, 'step-refused')
  labelSteps(id, label)
  reasonStep(id, reason)
  sideOf(before.id).dropped = true
  L.enter(id)
  return { id, whole, at }
}
/** After the dropped step's record: the rest of the request is again what later records land on. */
export function droppedStepDone(tok) {
  if (!tok || !openRow()) return
  const L = ledgerNow()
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
  // S3 (0 false "Not acted on" lines on ideal plans — measured on the capabilityRegression corpus): a model plan often
  // carries several clauses in ONE op (a grid with its timeframe, one column op that shows one and hides another), so an
  // action missing from the plan proves nothing by itself. A clause is named only when the plan clearly speaks the
  // readers' own vocabulary and left exactly it out:
  //   (a) every clause reads on its own (a clause no reader takes: nothing can be said about any of them);
  //   (b) the plan carries none of that clause's actions;
  //   (c) the plan carries EVERY other clause.
  // A clause is carried by the plan when the plan has one of its reading's actions, OR every value its reading sets (a
  // ticker, a timeframe, a column) is among the plan ops' arguments — a composite op carries the clause in its args.
  const leaves = (v, out) => {
    if (v == null) return out
    if (typeof v === 'string' || typeof v === 'number') { const s = String(v).trim().toLowerCase(); if (s) out.add(s); return out }
    if (Array.isArray(v)) { for (const x of v) leaves(x, out); return out }
    if (typeof v === 'object') for (const x of Object.values(v)) leaves(x, out)
    return out
  }
  const planValues = new Set()
  for (const o of ops) leaves(o?.args, planValues)
  const reads = segs.map(sg => { let r = null; try { r = read(sg.text) } catch { r = null }; return r && !r.noop && !r.say && r.ops?.length ? r.ops : null })
  if (reads.some(r => !r)) return []
  const covered = reads.map(rops => rops.some(o => planned.has(o?.action)) || (() => { const vs = [...leaves(rops.map(o => o?.args), new Set())]; return vs.length > 0 && vs.every(v => planValues.has(v)) })())
  const out = []
  segs.forEach((sg, i) => { if (!covered[i] && covered.every((c, j) => j === i || c)) out.push({ start: sg.start, end: sg.end }) })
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
 * M1-D12: THE ACCOUNTING BLOCK (registered accounting; H3/H24 `const acc = L().accounting()`, outermost entry only).
 * → the block, plus `item` — the ONE accounting item to push — only under `on`; under shadow the block is kept beside the
 * row for the shadow report and no item comes back. The member's words come from the row's own in-browser text
 * (_wordsOf): never from the exported row, which holds none.
 */
function accountingNow(row0) {
  if (!row0) return null
  const side = sideOf(row0.id)
  const row = withSide({ ...row0, remainder: [...(row0.remainder || []), ...side.remainder] })
  const w = _wordsOf(row0.id) ?? undefined
  const block = accountingBlock(row, w)
  if (!block) { side.view = { shown: false }; return null }
  const view = accountingView(block, w ?? null, row, labelsFor(row, side), side.reasons)
  side.view = { shown: true, final: block.final, counts: block.counts, templates: block.lines.map(l => l.template), remainder: block.remainder.length, text: view.text }
  if (!enforcingRow(row0)) return block
  return { ...block, item: { role: 'accounting', text: view.text, summary: view.summary, lines: view.lines } }
}

/** Under `on`, the accounting block replaces the loops' aggregate sentences; off and shadow, they are said as on master. */
export const aggregateSaid = () => !enforcingRow(openRow())

// ── registration with PR1's ledger (rev 2 extension points) ──
registerAccounting({
  canRun: canRunNow,
  accounting: accountingNow,
  remainder: (row, ctx, words) => {
    const spans = remainderSpans(words, ctx || {})
    if (spans.length && row?.id) sideOf(row.id).remainder.push(...spans)
    return spans
  },
})
