// What a screen is about, said at the end of each row's setup: how far the price is from the buy point or the 10-week
// line, or the growth or weekly volume that earned the stock its place. One fact a row; a screen about none of these says
// nothing there.
import { buyPointWords } from './setupLine'

const EPS = ['eps_yoy_last', 'eps_yoy_prior', 'eps_yoy_low_3', 'eps_accel_reports']
const SALES = ['sales_yoy_last', 'sales_yoy_low_3', 'sales_accel_reports', 'turned_profit_last']

/** 'buy', 'eps', 'sales', 'line', 'week' or null, from the screen's filters. The buy point is the one that moves with the price, so it leads. */
export function rowFact(filters) {
  const has = k => !!filters?.[k]
  if (has('base_pivot_dist_pct')) return 'buy'
  if (EPS.some(has)) return 'eps'
  if (SALES.some(has)) return 'sales'
  if (has('pct_vs_10wk')) return 'line'
  return has('weekly_vol_ratio') ? 'week' : null
}

/** The heading over it. */
export const FACT_HEAD = { buy: 'Buy point', eps: 'EPS growth', sales: 'Sales growth', line: '10-week line', week: 'Week volume' }

/** The column its words read, when the list does not ask for it already. */
const COLUMN = { eps: 'eps_yoy_last', sales: 'sales_yoy_last', line: 'pct_vs_10wk', week: 'weekly_vol_ratio' }
export const factColumns = fact => (COLUMN[fact] ? [COLUMN[fact]] : [])

// "+60%". Growth off a year-ago cent runs to thousands of percent and says only "a lot".
function growth(v) {
  if (!Number.isFinite(v)) return null
  if (v > 999) return '>999%'
  const n = Math.round(v)
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}%`
}

export function factWords(fact, row, now) {
  if (fact === 'buy') return buyPointWords(row, now)
  const v = row?.[COLUMN[fact]]
  if (fact === 'line') return !Number.isFinite(v) ? null : Math.abs(v) < 0.05 ? 'At the line' : `${Math.abs(v).toFixed(1)}% ${v < 0 ? 'below' : 'above'}`
  if (fact === 'week') return Number.isFinite(v) ? `${v.toFixed(1)}× avg` : null
  const said = growth(v)
  return said ? `${fact === 'eps' ? 'EPS' : 'Sales'} ${said}` : null
}
