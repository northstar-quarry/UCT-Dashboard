// app/src/components/chart/proof/walkForward.js
//
// ─── ⭐⭐ G9 — OPTIMISE WITHOUT FOOLING YOURSELF ─────────────────────────────────────────────────────────────────────
//
// A search over ONE or TWO settings of a member's signal indicator, tested walk-forward by default:
//
//   * the chart's loaded history is split into k sequential periods (folds);
//   * on each period i the setting with the best edge (its "rose" share minus the base rate's, G7's statistic) is
//     CHOSEN, and it is SCORED on period i+1, which it has never seen: its rank there among every setting, and its
//     edge over the base rate there;
//   * the warning sentence is derived from those numbers ("the best in-sample setting ranks 14th of 20 out of
//     sample", "length 20 is best on 2023 only"). ⛔ "Best" is never claimed from in-sample alone: a setting is
//     said to have HELD UP only when every walk-forward pick was scored and ranked in the top half, above its base
//     rate, on the period after it was picked.
//
// No second engine: every combination is a G8 variant (`settingsTurn` -> `settingPatch` -> `applyTurn` ->
// `previewDefinitionOf`), computed through the chart's ONE output path (`computeHeadless`, handed in), read with
// G7's own statistics (`forwardStats`, `signalOnsets`, `firedSeries`, `rateText`) and G10's proofs (`trustOf`).
//
// ⛔⛔ NO LOOK-AHEAD ACROSS FOLDS. A signal in period i is scored only on bars inside period i (an outcome that would
//     need a bar of period i+1 is not counted), so the pick made on period i never reads a bar of the period it is
//     then scored on.
// ⛔⛔ NEVER A WRONG NUMBER. A combination with fewer than MIN_SIGNALS scored signals in a period reads "too few" for
//     that period and takes no rank there; a repainting or not-point-in-time indicator is withheld, nothing searched.
// ⛔ Lazy and cancellable: `runSearch` computes only when called, one combination at a time, and stops when asked.

import { firedSeries } from '../builder/inspect/expectations.js'
import { settingsTurn, previewDefinitionOf } from '../builder/authoring/authoringSession'
import { forwardStats, signalOnsets, signalOutputsOf, trustOf, rateText, MIN_SIGNALS, TRUST } from './backtestBaseRate'

export const MAX_COMBOS = 40
export const MAX_SETTINGS = 2
export const FOLDS = 4
export const HORIZON = 10
export const SEARCH = Object.freeze({ DONE: 'done', CANCELLED: 'cancelled', REFUSED: 'refused', WITHHELD: 'withheld' })
export const VERDICT = Object.freeze({ HELD: 'held', OVERFIT: 'overfit', SHIFTING: 'shifting', UNPROVEN: 'unproven', TOO_FEW: 'too-few' })
export const FOLD_STATUS = Object.freeze({ OK: 'ok', TOO_FEW: 'too-few' })

// ─── the member's values ─────────────────────────────────────────────────────────────────────────────────────────────

const NUMBER = /(^|[^\w.])(-?\d+(?:\.\d+)?)/g
const RANGE = /(-?\d+(?:\.\d+)?)\s*(?:to|-|through|\.\.)\s*(-?\d+(?:\.\d+)?)\s*(?:step|by|every)\s*(\d+(?:\.\d+)?)/i
const NO_VALUES = 'Name the values to try, for example "10, 20, 30" or "10 to 50 step 10".'

const roundTo = (x) => Math.round(x * 1e9) / 1e9

/** "10, 20, 30" or "10 to 50 step 10": the values, each once, in order. */
export function parseGridValues(text) {
  const words = String(text || '')
  const r = words.match(RANGE)
  let values = []
  if (r) {
    const a = Number(r[1])
    const b = Number(r[2])
    const step = Number(r[3])
    if (!(step > 0)) return { values: [], refusal: 'The step must be more than zero.' }
    const n = Math.floor(roundTo(Math.abs(b - a) / step)) + 1
    if (n > MAX_COMBOS) return { values: [], refusal: `That range names ${n} values; up to ${MAX_COMBOS} at once.` }
    const dir = b >= a ? 1 : -1
    for (let i = 0; i < n; i++) values.push(roundTo(a + dir * i * step))
  } else {
    for (const m of words.matchAll(NUMBER)) {
      const v = Number(m[2])
      if (Number.isFinite(v) && !values.includes(v)) values.push(v)
    }
  }
  values = values.filter((v, i) => values.indexOf(v) === i)
  if (!values.length) return { values: [], refusal: NO_VALUES }
  if (values.length > MAX_COMBOS) return { values: [], refusal: `That names ${values.length} values; up to ${MAX_COMBOS} at once.` }
  return { values, refusal: null }
}

/**
 * Every combination of the picks' values (`[{setting, values}]`, one or two), the indicator as it is now first.
 * The value a setting has now is always tried. Refused past MAX_COMBOS, by name.
 * @returns {{combos: {values: number[]}[], refusal: string|null}}
 */
export function gridOf(picks) {
  const list = Array.isArray(picks) ? picks.filter((p) => p && p.setting) : []
  if (!list.length) return { combos: [], refusal: 'Pick the setting to search.' }
  if (list.length > MAX_SETTINGS) return { combos: [], refusal: `Up to ${MAX_SETTINGS} settings at once.` }
  if (list.length === 2 && list[0].setting.id === list[1].setting.id) return { combos: [], refusal: 'Pick two different settings.' }
  const axes = list.map((p) => {
    const vals = (Array.isArray(p.values) ? p.values : []).filter((v) => v !== p.setting.value)
    return [p.setting.value, ...vals.filter((v, i) => vals.indexOf(v) === i)]
  })
  const total = axes.reduce((n, a) => n * a.length, 1)
  if (total > MAX_COMBOS) return { combos: [], refusal: `That is ${total} combinations; up to ${MAX_COMBOS} at once. Name fewer values.` }
  if (total < 2) return { combos: [], refusal: 'Name at least one value other than the one it has now.' }
  let combos = [[]]
  for (const axis of axes) combos = combos.flatMap((c) => axis.map((v) => [...c, v]))
  return { combos: combos.map((values) => ({ values })), refusal: null }
}

export function comboLabel(settings, values, now) {
  return `${settings.map((s, i) => `${s.role} ${values[i]}`).join(', ')}${now ? ' (now)' : ''}`
}

/**
 * Each combination as a G8 variant: an ordinary definition with those settings changed, through ONE patch
 * (`settingsTurn`). Row: `{id, values, label, status: now|ready|refused, reason, def, fromRevision, changes, setting, value}`.
 */
export function branchCombos(state, settings, combos, { gateCtx = {} } = {}) {
  if (!state || !state.working) return []
  return combos.map((c, idx) => {
    const now = settings.every((s, i) => c.values[i] === s.value)
    const changes = settings.map((s, i) => ({ setting: s, value: c.values[i] }))
    const row = {
      id: c.values.join('|'), values: c.values, label: comboLabel(settings, c.values, now),
      status: now ? 'now' : 'refused', reason: null, def: null, fromRevision: state.revision, changes,
      setting: settings[0], value: settings.length === 1 ? c.values[0] : c.values.join(', '), order: idx,
    }
    if (now) { row.def = previewDefinitionOf(state); return row }
    let out
    try { out = settingsTurn(state, changes, { gateCtx }) } catch (e) { out = { ok: false, message: String((e && e.message) || e) } }
    if (!out || !out.ok || !out.state) {
      row.reason = out && out.stale ? 'This number has changed since the list was read. Pick the setting again.' : ((out && out.message) || 'Those values could not be applied.')
      return row
    }
    row.status = 'ready'
    row.def = previewDefinitionOf({ working: out.state.working, base: state.base })
    return row
  })
}

// ─── periods ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function dateOf(bar) {
  const t = bar && bar.t
  const ms = typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(t)
  return Number.isFinite(ms) ? new Date(ms) : null
}

/** "2023" when a period's bars all fall in one calendar year, else "Mar 2023 to Feb 2024". */
export function periodLabel(bars, from, to) {
  const a = dateOf(bars[from])
  const b = dateOf(bars[to - 1])
  if (!a || !b) return `bars ${from + 1} to ${to}`
  if (a.getUTCFullYear() === b.getUTCFullYear()) return String(a.getUTCFullYear())
  return `${MONTHS[a.getUTCMonth()]} ${a.getUTCFullYear()} to ${MONTHS[b.getUTCMonth()]} ${b.getUTCFullYear()}`
}

/** k sequential periods `[{index, from, to (exclusive), label}]`; labels made unique when two read alike. */
export function foldsOf(bars, k = FOLDS) {
  const n = Array.isArray(bars) ? bars.length : 0
  const out = []
  for (let i = 0; i < k; i++) {
    const from = Math.floor((i * n) / k)
    const to = Math.floor(((i + 1) * n) / k)
    out.push({ index: i, from, to, label: periodLabel(bars, from, to) })
  }
  const seen = new Map()
  for (const f of out) seen.set(f.label, (seen.get(f.label) || 0) + 1)
  for (const f of out) if (seen.get(f.label) > 1) f.label = `${f.label} (part ${f.index + 1})`
  return out
}

// ─── the walk-forward ────────────────────────────────────────────────────────────────────────────────────────────────

/** One signal column on one period: scored on that period's bars only (no outcome read past its end). */
export function foldStats(bars, fired, onsets, fold, { horizon = HORIZON, minSignals = MIN_SIGNALS } = {}) {
  const inFold = bars.slice(0, fold.to)
  const entries = onsets.filter((i) => i >= fold.from && i < fold.to)
  const every = []
  for (let i = fold.from; i < fold.to && i < fired.length; i++) if (fired[i] !== null) every.push(i)
  const signal = forwardStats(inFold, entries, horizon)
  if (signal.count < minSignals) {
    return { status: FOLD_STATUS.TOO_FEW, count: signal.count, reason: `too few (${signal.count} of ${minSignals})` }
  }
  const base = forwardStats(inFold, every, horizon)
  return { status: FOLD_STATUS.OK, count: signal.count, signal, base, edge: roundTo(signal.hitRate - base.hitRate) }
}

/** Competition rank (1, 2, 2, 4) of each combination per period, among those with a number there; null otherwise. */
function rankFolds(combos, k) {
  for (let f = 0; f < k; f++) {
    const scored = combos.filter((c) => c.perFold[f].status === FOLD_STATUS.OK)
    for (const c of combos) {
      const cell = c.perFold[f]
      c.ranks[f] = cell.status === FOLD_STATUS.OK ? 1 + scored.filter((o) => o.perFold[f].edge > cell.edge).length : null
    }
    for (const c of combos) c.rankOf[f] = scored.length
  }
}

export function ordinal(n) {
  const t = n % 100
  if (t >= 11 && t <= 13) return `${n}th`
  return `${n}${n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`
}

const pts = (x) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)} pts`

/**
 * The walk-forward over signal columns already computed.
 * @param {{bars: object[], columns: {id, label, values}[], folds?: number, horizon?: number, minSignals?: number}} o
 * @returns {{folds, combos, steps, verdict: {kind, sentence, lines: string[], heldId: string|null}}}
 */
export function walkForward({ bars, columns, folds = FOLDS, horizon = HORIZON, minSignals = MIN_SIGNALS }) {
  const list = Array.isArray(bars) ? bars : []
  const periods = foldsOf(list, folds)
  const combos = (Array.isArray(columns) ? columns : []).map((col) => {
    const fired = firedSeries(col.values).slice(0, list.length)
    const onsets = signalOnsets(fired)
    return {
      id: col.id, label: col.label,
      perFold: periods.map((p) => foldStats(list, fired, onsets, p, { horizon, minSignals })),
      ranks: [], rankOf: [],
    }
  })
  rankFolds(combos, periods.length)

  const steps = []
  for (let i = 0; i + 1 < periods.length; i++) {
    const inS = periods[i]
    const outS = periods[i + 1]
    let winner = null
    for (const c of combos) {
      const cell = c.perFold[i]
      if (cell.status !== FOLD_STATUS.OK) continue
      if (!winner || cell.edge > winner.perFold[i].edge) winner = c
    }
    if (!winner) { steps.push({ inFold: inS, outFold: outS, status: 'no-pick', winner: null }); continue }
    const oos = winner.perFold[i + 1]
    if (oos.status !== FOLD_STATUS.OK) {
      steps.push({ inFold: inS, outFold: outS, status: 'unscored', winner, inCell: winner.perFold[i], outCell: oos })
      continue
    }
    const rank = winner.ranks[i + 1]
    const of = winner.rankOf[i + 1]
    const held = rank <= Math.ceil(of / 2) && oos.edge > 0
    steps.push({ inFold: inS, outFold: outS, status: 'scored', winner, inCell: winner.perFold[i], outCell: oos, rank, of, held })
  }
  return { folds: periods, combos, steps, verdict: verdictOf(combos, steps, periods), horizon, minSignals }
}

/** The plain sentence, derived from the numbers only. */
export function verdictOf(combos, steps, periods) {
  const scored = steps.filter((s) => s.status === 'scored')
  const lines = steps.map((s) => {
    if (s.status === 'no-pick') return `${s.inFold.label}: no setting had enough signals to pick one.`
    if (s.status === 'unscored') return `Picked on ${s.inFold.label}: ${s.winner.label} (${pts(s.inCell.edge)} over the base rate). On ${s.outFold.label} it has ${s.outCell.reason} signals, so it could not be scored.`
    return `Picked on ${s.inFold.label}: ${s.winner.label} (${pts(s.inCell.edge)} over the base rate). On ${s.outFold.label} it ranks ${ordinal(s.rank)} of ${s.of}, ${rateText('rose', s.outCell.signal, s.outCell.base)}.`
  })
  if (!scored.length) {
    return { kind: VERDICT.TOO_FEW, heldId: null, lines,
      sentence: 'Too few signals in each period to test any setting out of sample, so no setting can be called better.' }
  }
  const failed = scored.find((s) => !s.held)
  if (failed) {
    const w = failed.winner
    const firsts = periods.filter((p, f) => w.ranks[f] === 1)
    const only = firsts.length === 1 ? `${w.label} is best on ${firsts[0].label} only. ` : ''
    const rankWords = failed.rank <= Math.ceil(failed.of / 2)
      ? `ranks ${ordinal(failed.rank)} of ${failed.of} out of sample (${failed.outFold.label}) but does no better than its base rate there`
      : `ranks ${ordinal(failed.rank)} of ${failed.of} out of sample (${failed.outFold.label})`
    return { kind: VERDICT.OVERFIT, heldId: null, lines,
      sentence: `${only}The best in-sample setting, ${w.label} (picked on ${failed.inFold.label}), ${rankWords}.` }
  }
  if (scored.length < steps.length) {
    return { kind: VERDICT.UNPROVEN, heldId: null, lines,
      sentence: `Each pick that could be scored held up, but ${steps.length - scored.length} of ${steps.length} periods had too few signals to score, so no setting is proven.` }
  }
  const ids = [...new Set(scored.map((s) => s.winner.id))]
  if (ids.length > 1) {
    return { kind: VERDICT.SHIFTING, heldId: null, lines,
      sentence: `Each pick held up on the period after it, but the leading setting changed (${scored.map((s) => s.winner.label).filter((l, i, a) => a.indexOf(l) === i).join(', then ')}), so no single setting is proven.` }
  }
  const w = scored[0].winner
  return { kind: VERDICT.HELD, heldId: w.id, lines,
    sentence: `${w.label} held up out of sample: picked on each period, it ranked ${scored.map((s) => `${ordinal(s.rank)} of ${s.of}`).join(', ')} on the next, above its base rate each time.` }
}

// ─── the search (lazy, cancellable) ──────────────────────────────────────────────────────────────────────────────────

const tickDefault = () => new Promise((r) => { setTimeout(r, 0) })

/**
 * Branch every combination, compute each through `compute` one at a time, and walk forward.
 * Nothing is computed until this is called; `isCancelled()` is read before every combination.
 * @returns {Promise<{status, reason?, why?, trust?, rows?, result?}>}
 */
export async function runSearch({
  state, picks, bars, compute, proofOf, ctx = {}, gateCtx = {}, folds = FOLDS, horizon = HORIZON,
  minSignals = MIN_SIGNALS, isCancelled = () => false, onProgress = null, tick = tickDefault,
}) {
  const grid = gridOf(picks)
  if (grid.refusal) return { status: SEARCH.REFUSED, reason: grid.refusal }
  const list = Array.isArray(bars) ? bars : []
  if (list.length < folds * (horizon + minSignals)) {
    return { status: SEARCH.REFUSED, reason: `This chart holds ${list.length} bars; ${folds} periods of at least ${horizon + minSignals} bars each are needed.` }
  }
  const settings = picks.map((p) => p.setting)
  const rows = branchCombos(state, settings, grid.combos, { gateCtx })
  const now = rows[0]
  if (!now || !now.def) return { status: SEARCH.REFUSED, reason: 'The indicator could not be read.' }
  const trust = trustOf(proofOf(now.def))
  if (trust.trust === TRUST.WITHHELD) return { status: SEARCH.WITHHELD, why: trust.why, trust: trust.trust }

  let key = null
  const columns = []
  for (let i = 0; i < rows.length; i++) {
    if (isCancelled()) return { status: SEARCH.CANCELLED }
    await tick()
    if (isCancelled()) return { status: SEARCH.CANCELLED }
    const row = rows[i]
    if (onProgress) onProgress(i + 1, rows.length)
    if (row.status === 'refused') continue
    let out
    try { out = compute(row.def, list, ctx) } catch (err) { row.status = 'refused'; row.reason = String((err && err.message) || err); continue }
    if (!out || !Array.isArray(out.outputs)) { row.status = 'refused'; row.reason = (out && out.refusal && (out.refusal.message || out.refusal.code)) || 'It could not be computed here.'; continue }
    if (i > 0) {
      const t = trustOf(proofOf(row.def))
      if (t.trust === TRUST.WITHHELD) { row.status = 'refused'; row.reason = t.why; continue }
    }
    const signals = signalOutputsOf(row.def, out.outputs)
    const col = key ? signals.find((s) => s.key === key) : signals[0]
    if (!col) {
      if (i === 0) return { status: SEARCH.REFUSED, reason: 'This indicator has no signal to test (a yes/no output, markers, or your marked bars).' }
      row.status = 'refused'; row.reason = 'It has no signal on this chart.'; continue
    }
    key = col.key
    columns.push({ id: row.id, label: row.label, values: col.values })
  }
  if (isCancelled()) return { status: SEARCH.CANCELLED }
  const result = walkForward({ bars: list, columns, folds, horizon, minSignals })
  return { status: SEARCH.DONE, trust: trust.trust, why: trust.why, rows, result, signalKey: key }
}
