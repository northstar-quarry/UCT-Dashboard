// "Results": the headline figures side by side in one card. Each is a number the catalogue already has, asked for with
// that widget's own plan, so the strip and the widget of the same name can never disagree. The member picks which show
// (the widget's settings, `opts.figs`); they always stand in this order.
const fig = (id, type, label, first = false) => Object.freeze({ id, type, label, first })
export const FIGURES = Object.freeze([
  fig('net_pnl', 'net-pnl', 'Net P&L', true),
  fig('win_rate', 'win-rate', 'Win rate', true),
  fig('profit_factor', 'profit-factor', 'Profit factor', true),
  fig('expectancy', 'expectancy', 'Expectancy', true),
  fig('avg_win', 'avg-win-loss', 'Average win', true),
  fig('avg_loss', 'avg-win-loss', 'Average loss', true),
  fig('max_drawdown', 'max-drawdown', 'Max drawdown', true),
  fig('payoff', 'avg-win-loss', 'Payoff ratio'),
  fig('expectancy_r', 'expectancy', 'Expectancy (R)'),
  fig('total_r', 'total-r', 'Total R'),
  fig('best_trade', 'best-worst', 'Best trade'),
  fig('worst_trade', 'best-worst', 'Worst trade'),
  fig('avg_hold_days', 'avg-hold', 'Average hold (days)'),
  fig('profitable_days_pct', 'profitable-days', 'Profitable days'),
  fig('fees', 'gross-net', 'Fees'),
  fig('day_sharpe', 'sharpe', 'Sharpe ratio (per day)'),
])
export const FIRST_FIGURES = Object.freeze(FIGURES.filter(f => f.first).map(f => f.id))

export const RESULTS = Object.freeze({
  id: 'results', name: 'Results', group: 'Performance', w: 12, h: 3, minW: 4, minH: 2, icon: 'equity', strip: true,
  blurb: 'Your headline figures side by side: net P&L, win rate, profit factor, expectancy and more. Pick which ones show.',
})

// A column needs its words and this much beside them; the figure rows stand this far apart (Board.module.css, `.strip`).
const BESIDE = 16
const HIDDEN_EDGE = 15
const BETWEEN = 12
const FOOT = 12
/** How a strip stands in its card. `figs`: how wide each figure's words are (its name, then what is under it), `big`: how
 *  large its figures may be, `long`: the letters of the longest one. Every name, count and date has room: all figures side
 *  by side where they fit, else four to a row, else two. A card too short for the rows leaves out the line under the
 *  figures (`brief`) and stands as many side by side as the names have room for; one too short even for that scrolls.
 *  `height` 0 is a card as tall as what it says. */
export function stripFit({ width, height, figs, big, long }) {
  const n = figs.length
  const most = Math.min(n, 8)
  const roomFor = (words) => Math.floor((width + HIDDEN_EDGE) / (Math.max(1, ...words) + BESIDE))
  const room = roomFor(figs.flat())
  const cols = width <= 430 ? Math.min(n, 2) : room >= most ? most : Math.min(n, room >= 4 ? 4 : 2)
  const rows = Math.ceil(n / cols)
  const own = (width + HIDDEN_EDGE) / cols - BESIDE
  const two = figs.some(([, a = 0, b = 0]) => b > 0 && a + b + 4 > own)
  const figure = Math.min(big || 23, Math.max(14, (width / cols - 28) / ((long || 8) * 0.6)))
  const row = 39 + 1.2 * figure + (two ? 16 : 0)
  if (!height || rows * row + (rows - 1) * BETWEEN <= height - FOOT + 1) return { cols, brief: false }
  return { cols: Math.min(most, Math.max(2, roomFor(figs.map(f => f[0])))), brief: true }
}

/** The figures one strip shows. Anything stored that is not a known figure is passed over; none left is the first seven. */
export function figuresOf(widget) {
  const picked = Array.isArray(widget?.opts?.figs) ? FIGURES.filter(f => widget.opts.figs.includes(f.id)) : []
  return picked.length ? picked : FIGURES.filter(f => f.first)
}
/** What to store when a figure is ticked or cleared: nothing for the first seven, and never an empty strip. */
export function figuresPatch(widget, id, on) {
  const now = figuresOf(widget).map(f => f.id)
  const next = FIGURES.map(f => f.id).filter(f => (f === id ? on : now.includes(f)))
  if (!next.length) return null
  return { figs: next.length === FIRST_FIGURES.length && next.every((f, i) => f === FIRST_FIGURES[i]) ? undefined : next }
}
/** The key the answer of one of the catalogue's widgets comes back under. */
export const stripKey = (widget, type) => `${widget.id}:${type}`
/** The widgets a strip needs the answers of, each once. */
export const stripTypes = widget => [...new Set(figuresOf(widget).map(f => f.type))]
