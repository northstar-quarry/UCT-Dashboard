// app/src/components/chart/engine/alertMarks.js
//
// ⭐⭐ (2026-12-12, alerts that fire when the chart says) WHERE THE CHART SHOWS AN ALERT OPTION'S SIGNAL, bar by bar.
//
// ONE rule per option kind, read off the columns the chart draws (never rounded: `indicators.js` rounds nothing):
//
//   * a LEVEL rule on a line (`above`, `below`, `cross_above`, `cross_below`, `cross_zero`, `touch_upper`,
//     `touch_lower`): TradingView's "once per bar close" reading of the plotted values. A crossing needs the bar
//     before to hold a value (`ta.crossover` is false on `na`), and the bar before was on or under the level.
//   * an EVENT rule on a marker / arrow / alertcondition output (`is_true`, `becomes_true`, `becomes_false`): the
//     bars the chart DRAWS the mark on, by the marker painter's own predicate (`marks`, imported by
//     `markerPrimitive.js` from here so the two can never disagree). A bar with no mark is "not marked", never
//     unknown: a marker column's null means nothing is drawn there.
//   * a CONDITION rule on a formula's yes/no output: the same three policies on the {0, 1, NaN} column under the
//     P0 transition contract (an unknown bar before never makes an edge).
//
// The server's alert lane is held equal to this, bar for bar, by `tests/test_alert_chart_parity.py`, which runs
// this module (and the chart's own programs) in node on the same bars as the evaluator.

/** Does this column value mark its bar? Pine's rule for `plotshape`/`plotchar` (drawn where neither `na` nor
 *  `false`), read as `> 0` so `plotarrow`'s down-arrows (negative) are never an up-event. */
export const marks = (v) => Number.isFinite(v) && v > 0

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export const LEVEL_CONDITIONS = Object.freeze(['above', 'below', 'cross_above', 'cross_below', 'cross_zero',
  'touch_upper', 'touch_lower'])
export const EVENT_POLICIES = Object.freeze(['is_true', 'becomes_true', 'becomes_false'])

/** Is the level rule met on bar `i`? `level(i)` is the right-hand side on that bar (a constant, or a band). */
function levelAt(condition, col, i, level) {
  const cur = num(col[i])
  if (cur === null) return false
  const t = level(i)
  if (condition === 'above') return t !== null && cur > t
  if (condition === 'below') return t !== null && cur < t
  if (condition === 'touch_upper') return t !== null && cur >= t
  if (condition === 'touch_lower') return t !== null && cur <= t
  const prev = i > 0 ? num(col[i - 1]) : null
  if (prev === null) return false
  if (condition === 'cross_zero') return (prev <= 0 && cur > 0) || (prev >= 0 && cur < 0)
  if (t === null) return false
  if (condition === 'cross_above') return prev <= t && cur > t
  if (condition === 'cross_below') return prev >= t && cur < t
  throw new Error(`${JSON.stringify(condition)} is not a level rule`)
}

/**
 * The bars on which the chart shows the signal an alert option names.
 *
 * @param {ArrayLike<number|null>} column the plotted column, one value per bar
 * @param {object} rule `{kind: 'level', condition, threshold, operand?}` (`operand`: a column the level is read
 *   from on each bar, a band), `{kind: 'event', policy}` (a drawn mark), or `{kind: 'condition', policy}` (a
 *   formula's yes/no)
 * @returns {number[]} bar indices, ascending
 */
export function chartSignalBars(column, rule) {
  const n = column && typeof column.length === 'number' ? column.length : 0
  const out = []
  if (!rule || !n) return out
  if (rule.kind === 'level') {
    const fixed = num(rule.threshold)
    const level = rule.operand ? (i) => num(rule.operand[i]) : () => fixed
    for (let i = 0; i < n; i += 1) if (levelAt(rule.condition, column, i, level)) out.push(i)
    return out
  }
  if (rule.kind === 'event' || rule.kind === 'condition') {
    if (!EVENT_POLICIES.includes(rule.policy)) throw new Error(`${JSON.stringify(rule.policy)} is not an event policy`)
    // a mark: drawn or not (never unknown); a condition: 1, 0 or unknown (NaN)
    const at = rule.kind === 'event'
      ? (i) => (marks(column[i]) ? 1 : 0)
      : (i) => { const v = num(column[i]); return v === null ? null : (v > 0.5 ? 1 : 0) }
    for (let i = 0; i < n; i += 1) {
      const cur = at(i)
      if (cur === null) continue
      if (rule.policy === 'is_true') { if (cur === 1) out.push(i); continue }
      const prev = i > 0 ? at(i - 1) : null
      if (prev === null) continue
      if (rule.policy === 'becomes_true' && prev === 0 && cur === 1) out.push(i)
      if (rule.policy === 'becomes_false' && prev === 1 && cur === 0) out.push(i)
    }
    return out
  }
  throw new Error(`${JSON.stringify(rule.kind)} is not an alert rule kind`)
}
