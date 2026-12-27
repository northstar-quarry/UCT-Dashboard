// What a screen is about, said at the end of each row's setup: how far the price is from the buy point, or the growth
// that earned the stock its place. One fact a row; a screen about none of these says nothing there.
import { buyPointWords } from './setupLine'

const EPS = ['eps_yoy_last', 'eps_yoy_prior', 'eps_yoy_low_3', 'eps_accel_reports']
const SALES = ['sales_yoy_last', 'sales_yoy_low_3', 'sales_accel_reports', 'turned_profit_last']

/** 'buy', 'eps', 'sales' or null, from the screen's filters. The buy point is the one that moves with the price, so it leads. */
export function rowFact(filters) {
  const has = k => !!filters?.[k]
  if (has('base_pivot_dist_pct')) return 'buy'
  if (EPS.some(has)) return 'eps'
  return SALES.some(has) ? 'sales' : null
}

/** The heading over it. */
export const FACT_HEAD = { buy: 'Buy point', eps: 'EPS growth', sales: 'Sales growth' }

/** The column its words read, when the list does not ask for it already. */
export const factColumns = fact => (fact === 'eps' ? ['eps_yoy_last'] : fact === 'sales' ? ['sales_yoy_last'] : [])

// "+60%". Growth off a year-ago cent runs to thousands of percent and says only "a lot".
function growth(v) {
  if (!Number.isFinite(v)) return null
  if (v > 999) return '>999%'
  const n = Math.round(v)
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}%`
}

export function factWords(fact, row, now) {
  if (fact === 'buy') return buyPointWords(row, now)
  const said = growth(fact === 'eps' ? row?.eps_yoy_last : fact === 'sales' ? row?.sales_yoy_last : null)
  return said ? `${fact === 'eps' ? 'EPS' : 'Sales'} ${said}` : null
}
