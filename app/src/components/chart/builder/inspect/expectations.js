// app/src/components/chart/builder/inspect/expectations.js
//
// ⭐⭐ H5 (2026-11-29) — EXPECTED-SIGNAL TESTS: the member's own marks, re-checked on every edit.
//
// A member marks bars where their signal SHOULD fire and bars where it should NOT. The marks live in the
// definition document itself (`meta.expectations`, `defSchema.validateMetaExpectations`):
//
//   { t, symbol, tf, output, expect }   t = the bar's own time as the chart holds it (never an index)
//
// Every edit re-runs them on the bars the chart already holds, through the ONE output-reading path
// (`engine/headlessCompute.js::computeHeadless`, handed in as `compute` so this module stays light). A
// failing mark names the bar's date, what was expected, what the edit gives, and, for a formula, every
// part of the condition with its value on that bar in H6's words (`engine/ast/whyFired.js`).
//
// ⛔ THREE ANSWERS, NEVER TWO. A mark on a bar this chart does not hold, on another symbol or another
// timeframe, or on a bar the indicator has no value for, is NOT CHECKED HERE, said by name. It is never
// counted as passed.
// ⛔ Nothing here fixes anything or blocks anything: it answers, and the caller shows the answer.
import { explainBar, explainLines } from '../../engine/ast/whyFired.js'
import { resolveInputs } from '../../engine/knobInputs'

export const MARK_STATUS = Object.freeze({ PASS: 'pass', FAIL: 'fail', NOT_CHECKED: 'not-checked' })

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The marks a document carries (a fresh array; `[]` when it carries none). */
export function marksOf(doc) {
  const list = doc && isObj(doc.meta) ? doc.meta.expectations : null
  return Array.isArray(list) ? list.filter(isObj) : []
}

/** `doc` carrying exactly `marks`. ⛔ No marks and none on the document: the SAME object, so a definition
 *  without marks is byte-identical to the one written before H5. No marks but some carried (a reopened
 *  document whose marks were all removed): the key is dropped, never left as `[]`. */
export function withMarks(doc, marks) {
  if (!doc || !isObj(doc)) return doc
  const list = Array.isArray(marks) ? marks : []
  const meta = isObj(doc.meta) ? doc.meta : null
  if (!list.length) {
    if (!meta || !Object.prototype.hasOwnProperty.call(meta, 'expectations')) return doc
    const { expectations: _drop, ...rest } = meta
    return { ...doc, meta: rest }
  }
  return { ...doc, meta: { ...(meta || {}), expectations: list.map((m) => ({ ...m })) } }
}

const sameBar = (a, b) => a.symbol === b.symbol && a.tf === b.tf && String(a.t) === String(b.t) && a.output === b.output

/** The marks with `mark` added (replacing one on the same bar, symbol, timeframe and output). */
export function addMark(marks, mark) {
  const list = Array.isArray(marks) ? marks : []
  return [...list.filter((m) => !sameBar(m, mark)), mark]
}

/** The marks without `mark`. */
export function removeMark(marks, mark) {
  return (Array.isArray(marks) ? marks : []).filter((m) => !sameBar(m, mark))
}

/** The mark for bar `index` of the chart's `bars`, keyed to the bar's own time. */
export function markFor({ bars, index, symbol, tf, output, expect }) {
  const bar = Array.isArray(bars) ? bars[index] : null
  if (!bar || bar.t === undefined || bar.t === null || !symbol || !tf || !output) return null
  return { t: bar.t, symbol: String(symbol), tf: String(tf), output: String(output), expect: !!expect }
}

/** A bar's time as a member reads it: `2026-03-05`, or `2026-03-05 14:30` for an intraday bar. */
export function barDate(t) {
  if (typeof t === 'number' && Number.isFinite(t)) {
    const ms = t > 1e12 ? t : t * 1000
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
  }
  const s = String(t == null ? '' : t)
  return s.length > 10 && s.includes('T') ? s.slice(0, 16).replace('T', ' ') : s.slice(0, 10)
}

const expectWords = (expect) => (expect ? 'should fire here' : 'should not fire here')

/** The tree an output is drawn from, for H6's clause-by-clause words; `null` where there is none to read. */
function treeOf(def, output) {
  const compute = def && isObj(def.compute) ? def.compute : null
  if (!compute || compute.kind !== 'ast') return null
  if (isObj(compute.trees)) return isObj(compute.trees[output]) ? compute.trees[output] : null
  const plots = Array.isArray(def.plots) ? def.plots.filter((p) => p && p.style !== 'hlines') : []
  const only = plots.length <= 1 && (!plots.length || plots[0].key === output)
  return only && isObj(compute.ast) ? compute.ast : null
}

/** Did the output fire on this bar? `true` / `false` / `null` (not known on this bar).
 *  A yes/no column (it holds 0 somewhere) answers NaN for a bar it does not know; a marker column (it
 *  holds no 0: a value where it draws, nothing elsewhere) answers NaN for a bar it did not mark. */
function firedAt(values, index) {
  return fireRule(values[index], values.some((x) => x === 0))
}

/** The ONE reading of "did it fire" for a value, given whether its column is a yes/no column. */
const fireRule = (v, yesNo) => (Number.isFinite(v) ? v !== 0 : (yesNo ? null : false))

/** The whole column read the way `firedAt` reads one bar: `true` / `false` / `null` per bar (G7 reads
 *  a signal's history through this, so a backtest and a mark never disagree on whether it fired). */
export function firedSeries(values) {
  const vals = values && typeof values.length === 'number' ? Array.from(values) : []
  const yesNo = vals.some((x) => x === 0)
  return vals.map((v) => fireRule(v, yesNo))
}

/**
 * Check every mark against `definition` on the chart's `bars`.
 * @param {object} definition  the document as the edit would leave it
 * @param {object[]} marks
 * @param {{bars: object[], symbol: string|null, tf: string|null, compute: Function|null}} chart
 *        `compute(definition, bars, opts)` is `computeHeadless`; `null` while it loads (every mark is then
 *        "not checked here", said so).
 * @returns {{results: object[], failing: object[], passing: number, notChecked: number}}
 *   each result `{mark, status, date, got, reason, lines}`.
 */
export function checkMarks(definition, marks, { bars = null, symbol = null, tf = null, compute = null } = {}) {
  const list = Array.isArray(marks) ? marks : []
  const rows = Array.isArray(bars) ? bars : []
  const byTime = new Map()
  rows.forEach((b, i) => { if (b && b.t !== undefined && b.t !== null) byTime.set(String(b.t), i) })
  let run = null
  const computed = () => {
    if (run) return run
    if (typeof compute !== 'function') {
      run = { reason: 'the check is still loading' }
      return run
    }
    try {
      const out = compute(definition, rows, {
        ...(tf ? { tf } : {}), ...(symbol ? { symbol: { ticker: symbol } } : {}),
      })
      run = out && Array.isArray(out.outputs) ? { outputs: out.outputs }
        : { reason: (out && out.refusal && (out.refusal.message || out.refusal.code)) || 'the indicator could not be computed here' }
    } catch (err) {
      run = { reason: String((err && err.message) || err || 'the indicator could not be computed here') }
    }
    return run
  }
  const results = list.map((mark) => {
    const date = barDate(mark.t)
    const base = { mark, date, got: null, lines: [] }
    if (mark.symbol !== symbol || mark.tf !== tf) {
      return { ...base, status: MARK_STATUS.NOT_CHECKED,
        reason: `marked on ${mark.symbol} ${mark.tf}, and this chart is ${symbol || 'no symbol'} ${tf || ''}`.trim() }
    }
    const index = byTime.has(String(mark.t)) ? byTime.get(String(mark.t)) : -1
    if (index < 0) {
      const span = rows.length ? ` (it holds ${barDate(rows[0].t)} to ${barDate(rows[rows.length - 1].t)})` : ''
      return { ...base, status: MARK_STATUS.NOT_CHECKED, reason: `this chart does not hold the bar ${date}${span}` }
    }
    const r = computed()
    if (!r.outputs) return { ...base, status: MARK_STATUS.NOT_CHECKED, reason: r.reason }
    const out = r.outputs.find((o) => o && o.key === mark.output)
    if (!out) {
      return { ...base, status: MARK_STATUS.FAIL, reason: `the indicator no longer has the output "${mark.output}"` }
    }
    const values = out.values || []
    // ⛔ a column with no value on any bar is an output that drew nothing here, never a "did not fire"
    if (!values.some((v) => Number.isFinite(v))) {
      return { ...base, status: MARK_STATUS.NOT_CHECKED, reason: `"${mark.output}" has no value on any bar of this chart` }
    }
    const got = firedAt(values, index)
    if (got === null) {
      return { ...base, status: MARK_STATUS.NOT_CHECKED, reason: `the indicator has no value on ${date}` }
    }
    if (got === mark.expect) return { ...base, status: MARK_STATUS.PASS, got, reason: null }
    let lines = []
    const tree = treeOf(definition, mark.output)
    if (tree) {
      try {
        lines = explainLines(explainBar(tree, rows, index, { inputs: resolveInputs(definition, {}) }))
      } catch { lines = [] }
    }
    return { ...base, status: MARK_STATUS.FAIL, got,
      reason: mark.expect ? 'expected it to fire, and it does not' : 'expected it not to fire, and it does', lines }
  })
  const failing = results.filter((r) => r.status === MARK_STATUS.FAIL)
  return {
    results,
    failing,
    passing: results.filter((r) => r.status === MARK_STATUS.PASS).length,
    notChecked: results.filter((r) => r.status === MARK_STATUS.NOT_CHECKED).length,
  }
}

/** The marks an edit BREAKS: failing after it, and not failing before it. */
export function newlyFailing(before, after) {
  const was = (before && Array.isArray(before.failing)) ? before.failing.map((r) => r.mark) : []
  return ((after && after.failing) || []).filter((r) => !was.some((m) => sameBar(m, r.mark)))
}

/** One line per result, for the transcript and the save confirmation. */
export function resultLine(r) {
  const head = `${r.date} (${r.mark.output}): ${expectWords(r.mark.expect)}`
  if (r.status === MARK_STATUS.PASS) return `${head} — passes.`
  if (r.status === MARK_STATUS.NOT_CHECKED) return `${head} — not checked here: ${r.reason}.`
  return `${head} — fails: ${r.reason}.`
}

/** A failing result with H6's lines beneath it, indented. */
export function failureLines(r) {
  return [resultLine(r), ...(r.lines || []).map((l) => `  ${l}`)]
}
