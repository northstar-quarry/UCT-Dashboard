/** What a report can hold and the time it can be about. The window that makes one (GenerateReportModal) writes these into its
 *  address and the page (ReportPage) reads them from there, so a key never changes. */
import { todayET } from './calendar'

export const REPORT_PERIODS = Object.freeze([['week', 'This week'], ['month', 'This month'], ['last-month', 'Last month'], ['ytd', 'This year'], ['all', 'All time']])

export const REPORT_PARTS = Object.freeze([
  ['summary', 'Summary'], ['equity', 'Equity curve'], ['dow', 'By weekday'], ['hourly', 'By hour'],
  ['bySetup', 'By setup'], ['bySymbol', 'By symbol'], ['daily', 'Day by day'], ['trades', 'Every trade'],
])

const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10)
/** The days of a period, from its first to `today` (the day in New York); "all" has no ends. */
export function periodRange(period, today = todayET()) {
  const [y, month, d] = today.split('-').map(Number)
  const m = month - 1
  switch (period) {
    case 'week': return { from: iso(y, m, d - ((new Date(Date.UTC(y, m, d)).getUTCDay() + 6) % 7)), to: today }
    case 'month': return { from: iso(y, m, 1), to: today }
    case 'last-month': return { from: iso(y, m - 1, 1), to: iso(y, m, 0) }
    case 'ytd': return { from: iso(y, 0, 1), to: today }
    default: return { from: null, to: null }
  }
}
