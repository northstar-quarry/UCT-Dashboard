// app/src/components/chart/builder/inspect/drawRule.js
//
// ⭐⭐ G2 (2026-11-30) — DRAW WHAT YOU MEAN: FROM THE BARS A MEMBER MARKS TO A FORMULA RULE.
//
// The member marks bars on the chart the builder was opened over: "this is a setup" (and, if they like, "not this
// one"). The marks are H5's own (`expectations.js`, `meta.expectations`: `{t, symbol, tf, output, expect}`), so a
// rule the member applies keeps being re-checked against them on every later edit.
//
// HOW A RULE IS PROPOSED. A fixed list of measures (`DRAW_MEASURES`, each a formula of the member's own language)
// is computed on the chart's bars through the ONE output-reading path (`computeHeadless`, handed in as `compute`).
// For every measure that has a value on every marked setup, two conditions are tried: "at least" the lowest value on
// the setups, and "at most" the highest, each rounded OUTWARD so every setup still passes. Up to `MAX_CLAUSES` of them
// are picked, one at a time, each the one that leaves fewest "not this one" bars and then fewest other bars.
//
// ⛔⛔ THE NUMBERS A MEMBER READS ARE THE ENGINE'S, NEVER THE SEARCH'S. The search only chooses. The chosen rule is
// written as formula text, read through the same door as a typed formula (`evaluateFormula`), built as a definition
// (`buildDefinition`) and computed by `compute` on the same bars; every count shown (setups it catches, setups it
// misses, "not this one" bars it fires on, other bars it fires on) is read from THAT column (`firedSeries`, the one
// reading of "did it fire" H5 and G7 share). A rule the engine could not compute is NOT offered: it is refused by name.
// ⛔ Nothing here applies anything. The caller's press does.
// ⛔ Refusals are by name (`DRAW_REFUSALS`), each with its own sentence.
import { evaluateFormula } from '../evaluateFormula'
import { buildDefinition } from '../buildDefinition'
import { BUILDER_INPUT_SCOPE } from '../builderInputs'
import { explainBar, explainLines } from '../../engine/ast/whyFired.js'
import { firedSeries, barDate } from './expectations'

/** The most conditions a proposed rule joins with "and". */
export const MAX_CLAUSES = 3
/** The fewest marked setups a rule is proposed from: one bar is a date, not a pattern. */
export const MIN_SETUPS = 2
/** The other bars it fires on that are listed one by one (newest first); the rest are counted. */
export const EXTRA_LISTED = 12

/** The measures a rule is built from. `expr` is formula text in the member's own language; `label` names it in
 *  words a member reads beside the threshold. ⛔ Bars, never days: on an intraday chart a "50" is 50 bars. */
export const DRAW_MEASURES = Object.freeze([
  { id: 'vs10e', label: 'close vs the 10-bar EMA, %', expr: '(close / ema(close, 10) - 1) * 100' },
  { id: 'vs21e', label: 'close vs the 21-bar EMA, %', expr: '(close / ema(close, 21) - 1) * 100' },
  { id: 'vs50', label: 'close vs the 50-bar SMA, %', expr: '(close / sma(close, 50) - 1) * 100' },
  { id: 'vs200', label: 'close vs the 200-bar SMA, %', expr: '(close / sma(close, 200) - 1) * 100' },
  { id: 'volx', label: 'volume vs its 50-bar average, times', expr: 'volume / sma(volume, 50)' },
  { id: 'chg', label: 'change from the bar before, %', expr: 'change(close) / close[1] * 100' },
  { id: 'rangep', label: 'the bar\'s range, % of close', expr: '(high - low) / close * 100' },
  { id: 'closepos', label: 'where it closed in the bar (0 = low, 1 = high)', expr: '(close - low) / (high - low)' },
  { id: 'rsi14', label: 'the 14-bar RSI', expr: 'rsi(close, 14)' },
  { id: 'off50h', label: 'close vs the 50-bar high, %', expr: '(close / highest(high, 50) - 1) * 100' },
  { id: 'tight10', label: 'the 10-bar range, % of close', expr: '(highest(high, 10) - lowest(low, 10)) / close * 100' },
  { id: 'adr20', label: 'the 20-bar average range, % of close', expr: 'sma((high - low) / close * 100, 20)' },
].map((m) => Object.freeze(m)))

export const DRAW_STATE = Object.freeze({ PROPOSAL: 'proposal', REFUSED: 'refused', LOADING: 'loading' })

/** Every refusal, by name, with its sentence. ⛔ One sentence per name; none borrows another's. */
export const DRAW_REFUSALS = Object.freeze({
  NO_BARS: 'draw:no-bars',
  NO_CHART: 'draw:no-chart',
  TOO_FEW: 'draw:too-few-setups',
  CANNOT_MEASURE: 'draw:cannot-measure',
  NO_RULE: 'draw:no-rule',
  NOT_CHECKED: 'draw:not-checked',
})

const refused = (code, message, extra = {}) => ({ state: DRAW_STATE.REFUSED, code, message, ...extra })

/** The marks this chart can answer for one output: setups and "not this one" bars on bars it holds, and the rest
 *  with the reason each is left out. */
export function drawMarks(marks, { bars, symbol, tf, output = 'value' }) {
  const rows = Array.isArray(bars) ? bars : []
  const byTime = new Map()
  rows.forEach((b, i) => { if (b && b.t !== undefined && b.t !== null) byTime.set(String(b.t), i) })
  const setups = []
  const notThese = []
  const leftOut = []
  for (const mark of Array.isArray(marks) ? marks : []) {
    if (!mark || mark.output !== output) continue
    if (mark.symbol !== symbol || mark.tf !== tf) {
      leftOut.push({ mark, reason: `marked on ${mark.symbol} ${mark.tf}, and this chart is ${symbol || 'no symbol'} ${tf || ''}`.trim() })
      continue
    }
    const index = byTime.has(String(mark.t)) ? byTime.get(String(mark.t)) : -1
    if (index < 0) { leftOut.push({ mark, reason: `this chart does not hold the bar ${barDate(mark.t)}` }); continue }
    ;(mark.expect ? setups : notThese).push({ mark, index })
  }
  return { setups, notThese, leftOut }
}

const decimalsOf = (step) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9))

/** Two significant figures, rounded DOWN: never above `x`, so "at least" this still passes the lowest setup. */
export function niceFloor(x) {
  if (!Number.isFinite(x) || x === 0) return 0
  const step = 10 ** (Math.floor(Math.log10(Math.abs(x))) - 1)
  // ⛔ ONE GUARD: the nearest step, then one step down whenever that lands above `x` (a floor of `x / step` alone
  // could still print above `x` through float error, so this line is the guard, not a backstop)
  let v = Number((Math.round(x / step) * step).toFixed(decimalsOf(step)))
  if (v > x) v = Number((v - step).toFixed(decimalsOf(step)))
  return v
}

/** Two significant figures, rounded UP: never below `x`, so "at most" this still passes the highest setup. */
export function niceCeil(x) {
  return x === 0 || !Number.isFinite(x) ? 0 : -niceFloor(-x)
}

/** The definition a formula text would be, read through the typed formula's own door; `null` (with why) if it
 *  does not read. */
export function definitionOf(source, name = 'Draw what you mean') {
  const ev = evaluateFormula(source, BUILDER_INPUT_SCOPE)
  if (!ev.ok || !ev.ast) return { def: null, ev, why: ev.error || 'the formula did not read' }
  const def = buildDefinition({ defId: 'u_00000000d2a0', name, source, ast: ev.ast,
    mode: ev.verdict ? ev.verdict.mode : undefined, readback: ev.readback || '' })
  return { def, ev, why: null }
}

/** Run `def` through `compute`; `{values}` of its first output or `{why}`. */
function columnOf(def, bars, compute, ctx) {
  let out
  try { out = compute(def, bars, ctx) } catch (err) { return { why: String((err && err.message) || err) } }
  if (!out || !Array.isArray(out.outputs)) {
    return { why: (out && out.refusal && (out.refusal.message || out.refusal.code)) || 'it could not be computed here' }
  }
  const col = out.outputs.find((o) => o && o.key === 'value') || out.outputs[0]
  if (!col) return { why: 'it drew nothing here' }
  return { values: Array.from(col.values || []) }
}

/** Every measure's column on the chart's bars (`{cols: {id: number[]}, refusedWhy: {id: string}}`). */
export function measureColumns(bars, compute, ctx = {}, measures = DRAW_MEASURES) {
  const cols = {}
  const refusedWhy = {}
  for (const m of measures) {
    const { def, why } = definitionOf(m.expr, m.label)
    if (!def) { refusedWhy[m.id] = why; continue }
    const col = columnOf(def, bars, compute, ctx)
    if (col.values) cols[m.id] = col.values
    else refusedWhy[m.id] = col.why
  }
  return { cols, refusedWhy }
}

const holds = (v, clause) => Number.isFinite(v) && (clause.op === '>=' ? v >= clause.value : v <= clause.value)

/** The conditions tried for one measure: at least its lowest value on the setups, at most its highest. `[]` when
 *  any setup has no value for it (a rule built on it would miss that setup). */
export function candidatesFor(measure, values, setupIdx) {
  const vals = setupIdx.map((i) => values[i])
  if (!vals.length || !vals.every(Number.isFinite)) return []
  return [
    { id: measure.id, op: '>=', value: niceFloor(Math.min(...vals)) },
    { id: measure.id, op: '<=', value: niceCeil(Math.max(...vals)) },
  ]
}

/** The search: up to `MAX_CLAUSES` conditions, each the one that best narrows what is still selected
 *  (fewest "not this one" bars, then fewest other bars), only while it narrows. `[]` when nothing narrows. */
export function searchRule({ cols, setupIdx, notIdx, n, measures = DRAW_MEASURES, exclude = [] }) {
  const isSetup = new Uint8Array(n)
  setupIdx.forEach((i) => { isSetup[i] = 1 })
  const isNot = new Uint8Array(n)
  notIdx.forEach((i) => { isNot[i] = 1 })
  const cands = []
  for (const m of measures) {
    if (exclude.includes(m.id) || !cols[m.id]) continue
    for (const c of candidatesFor(m, cols[m.id], setupIdx)) cands.push(c)
  }
  let selected = new Uint8Array(n).fill(1)
  const score = (sel) => {
    let nots = 0
    let others = 0
    for (let i = 0; i < n; i++) if (sel[i]) { if (isNot[i]) nots++; else if (!isSetup[i]) others++ }
    return [nots, others]
  }
  let now = score(selected)
  const chosen = []
  while (chosen.length < MAX_CLAUSES) {
    let best = null
    for (const c of cands) {
      if (chosen.some((k) => k.id === c.id && k.op === c.op)) continue
      const values = cols[c.id]
      const sel = new Uint8Array(n)
      for (let i = 0; i < n; i++) sel[i] = selected[i] && holds(values[i], c) ? 1 : 0
      const s = score(sel)
      if (!best || s[0] < best.s[0] || (s[0] === best.s[0] && s[1] < best.s[1])) best = { c, sel, s }
    }
    if (!best || !(best.s[0] < now[0] || (best.s[0] === now[0] && best.s[1] < now[1]))) break
    chosen.push(best.c)
    selected = best.sel
    now = best.s
  }
  return chosen
}

const measureOf = (id) => DRAW_MEASURES.find((m) => m.id === id)

/** The rule as formula text: each condition on its own measure, joined with `&&`. */
export function ruleSource(clauses) {
  return clauses.map((c) => `${measureOf(c.id).expr} ${c.op} ${c.value}`).join(' && ')
}

/** One condition in words. */
export function clauseWords(c) {
  return `${measureOf(c.id).label} is ${c.op === '>=' ? 'at least' : 'at most'} ${c.value}`
}

/**
 * The engine's own answer for a rule on the chart: every count read from the column `compute` gives.
 * @returns {{ok: true, hits, misses, wrongNots, extra, fired, exact} | {ok: false, why}}
 */
export function verifyRule(source, { bars, compute, ctx = {}, setups, notThese }) {
  const { def, ev, why } = definitionOf(source)
  if (!def) return { ok: false, why }
  const col = columnOf(def, bars, compute, ctx)
  if (!col.values) return { ok: false, why: col.why }
  const fired = firedSeries(col.values)
  const setupAt = new Set(setups.map((s) => s.index))
  const notAt = new Set(notThese.map((s) => s.index))
  const hits = setups.filter((s) => fired[s.index] === true)
  const misses = setups.filter((s) => fired[s.index] !== true).map((s) => {
    let lines = []
    try { lines = explainLines(explainBar(ev.ast, bars, s.index, { inputs: {} })) } catch { lines = [] }
    return { ...s, date: barDate(s.mark.t),
      reason: fired[s.index] === null ? 'the rule has no value on that bar' : 'the rule does not fire on it', lines }
  })
  const wrongNots = notThese.filter((s) => fired[s.index] === true).map((s) => ({ ...s, date: barDate(s.mark.t) }))
  const extra = []
  for (let i = fired.length - 1; i >= 0; i--) {
    if (fired[i] === true && !setupAt.has(i) && !notAt.has(i)) extra.push({ index: i, date: barDate(bars[i].t) })
  }
  return { ok: true, hits, misses, wrongNots, extra, fired: fired.filter((x) => x === true).length, readback: ev.readback || '',
    exact: misses.length === 0 && wrongNots.length === 0 && extra.length === 0 }
}

/**
 * Propose a rule from the member's marks, checked by the engine on this chart, or refuse by name.
 * @param {object} p
 * @param {object[]} p.bars    the chart's bars, oldest first
 * @param {object[]} p.marks   H5 marks
 * @param {string|null} p.symbol
 * @param {string|null} p.tf
 * @param {string} [p.output]  the output the marks name (plot 1)
 * @param {Function|null} p.compute `computeHeadless`; `null` while it loads
 * @param {string[]} [p.exclude] measure ids the member asked not to use
 * @param {object} [p.columns] `measureColumns(...)` already computed for these bars (a refinement reuses them)
 */
export function proposeRule({ bars, marks, symbol, tf, output = 'value', compute, exclude = [], columns = null }) {
  const rows = Array.isArray(bars) ? bars : []
  if (!rows.length) return refused(DRAW_REFUSALS.NO_BARS, 'This chart holds no bars to mark.')
  if (!symbol || !tf) {
    return refused(DRAW_REFUSALS.NO_CHART, 'Marks are kept by symbol and timeframe, and this chart names no symbol or timeframe.')
  }
  const { setups, notThese, leftOut } = drawMarks(marks, { bars: rows, symbol, tf, output })
  if (setups.length < MIN_SETUPS) {
    return refused(DRAW_REFUSALS.TOO_FEW,
      `Mark at least ${MIN_SETUPS} bars you mean on this chart; it holds ${setups.length} so far. One bar is a date, not a pattern.`,
      { leftOut })
  }
  if (typeof compute !== 'function') return { state: DRAW_STATE.LOADING, message: 'The check is loading.' }
  const ctx = { tf, symbol: { ticker: symbol } }
  const { cols, refusedWhy } = columns || measureColumns(rows, compute, ctx)
  if (!Object.keys(cols).length) {
    const whys = [...new Set(Object.values(refusedWhy))]
    return refused(DRAW_REFUSALS.CANNOT_MEASURE,
      `UCT could not compute any of the measures on this chart: ${whys[0] || 'no reason given'}.`, { leftOut })
  }
  const clauses = searchRule({ cols, setupIdx: setups.map((s) => s.index), notIdx: notThese.map((s) => s.index),
    n: rows.length, exclude })
  if (!clauses.length) {
    return refused(DRAW_REFUSALS.NO_RULE,
      'None of the measures UCT reads tells your marked bars apart from the rest of this chart'
      + (exclude.length ? ', without the ones you set aside.' : '.'), { leftOut })
  }
  const source = ruleSource(clauses)
  const check = verifyRule(source, { bars: rows, compute, ctx, setups, notThese })
  if (!check.ok) {
    return refused(DRAW_REFUSALS.NOT_CHECKED,
      `UCT found a rule but could not check it on this chart (${check.why}), so it is not offered.`, { leftOut })
  }
  return { state: DRAW_STATE.PROPOSAL, source, clauses, words: clauses.map(clauseWords), check, setups, notThese, leftOut,
    exclude: [...exclude] }
}

/** The engine's counts in one line. */
export function summaryLine(p) {
  const c = p.check
  const parts = [`Catches ${c.hits.length} of your ${p.setups.length} marked setups`]
  if (p.notThese.length) parts.push(`fires on ${c.wrongNots.length} of your ${p.notThese.length} "not this one" bars`)
  parts.push(`fires on ${c.extra.length} other bar${c.extra.length === 1 ? '' : 's'} of this chart`)
  return `${parts.join(', ')}.`
}
