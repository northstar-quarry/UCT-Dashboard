// app/src/components/chart/legend/legendRows.js
//
// ─── ONE LEGEND ROW PER NAME AN INDICATOR PRINTS ────────────────────────────
//
// `readout.legendChips` answers per PLOT, and it has to: the line-end tags, the
// info values and each popover are all per plot. A legend ROW is a different
// question. A member script names every one of its plots with the script's own
// name (`BuilderSheet` gives a plot `legend: {decimals}` and no label), so a
// script with 2 drawn averages and 21 hidden fill anchors printed 22 rows that
// all read "Uncharted Clouds" (owner, 2026-11-16: "need that to just be ONE").
//
// THE RULE, for the chips of one instance that print the same name:
//   - they are ONE row, led by the first plot that is drawn (and, among those, the
//     first that computed a value: a row led by an all-blank plot would wear that
//     plot's "no value on these bars" notice while its sibling prints a number);
//   - the other drawn plots ride on that row as extra values (`more`);
//   - a plot that is hidden while a sibling is drawn gets nothing: it is the
//     author's scaffolding (a `display.none` fill anchor, a colour-rule column),
//     and its eye could only ever hide the whole indicator;
//   - when the whole indicator is hidden, one hidden row stays: the way back.
//
// Plots that print DIFFERENT names (MACD and SIG, Ichimoku's TK and KJ) are not
// touched: the name is what tells those rows apart, so they stay rows.
//
// Pure, and it never copies a chip: a row's `chip` IS the `legendChips` row, so
// every handler and key downstream addresses the same plot it always did.

/** The most values one row prints (its own plus `more`); the rest fold into `+N`.
 *  (2026-12-19, the owner's 7-band ATR% cloud read "+1" where Deepvue prints all seven: TradingView prints every plot's
 *  value. Ten holds a seven-band cloud, Ichimoku's five and a three-line channel with room to spare.) */
export const LEGEND_ROW_VALUES_MAX = 10

/** The most characters of an output's own name printed before its value on a shared legend row. */
// (2026-12-19, dev asks M029, L027: 'Previous day hi…' cut a 17-letter name that fits) 16 -> 24
const VALUE_NAME_MAX = 24
export const shortValueName = (n) => (n.length > VALUE_NAME_MAX ? `${n.slice(0, VALUE_NAME_MAX - 1).trimEnd()}\u2026` : n)

/** (2026-12-17) SEVERAL VALUES ON ONE ROW SAY WHICH IS WHICH, when every one of them has a name of its own and no two share it
 *  (a script's outputs, `readout.js` `plotName`). A row whose values are unnamed prints as it always did. (2026-12-21) ...and
 *  ONE value says which line it is when its indicator draws other named lines elsewhere (`plotNameAlone`, `readout.js`).
 *  ⭐ (2026-12-22, dev asks N452, X062) ONE RULE FOR BOTH ROWS: the price chart's row (`IndicatorChip`) named its values and
 *  a pane's own row (`LegendRow`) did not, so a MACD in its pane read "SMA MACD -1.85 -0.23 1.62".
 *  ⭐ (2027-01-01) THE LEADING VALUE MAY WEAR THE ROW'S OWN NAME. One output called what its indicator is called ("Swing
 *  Score" in "Swing Score") left all five values bare: "Swing Score 6.97 0.66 0.66 0.66 7". Its name is already printed at
 *  the head of the row, so as the first value it needs none, and the others keep theirs (`leadName`).
 *  @param {string[]} names  the row's own value's name, then each further value's */
export const rowNamesItsValues = (names, alone = false) => (names.length > 1 || alone === true)
  && names.every((n, i) => Boolean(n) || (i === 0 && names.length > 1)) && new Set(names).size === names.length

/** The leading value's own name as a row prints it: '' when the row already opens with that name. */
export const leadName = (name, label) => (typeof name === 'string' && name !== label ? name : '')

const NO_MORE = Object.freeze([])

/**
 * @param {object[]} chips  `readout.legendChips` rows, in stack order: the whole chart's
 *   or one pane's. A pane is chosen per INSTANCE (`chipPaneHost`), so an instance's plots
 *   are always drawn together and the two lists group the same way.
 * @returns {{chip: object, more: object[]}[]} rows, ordered by each row's first plot
 */
export function legendRows(chips) {
  const groups = []
  const byKey = new Map()
  for (const c of (Array.isArray(chips) ? chips : [])) {
    if (!c) continue
    // Nothing to group on: the row stands alone.
    if (typeof c.instanceId !== 'string' || !c.instanceId) { groups.push([c]); continue }
    const key = `${c.instanceId}\u0000${c.label}`
    const g = byKey.get(key)
    if (g) g.push(c)
    else { const made = [c]; byKey.set(key, made); groups.push(made) }
  }
  return groups.map((members) => {
    if (members.length === 1) return { chip: members[0], more: NO_MORE }
    const drawn = members.filter((m) => m.hidden !== true)
    if (!drawn.length) return { chip: members[0], more: NO_MORE }
    const lead = drawn.find((m) => m.computed !== false) || drawn[0]
    return { chip: lead, more: drawn.length > 1 ? drawn.filter((m) => m !== lead) : NO_MORE }
  })
}

/**
 * ⭐ (2026-12-12, lane V) THE ROWS OF THE PRICE CHART'S OWN LEGEND: what draws there, and every indicator the member has switched
 * off, wherever it draws. A pane of its own goes when its indicator is hidden, and no other pane lists a hidden row.
 * ⚰️ So a hidden RSI left no trace on the chart once the "Undo" message had faded: the only way back was the settings window.
 *
 * ⛔ THE INDICATOR'S OWN SWITCH, not the chip's `hidden`: that is also true for ONE output turned off inside an indicator that is
 * still in its pane, and a "Show" on such a row would switch the whole indicator off.
 * One row for each such indicator, not one per output: there is one thing to bring back.
 *
 * @param chips     the legend's chips, one per row
 * @param hostOf    chip → its pane's key, null on the price chart (`chipPaneHost`)
 * @param isOff     instance id → whether the member switched the indicator off
 */
export function priceStackChips(chips, hostOf, isOff) {
  const listed = new Set()
  return (Array.isArray(chips) ? chips : []).filter((c) => {
    if (!c) return false
    if (hostOf(c) == null) return true
    if (c.hidden !== true || !isOff(c.instanceId) || listed.has(c.instanceId)) return false
    listed.add(c.instanceId)
    return true
  })
}
