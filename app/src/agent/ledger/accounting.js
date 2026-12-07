// ── M1 PR3: COMPLETE TASK ACCOUNTING (design §1.4, criterion D) ─────────────────────────────────────────────────────────
//
// Pure functions over ONE ledger row (ledger/types.js). Every step of a request ends as exactly one of four outcomes —
// done, asked, refused, unsupported — each with its cause, and the accounting block says which, step by step, in fixed
// templates (ledger/accountingView.js). Nothing here runs an op, reads the board or calls the network.
//
//   settle(kinds)           the record() kinds attributed to a step → its outcome (OUTCOME_MAP, worst wins)
//   isDone(step)            done AND saved (S2: "on screen, NOT saved" is never done, in any metric or gate)
//   canRun(row, stepId)     the DEPENDENCY STOP: a step whose producer did not finish done (or found nothing) never runs
//   finalize(row)           every step terminal: a step nothing was ever said about is accounted, never silent
//   accountingBlock(row)    the block the member sees (M1-D12: only when ≥2 steps, a step not done, or a remainder)
//   remainderOf(row)        the typed words no step span covers, minus the frozen filler list (S3: report-only)
//   dataStepOutcome(res)    a DataProvider read → its outcome (the boundary types of §1.6; no provider lives here)
//
// M1-D9: nothing here ever makes MORE run than master. canRun only ever says no; the remainder only ever reports.

import { OUTCOME_MAP } from './outcomes.js'
import { FILLER_WORDS } from './fillerWords.js'

const OUTCOMES = ['done', 'asked', 'refused', 'unsupported']
// the worse outcome wins when one step recorded several kinds ("applied" for one op, "refused" for another)
const RANK = { done: 1, asked: 2, unsupported: 3, refused: 4 }
// a change that is ON SCREEN but not saved (OUTCOME_MAP: done/applied) — saved:false (M1-D8, S2)
const UNSAVED = new Set(['applied-unsaved'])
// the loops' own "I stopped there" kinds: they speak for the steps NOT started, never for the step that ran
const STOP_KINDS = new Set(['compound-stopped', 'split-stopped', 'followups-stopped'])
// row-level kinds that never settle the step they were recorded under: "not-done" (notDone.js, the NL-1 repair) speaks
// for the parts it names, each its own unsupported step (accountingRun.notDoneSteps); "partial" (a deferred step the
// pre-check dropped — "I'll do the rest, but not this part") speaks for that one step (accountingRun.droppedStep)
const ROW_KINDS = new Set(['not-done', 'partial'])
const DONE_CAUSES = new Set(['applied', 'noop', 'answered', 'undone', 'undeclared'])

/** The record() kinds of ONE step → { outcome, cause, saved?, kinds } | null (no mapped kind). Worst outcome wins; on a
 *  tie the first kind recorded names the cause. A kind with no OUTCOME_MAP entry is kept in `unmapped` (the kind census
 *  fails on it; here it is never guessed into an outcome). */
export function settle(kinds, map = OUTCOME_MAP) {
  const ks = (kinds || []).filter(k => typeof k === 'string' && !STOP_KINDS.has(k) && !ROW_KINDS.has(k))
  let best = null
  const unmapped = []
  for (const k of ks) {
    const m = map[k]
    if (!m) { unmapped.push(k); continue }
    if (!best || RANK[m.outcome] > RANK[best.outcome]) best = { outcome: m.outcome, cause: m.cause }
  }
  if (!best) return null
  const out = { outcome: best.outcome, cause: best.cause, kinds: ks }
  if (best.outcome === 'done' && ks.some(k => UNSAVED.has(k))) out.saved = false
  if (unmapped.length) out.unmapped = unmapped
  return out
}

/** S2: done means done AND saved — a change on screen but NOT saved is never done (the dependency stop, the counts and
 *  the summary all read this one function). */
export function isDone(step) {
  const o = outcomeOf(step)
  return !!o && o.outcome === 'done' && DONE_CAUSES.has(o.cause) && o.saved !== false && step.saved !== false
}
/** A step's outcome as it stands now: the one it was given, else what its kinds so far settle to (a step still running
 *  has only kinds — the dependency stop reads the producer mid-row, before the row is finalized). */
export function outcomeOf(step) {
  const o = step?.outcome
  if (o?.outcome) return o
  return settle(o?.kinds || [])
}
// (PR1 keeps it on the step, `step.saved`; a settled outcome may carry it too — either one means NOT saved)
const isUnsaved = (step) => outcomeOf(step)?.outcome === 'done' && (step.saved === false || outcomeOf(step).saved === false)

const stepById = (row, id) => (row?.steps || []).find(s => s.id === id) || null

/**
 * THE DEPENDENCY STOP (design §1.4 canRun). → { ok: true } | { ok: false, because: DepStop }.
 * A step runs only when every step it depends on ended done (and saved); a result it consumes must hold rows. A dependency
 * the row does not hold, or one not settled yet, is a stop too (never run on a producer nobody accounted for).
 * Steps with no declared dependency are not judged here: the loops keep master's stop-the-rest rule (M1-D9).
 */
export function canRun(row, stepId) {
  const step = stepById(row, stepId)
  if (!step) return { ok: true }
  for (const d of step.depends_on || []) {
    const dep = stepById(row, d?.step)
    if (!dep) return { ok: false, because: { dep: String(d?.step ?? ''), depOutcome: 'refused', depCause: 'stopped' } }
    if (!isDone(dep)) {
      const o = outcomeOf(dep)
      return { ok: false, because: { dep: dep.id, depOutcome: o?.outcome || 'refused', depCause: o?.cause || 'stopped' } }
    }
    // a producer that answered with NOTHING ("top 4" of a scan with no rows): the consumer has nothing to act on
    if (d.field === 'result' && dep.output && Number(dep.output.rowCount) === 0) {
      return { ok: false, because: { dep: dep.id, depOutcome: 'done', depCause: outcomeOf(dep).cause } }
    }
  }
  return { ok: true }
}

/** The step a dependency stop names: refused/dependency, with the producer it needed (said by the template). */
export function stopForDependency(step, because) {
  if (!step) return step
  step.outcome = { outcome: 'refused', cause: 'dependency', kinds: step.outcome?.kinds || [], dep: because.dep }
  step.status = 'terminal'
  return step
}

/**
 * Every step ends terminal with one outcome (criterion D). A step whose kinds settle is given that outcome; one that is
 * waiting on an open card or question stays `waiting` (asked); one nothing was ever recorded for is accounted:
 *   – after one of the loops' stop kinds ("I stopped there") → refused/stopped (not started);
 *   – otherwise → unsupported/not-acted-on (a silent drop made visible — never left out of the reply).
 * Mutates and returns the row (the in-memory ledger row; the caller owns it).
 */
export function finalize(row) {
  if (!row?.steps) return row
  const rowKinds = row.steps.flatMap(s => s.outcome?.kinds || [])
  const stopped = rowKinds.some(k => STOP_KINDS.has(k)) || Object.keys(row.census?.records || {}).some(k => STOP_KINDS.has(k))
  for (const s of row.steps) {
    if (s.outcome?.cause === 'dependency') { s.status = 'terminal'; continue }
    const settled = settle(s.outcome?.kinds || [])
    if (settled) {
      s.outcome = { ...settled, ...(s.outcome?.dep ? { dep: s.outcome.dep } : {}) }
      s.status = settled.outcome === 'asked' ? 'waiting' : 'terminal'
      continue
    }
    if (s.outcome?.outcome && OUTCOMES.includes(s.outcome.outcome)) { s.status = s.outcome.outcome === 'asked' ? 'waiting' : 'terminal'; continue }
    s.outcome = stopped
      ? { outcome: 'refused', cause: 'stopped', kinds: s.outcome?.kinds || [] }
      : { outcome: 'unsupported', cause: 'not-acted-on', kinds: s.outcome?.kinds || [] }
    s.status = 'terminal'
  }
  return row
}

/** S2-correct counts: `done` holds only done-and-saved steps; an unsaved step is counted on its own, never as done. */
export function countsOf(row) {
  const c = { done: 0, asked: 0, refused: 0, unsupported: 0, unsaved: 0 }
  for (const s of row?.steps || []) {
    if (isUnsaved(s)) { c.unsaved += 1; continue }
    // a step with no outcome at all was never acted on: counted as such, exactly as its line says it (never left out)
    const o = outcomeOf(s)?.outcome || 'unsupported'
    if (c[o] != null) c[o] += 1
  }
  return c
}

/** The row's final outcome: the one outcome every step shares, else 'partial'. An unsaved step makes it partial (S2). */
export function finalOf(row) {
  const steps = row?.steps || []
  if (!steps.length) return 'done'
  if (steps.some(isUnsaved)) return 'partial'
  const os = new Set(steps.map(s => outcomeOf(s)?.outcome || 'unsupported'))
  return os.size === 1 ? [...os][0] : 'partial'
}

// ── THE TEMPLATE a step's line is said with (accountingView.js holds the words) ──
export function templateOf(step) {
  const o = step?.outcome || {}
  if (o.outcome === 'done') return o.saved === false ? 'done-unsaved' : step.kind === 'read' && o.label ? `done-${o.label}` : o.cause === 'answered' ? 'done-answered' : 'done'
  if (o.outcome === 'asked') return o.cause === 'card' ? 'asked-card' : 'asked-question'
  if (o.outcome === 'refused') {
    if (o.cause === 'dependency') return 'refused-dependency'
    if (o.cause === 'excluded') return 'refused-excluded'
    if (o.cause === 'stopped') return 'refused-stopped'
    if (o.cause === 'member-cancelled') return 'refused-cancelled'
    if (o.cause === 'limit') return 'refused-limit'
    if (o.cause === 'taken-back') return 'refused-taken-back'
    if (o.cause === 'abandoned') return 'refused-abandoned'
    return 'refused'
  }
  if (o.cause === 'data-unavailable') return 'unsupported-data'
  if (o.cause === 'not-acted-on') return 'not-acted-on'
  if (o.cause === 'not-planned') return 'not-planned'      // PR-A: a plan the model made apply/propose with no op left
  if (o.cause === 'partial-planned') return 'partial-planned'      // PR-B: a part its planner declared and never planned
  return 'unsupported'
}

/**
 * THE ACCOUNTING BLOCK (M1-D12). → AccountingBlock | null. Shown only when the row has 2 or more steps, any step is not
 * done (or is not saved), or the remainder holds words. A single step that is done says it all in its own receipt.
 * `final` and every count follow S2.
 */
export function accountingBlock(row, text = undefined, { oneClause = false, undid = null } = {}) {
  if (!row?.steps?.length) return null
  // the uncovered words of the steps' own spans, and the derived clauses a model plan carried no action for (row.remainder)
  const remainder = mergeSpans([...remainderOf(row, text), ...(row.remainder || [])])
  const { top, parts } = folded(row)
  const req = requestParts(top, { oneClause, undid })
  // (owner 11-30, criterion F) a simple request stays simple: the block is shown for a request of 2+ PARTS the member asked for,
  // a step not done, or a remainder — never for one part said by its own receipt, nor for ONE step waiting on its own card or
  // question (that card / question is on screen: it says what is waiting)
  const loneWaiting = top.steps.length === 1 && outcomeOf(top.steps[0])?.outcome === 'asked'
  const show = req.length >= 2 || top.steps.some(s => !isDone(s) && !loneWaiting) || remainder.length > 0
  if (!show) return null
  const lineOf = (s, src) => {
    // a step with no outcome at all was never acted on: said so, never left out (criterion D)
    const o = outcomeOf(s) || { outcome: 'unsupported', cause: 'not-acted-on' }
    const st = { ...s, outcome: { ...o, ...(isUnsaved(s) ? { saved: false } : {}) } }
    const line = { step: s.id, span: s.span || null, outcome: o.outcome, cause: o.cause, template: templateOf(st) }
    if (isUnsaved(s)) line.saved = false
    const dep = s.outcome?.dep || (o.cause === 'dependency' ? canRun(src, s.id).because?.dep : null)
    if (dep) line.dep = dep
    if (s.output && s.output.rowCount != null) line.rowCount = Number(s.output.rowCount)
    return line
  }
  const lines = []
  for (const s of top.steps) {
    const ks = parts.get(s.id) || []
    const undone = ks.filter(k => !isDone(k))
    // (2a) a step whose outcome is only its parts' (no evidence of its own: PR1 finalize gives it its worst child's, kinds
    // []) is said BY those parts — once, never once for the step and again for the part
    const own = row.steps.find(x => x.id === s.id)
    const inherited = !!undone.length && !(own?.outcome?.kinds || []).length
    if (!inherited) lines.push(lineOf(s, row))
    // a part of this step that did not finish done is said on its own line, right under it (never folded away)
    for (const k of undone) lines.push({ ...lineOf(k, row), part: true })
  }
  return { row: row.id, lines, remainder, final: finalOf(top), counts: countsOf(top) }
}

/**
 * THE PARTS OF THE REQUEST THE MEMBER ASKED FOR (owner 11-30, criterion F) — which top-level steps count as separate parts when
 * deciding whether the block is shown at all (never which lines it says: a shown block is unchanged). A step is NOT a part of its
 * own when it is only how UCT carried out another part:
 *   – a DONE follow-up of the whole-message step (the indicator a Save added to the chart, the second of "the 9 and 20 EMAs",
 *     the 50 SMA on the chart "add a chart for AMD and …" created): the whole request's own receipt says it;
 *   – a DONE Undo that took back the step right before it in the same request ("…, then undo that"; `undid` says which step
 *     each Undo took back — an Undo of an earlier, non-adjacent step is a part of its own): the receipt it undid says "Undone";
 *   – the steps of an NLM-1 reading of ONE typed clause (`rewrite`, `oneClause`: "put NVDA on the weekly" → "put NVDA" + "make
 *     it weekly"): one clause is one part, however NLM-1 rewrote it.
 * A step that is not done always shows the block (the caller's other test) — nothing here can hide a step that did not finish.
 * Pure. → the top-level steps that are parts of their own.
 */
export function requestParts(top, { oneClause = false, undid = null } = {}) {
  const steps = top?.steps || []
  const byId = new Map(steps.map(s => [s.id, s]))
  const out = []
  let rewriteSeen = false
  steps.forEach((s, i) => {
    const parent = s.parent && s.parent !== s.id ? byId.get(s.parent) : null
    if (parent && (parent.spanSource === 'whole' || parent.spanSource === 'click') && isDone(s)) return
    const prev = i > 0 ? steps[i - 1] : null
    // (AUDIT-1) only an Undo that took back THAT step (undid: Undo step → the step it undid, runCompound's record) folds into it
    if (s.kind === 'undo' && prev && prev.kind !== 'undo' && undid?.get?.(s.id) === prev.id && isDone(s) && isDone(prev)) return
    if (oneClause && s.spanSource === 'rewrite') { if (rewriteSeen) return; rewriteSeen = true }
    out.push(s)
  })
  return out
}

/**
 * PARTS FOLD INTO THEIR STEP. A step seeded while another step was running (`parent`: a follow-up of one of runCompound's
 * clauses — "make the fast one green and the other one yellow" fans out into one follow-up per indicator) is a PART of
 * that step, not a step of the request: the step's outcome is the worst of its own and its parts' (an unsaved part makes
 * it unsaved), and it is counted once. → { top: row with the top-level steps only, parts: Map(stepId → part steps) }.
 */
export function folded(row) {
  // only a parent with words of its OWN (a clause, an NLM-1 step, a step-plan step) has parts; the whole-message step's
  // children (its follow-ups, the not-done lines, a dropped step) ARE the request's parts — each said as a step of its own
  const own = new Set((row?.steps || []).filter(s => s.spanSource !== 'whole' && s.spanSource !== 'click').map(s => s.id))
  const isPart = (s) => !!s.parent && s.parent !== s.id && own.has(s.parent)
  const parts = new Map()
  for (const s of row?.steps || []) if (isPart(s)) parts.set(s.parent, [...(parts.get(s.parent) || []), s])
  if (!parts.size) return { top: row, parts }
  const steps = row.steps.filter(s => !isPart(s)).map(s => {
    const ks = parts.get(s.id)
    if (!ks) return s
    let o = outcomeOf(s)
    for (const k of ks) {
      const ko = outcomeOf(k) || { outcome: 'unsupported', cause: 'not-acted-on' }
      if (!o || RANK[ko.outcome] > RANK[o.outcome]) o = ko
    }
    const unsaved = [s, ...ks].some(x => x.saved === false || outcomeOf(x)?.saved === false)
    return { ...s, outcome: o ? { ...o } : s.outcome, ...(unsaved ? { saved: false } : {}) }
  })
  return { top: { ...row, steps }, parts }
}

// ── THE REMAINDER (design §1.4 part (c); S3: report-only, frozen filler, never gates) ──
const FILLER = new Set(FILLER_WORDS)
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’$%.-]*/gu
const overlaps = (a, b) => a.start < b.end && b.start < a.end
function mergeSpans(spans) {
  const xs = spans.filter(s => s && s.end > s.start).map(s => ({ start: s.start, end: s.end })).sort((a, b) => a.start - b.start)
  const out = []
  for (const s of xs) { const last = out[out.length - 1]; if (last && s.start <= last.end) last.end = Math.max(last.end, s.end); else out.push(s) }
  return out
}

/** The typed words no step span covers, as spans (runs of uncovered words), minus runs made only of filler words.
 *  Computed only when every step carries a span over the typed message (a click entry, or a step the code could not
 *  map, gives no remainder: the words cannot be told apart). */
export function remainderOf(row, text = undefined) {
  const msg = typeof text === 'string' ? text : typeof row?.text === 'string' ? row.text : null
  const steps = row?.steps || []
  if (!msg || !steps.length) return []
  const spans = steps.map(s => s.span)
  if (spans.some(sp => !sp || !(sp.end > sp.start))) return []
  const runs = []
  let run = null
  for (const m of msg.matchAll(WORD)) {
    const w = { start: m.index, end: m.index + m[0].replace(/[.-]+$/, '').length, word: m[0].replace(/[.'’-]+$/, '').toLowerCase() }
    if (spans.some(sp => overlaps(w, sp))) { if (run) { runs.push(run); run = null }; continue }
    if (!run) run = [w]
    else run.push(w)
  }
  if (run) runs.push(run)
  const out = []
  for (const r of runs) {
    // a run's leading and trailing joiners ("and email me the chart") are not part of what was not acted on
    let a = 0
    let b = r.length - 1
    while (a <= b && FILLER.has(r[a].word)) a += 1
    while (b >= a && FILLER.has(r[b].word)) b -= 1
    if (a <= b) out.push({ start: r[a].start, end: r[b].end })
  }
  return out
}

// ── DATA STEPS (§1.6 boundary): what a DataProvider read came to. No provider lives in M1. ──
/** `res` = DataProvider.read's result (or a thrown error) → { outcome, cause, label?, output? } */
export function dataStepOutcome(res) {
  if (!res || res instanceof Error) return { outcome: 'unsupported', cause: 'data-unavailable' }
  const env = res.envelope || {}
  if (res.refusal || env.status === 'refused' || env.freshness === 'unavailable' || !res.handle) return { outcome: 'unsupported', cause: 'data-unavailable' }
  const label = env.status === 'partial' ? 'partial' : env.stale ? 'stale' : null
  return { outcome: 'done', cause: 'answered', ...(label ? { label } : {}), output: { ...res.handle, rowCount: res.handle.rowCount ?? env.rowCount ?? null } }
}

/** Run ONE read step through its provider — awaited, never thrown; the step gets its outcome and its output handle. */
export async function runDataStep(step, provider, params, ctx) {
  let res
  try { res = await provider.read(params, ctx) } catch (e) { res = e instanceof Error ? e : new Error('read failed') }
  const o = dataStepOutcome(res)
  step.outcome = { outcome: o.outcome, cause: o.cause, kinds: [], ...(o.label ? { label: o.label } : {}) }
  if (o.output) step.output = o.output
  step.status = 'terminal'
  return step
}
