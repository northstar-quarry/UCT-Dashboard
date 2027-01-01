/** The names of the cards on "My metrics", what each one explains behind its "?", and the days a card can look at. */

export const METRIC_NAMES = {
  consistency: 'Consistency',
  risk_ratios: 'Sharpe, Sortino and Calmar',
  payoff_kelly: 'Payoff and Kelly',
  time_intel: 'Time of day and week',
  risk_per_trade: 'Risk per trade',
  period_compare: 'Now and the period before',
  fees_drag: 'Fees',
  size_buckets: 'Results by size',
  monte_carlo: 'The next 100 trades',
  dividends: 'Dividends and interest',
}

export const METRIC_HELP = {
  consistency: 'How many of your days end with a gain, how far apart your days are, and how much of all you gain comes from your very best days.',
  risk_ratios: 'What your account returned for the ups and downs it took, worked out for a year. Sharpe counts every swing, Sortino only the losing ones, Calmar the deepest drawdown.',
  payoff_kelly: 'The payoff ratio is your average win divided by your average loss. Kelly is the share of the account that your record would put at risk; many traders use half of it or less.',
  time_intel: 'Your results by the hour and the weekday you got out, and by how long you held.',
  risk_per_trade: 'The dollars between your entry and your stop. For a trade without a stop it is worked out from its result in R, where that is known. For an option trade that you closed in the Journal it is the most it could lose.',
  period_compare: 'Each period beside the one before it. The dates you choose for the page do not change this card.',
  fees_drag: 'What commissions and fees took from your results.',
  size_buckets: 'Your trades in four groups of the same number of trades, from the smallest to the largest at entry.',
  monte_carlo: 'Your own past trades, drawn at random 100 at a time and 1,000 times over. It shows what the next 100 could bring if you trade as you did, not what they will bring.',
  dividends: 'What your broker paid you. The dates you choose for the page do not change this card.',
}

/** These cards have dates of their own. */
export const OWN_DATES = ['period_compare', 'dividends']

/** '' = the page's own dates; the others are for one card or one KPI (the server's `key@period`). */
export const PERIODS = [
  { value: '', label: 'Dates of the page' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'ytd', label: 'This year' },
  { value: 'all', label: 'All time' },
]
export const periodWords = (value) => (value ? PERIODS.find((x) => x.value === value)?.label || null : null)

/** What a formula may use, in words (the server's own list says which there are). */
export const VARIABLES = {
  net_pnl: 'Net P&L, after fees', gross_pnl: 'P&L before fees', fees: 'Fees', trades: 'Trades', wins: 'Wins', losses: 'Losses', win_rate: 'Win rate, 0 to 1',
  avg_win: 'Average win', avg_loss: 'Average loss', payoff: 'Payoff ratio, average win ÷ average loss', profit_factor: 'Profit factor', expectancy: 'Expectancy, net P&L per trade',
  days_traded: 'Days with a trade', profitable_days: 'Days with a gain', avg_true_r: 'Average R', max_drawdown: 'Max drawdown',
}
const DOLLARS = /\b(net_pnl|gross_pnl|fees|avg_win|avg_loss|expectancy|max_drawdown)\b/
/** Does this formula work with dollars? Privacy mode then hides its result. */
export const isDollars = (formula) => DOLLARS.test(formula || '')
