// ⭐⭐ (2026-12-17, dev asks K004, K017, K006: "the stats table is squeezed into the small equity pane in tiny text", "placed
// inside the small RSI pane and covers part of the line") WHICH PANE AN INDICATOR'S TABLES STAND IN.
//
// An indicator draws its tables in the pane it draws in. One that draws in SEVERAL (a backtest: averages and marks on the
// price chart, an equity curve under it) took the pane of its first visible series in declaration order, so a results
// table landed in whichever small pane the script happened to declare first and was shrunk to fit it.
// The rule: a series of the indicator on the PRICE chart's pane wins (the tallest pane, and where its marks are); else the
// first visible series' pane, as before; else its first series'. An indicator with one pane is untouched.

const visible = (b) => !!b && !!b.series && (typeof b.series.options !== 'function' || (b.series.options() || {}).visible !== false)
const paneOf = (s) => (s && typeof s.getPane === 'function' ? s.getPane() : null)

/**
 * @param {{series: object}[]} mine   the instance's bindings that hold a series (a pane anchor included), in order
 * @param {object|null} mainPane      the price chart's pane object (`candleSeries.getPane()`)
 * @returns {{series: object}|undefined} the binding whose pane the tables stand in
 */
export function tablePaneBinding(mine, mainPane) {
  const list = Array.isArray(mine) ? mine : []
  const shown = list.filter(visible)
  const onPrice = mainPane ? shown.find((b) => paneOf(b.series) === mainPane) : undefined
  return onPrice || shown[0] || list[0]
}
