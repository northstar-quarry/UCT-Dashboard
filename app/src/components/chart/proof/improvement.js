// app/src/components/chart/proof/improvement.js
//
// ─── ⭐ H11 — IMPROVEMENT SUGGESTIONS, FROM THE BACKTEST, AGAINST THE BASE RATE ──────────────────────────────────────
//
// The assistant proposes ONE refinement of a signal indicator: a nearby value of one of its own settings that did
// better on this chart's history. The numbers are G7's (`backtestBaseRate.backtestColumn`): the share of signals that
// closed higher N bars later, always printed beside the same share entering on every bar (`rateText`, the one
// formatter). "Better" is the EDGE over that base rate, never the raw rate: a setting that fires in a rising market
// rises with it.
//
// The candidates are G8's variants when the caller hands them in (`variants.measureVariants` rows: `{setting, value,
// label, def, outputs}`); without them this makes its own, through the one door every setting change takes
// (`authoringSession.settingTurn` over `derivedSettings.settingsOf`), so a value the field would refuse is never tried.
//
// ⛔⛔ NEVER APPLIED HERE. A suggestion is words and numbers; the member's press applies it (the caller's `onApply`).
// ⛔⛔ NO OVERFIT CLAIM. The history is split in two halves at the middle bar and the edge is read on each. A refinement
//     that beats the current setting on only one half SAYS SO: one period's result, not a better indicator. Only one
//     that beats it on both is described as holding across this chart's history, and even that is this chart only.
// ⛔ A definition G10 measures as repainting or not point-in-time is not tuned at all (G7 withholds its numbers).

import { settingsOf } from '../builder/authoring/derivedSettings'
import { openAuthoringState } from '../builder/authoring/authoringState'
import { settingTurn } from '../builder/authoring/authoringSession'
import { backtestColumn, signalOutputsOf, trustOf, rateText, TRUST, STATUS, MIN_SIGNALS } from './backtestBaseRate'

export const SUGGEST_HORIZON = 10
/** The most settings tried, and the most values per setting. */
export const SETTINGS_MAX = 3
export const VALUES_PER_SETTING = 4
export const STATE = Object.freeze({ SUGGEST: 'suggest', NONE: 'none', WITHHELD: 'withheld', REFUSED: 'refused' })
export const HELD = Object.freeze({ BOTH: 'both', ONE: 'one', NEITHER: 'neither', UNKNOWN: 'unknown' })

const round = (x) => Number(x.toPrecision(4))

/** The nearby values tried for one setting, in order, never the value it has. */
export function candidateValues(setting) {
  const v = setting && setting.value
  if (typeof v !== 'number' || !Number.isFinite(v) || v === 0) return []
  const scale = setting.whole ? [0.5, 0.75, 1.5, 2] : [0.8, 0.9, 1.1, 1.25]
  const out = []
  for (const m of scale) {
    const x = setting.whole ? Math.max(1, Math.round(v * m)) : round(v * m)
    if (x !== v && !out.includes(x)) out.push(x)
  }
  return out.slice(0, VALUES_PER_SETTING)
}

/** `{edge, signal, base}` of a backtested column at horizon `h`, or null when it has no number there. */
export function edgeAt(column, h) {
  const row = column && Array.isArray(column.horizons) ? column.horizons.find((x) => x.h === h) : null
  if (!row || row.status !== STATUS.OK) return null
  return { edge: row.signal.hitRate - row.base.hitRate, signal: row.signal, base: row.base }
}

/** The column's edge on each half of the history, split at the middle bar. */
export function halves(bars, values, h, minSignals = MIN_SIGNALS) {
  const n = Array.isArray(bars) ? bars.length : 0
  const mid = Math.floor(n / 2)
  const vals = Array.isArray(values) ? values : []
  const one = (from, to) => edgeAt(backtestColumn({ bars: bars.slice(from, to), values: vals.slice(from, to), horizons: [h], minSignals }), h)
  return [one(0, mid), one(mid, n)]
}

/** Did `after` beat `before` on each half? `{held, words}`. */
export function heldWords(before, after) {
  const known = [0, 1].filter((i) => before[i] && after[i])
  if (known.length < 2) {
    return { held: HELD.UNKNOWN, words: 'There are too few signals on each half of this chart\'s history to say whether it holds across periods.' }
  }
  const better = known.filter((i) => after[i].edge > before[i].edge)
  if (better.length === 2) return { held: HELD.BOTH, words: 'It did better than now on both halves of this chart\'s history. That is still this chart only.' }
  if (better.length === 1) {
    return { held: HELD.ONE, words: `It did better only on the ${better[0] === 0 ? 'earlier' : 'later'} half of this chart's history, so this is one period's result, not a better indicator.` }
  }
  return { held: HELD.NEITHER, words: 'It did not beat now on either half alone, so the whole-history gain is not one to rely on.' }
}

function columnOf(def, outputs, key) {
  const cols = signalOutputsOf(def, outputs)
  return key ? cols.find((c) => c.key === key) || null : cols[0] || null
}

/** The variants to try: G8's rows when given, else made here through `settingTurn`. */
function candidatesOf(def, variants) {
  if (Array.isArray(variants) && variants.length) {
    return variants.filter((r) => r && r.def && r.setting && r.status !== 'now' && r.status !== 'refused' && r.status !== 'empty')
      .map((r) => ({ setting: r.setting, value: r.value, def: r.def, outputs: Array.isArray(r.outputs) ? r.outputs : null }))
  }
  let settings = []
  try { settings = settingsOf(def) } catch { settings = [] }
  const state = openAuthoringState(def)
  const out = []
  for (const setting of settings.slice(0, SETTINGS_MAX)) {
    for (const value of candidateValues(setting)) {
      let turn
      try { turn = settingTurn(state, setting, value) } catch { turn = null }
      if (turn && turn.ok && turn.state && turn.state.working) out.push({ setting, value, def: turn.state.working, outputs: null })
    }
  }
  return out
}

/**
 * One suggested refinement of `def` on `bars`, or why there is none.
 * @param {object} p
 * @param {object} p.def
 * @param {object[]} p.bars
 * @param {Function} p.compute `computeHeadless(def, bars, ctx)`
 * @param {object} p.proof `proofOf(def)`
 * @param {object[]} [p.variants] G8's measured rows, when the caller has them
 */
export function suggestImprovement({ def, bars, compute, proof, ctx = {}, variants = null, h = SUGGEST_HORIZON, minSignals = MIN_SIGNALS }) {
  const t = trustOf(proof)
  if (t.trust === TRUST.WITHHELD) return { state: STATE.WITHHELD, why: t.why }
  const rows = Array.isArray(bars) ? bars : []
  const run = (d) => {
    try {
      const out = compute(d, rows, ctx)
      return out && Array.isArray(out.outputs) ? out.outputs : null
    } catch { return null }
  }
  const nowOutputs = run(def)
  if (!nowOutputs) return { state: STATE.REFUSED, why: 'It could not be computed on this chart\'s bars.' }
  const nowCol = columnOf(def, nowOutputs, null)
  if (!nowCol) return { state: STATE.NONE, why: 'This indicator draws no signal here, so there is nothing to refine against a base rate.' }
  const nowEdge = edgeAt(backtestColumn({ bars: rows, values: nowCol.values, horizons: [h], minSignals }), h)
  if (!nowEdge) return { state: STATE.NONE, why: `Too few signals ${h} bars on to measure it now, so no refinement can be compared.` }
  let best = null
  let tried = 0
  for (const c of candidatesOf(def, variants)) {
    const outputs = c.outputs || run(c.def)
    if (!outputs) continue
    const col = columnOf(c.def, outputs, nowCol.key)
    if (!col) continue
    tried += 1
    const e = edgeAt(backtestColumn({ bars: rows, values: col.values, horizons: [h], minSignals }), h)
    if (e && e.edge > nowEdge.edge && (!best || e.edge > best.after.edge)) best = { ...c, after: e, values: col.values }
  }
  if (!best) {
    return { state: STATE.NONE, tried, why: tried ? `None of the ${tried} nearby settings tried beat it against the base rate on this chart.` : 'It has no setting UCT can try a nearby value of.' }
  }
  const held = heldWords(halves(rows, nowCol.values, h, minSignals), halves(rows, best.values, h, minSignals))
  return {
    state: STATE.SUGGEST, h, tried, setting: best.setting, value: best.value, def: best.def,
    label: `${best.setting.caption}: ${best.setting.role} ${best.value}`,
    before: nowEdge, after: best.after, held: held.held, heldWords: held.words,
    caution: t.trust === TRUST.CAUTION ? t.why : null,
  }
}

const pts = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)} points`

/** The before / after lines, each rate beside its base rate (the one formatter). */
export function beforeAfterLines(s) {
  return [
    `Now (${s.setting.role} ${s.setting.value}): ${rateText('rose', s.before.signal, s.before.base)} ${s.h} bars on, ${pts(s.before.edge)} over the base rate, ${s.before.signal.count} signals.`,
    `With ${s.setting.role} ${s.value}: ${rateText('rose', s.after.signal, s.after.base)} ${s.h} bars on, ${pts(s.after.edge)} over the base rate, ${s.after.signal.count} signals.`,
  ]
}
