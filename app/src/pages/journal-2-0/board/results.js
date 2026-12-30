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
