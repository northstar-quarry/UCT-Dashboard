// What a screen is about, said at the end of each row's setup: how far the price is from the buy point (a buy-point screen,
// and a screen for one pattern that has one: every row there would otherwise only repeat the pattern's name), how many of the
// ready-made lists it is on, how its group moves today, the 10-week line or the 20-day average, or the growth or weekly volume that earned the stock its
// place. One fact a row; a screen about none of these says nothing there.
import { fmtChg } from './rowNumbers'
import { buyPointWords } from './setupLine'

const EPS = ['eps_yoy_last', 'eps_yoy_prior', 'eps_yoy_low_3', 'eps_accel_reports']
const SALES = ['sales_yoy_last', 'sales_yoy_low_3', 'sales_accel_reports', 'turned_profit_last']

// The pattern a screen asks for has a buy point of its own (the server marks those in the Base Structure filter's options).
const patternHasPivot = (filters, metaFilters) => {
  const want = filters?.base_structure
  return want?.op === 'contains' && !!(metaFilters || []).find(f => f?.key === 'base_structure')?.presets?.find(p => p.value === want.value)?.pivot
}

// A pullback to the 20-day average has no buy point: how far the price is from that average is its news.
const isPullback = filters => filters?.base_structure?.op === 'contains' && filters.base_structure.value === ',ema-crossback,'

/** 'buy', 'lists', 'group', 'eps', 'sales', 'line', 'avg20', 'week' or null, from the screen's filters. The buy point is the one that moves with the price, so it leads. */
export function rowFact(filters, metaFilters = null) {
  const has = k => !!filters?.[k]
  if (has('base_pivot_dist_pct') || patternHasPivot(filters, metaFilters)) return 'buy'
  if (has('on_lists')) return 'lists'
  if (has('group_chg_1d') || has('vs_group_1d')) return 'group'
  if (EPS.some(has)) return 'eps'
  if (SALES.some(has)) return 'sales'
  if (has('pct_vs_10wk')) return 'line'
  if (has('pct_vs_ema20') || isPullback(filters)) return 'avg20'
  return has('weekly_vol_ratio') ? 'week' : null
}

/** The heading over it. */
export const FACT_HEAD = { buy: 'Buy point', lists: 'Lists', group: 'Its group', eps: 'EPS growth', sales: 'Sales growth', line: '10-week line', avg20: '20-day avg', week: 'Week volume' }

/** The column its words read, when the list does not ask for it already. */
const COLUMN = { lists: 'on_lists', group: 'group_chg_1d', eps: 'eps_yoy_last', sales: 'sales_yoy_last', line: 'pct_vs_10wk', avg20: 'pct_vs_ema20', week: 'weekly_vol_ratio' }
export const factColumns = fact => (COLUMN[fact] ? [COLUMN[fact]] : [])

// "+60%". Growth off a year-ago cent runs to thousands of percent and says only "a lot".
function growth(v) {
  if (!Number.isFinite(v)) return null
  if (v > 999) return '>999%'
  const n = Math.round(v)
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}%`
}

/** What a row says when it has no value for the screen's number: a dash in the number's place, so no row looks like another kind. */
export const NO_FACT = '—'

export function factWords(fact, row, now, structures) {
  if (fact === 'buy') return buyPointWords(row, now, structures)
  const v = row?.[COLUMN[fact]]
  if (fact === 'lists') return Number.isFinite(v) ? `${v} list${v === 1 ? '' : 's'}` : null
  if (fact === 'line' || fact === 'avg20') return !Number.isFinite(v) ? null : Math.abs(v) < 0.05 ? (fact === 'line' ? 'At the line' : 'At the avg') : `${Math.abs(v).toFixed(1)}% ${v < 0 ? 'below' : 'above'}`
  if (fact === 'group') return Number.isFinite(v) ? `Group ${fmtChg(v)}` : null
  if (fact === 'week') return Number.isFinite(v) ? `${v.toFixed(1)}× avg` : null
  const said = growth(v)
  return said ? `${fact === 'eps' ? 'EPS' : 'Sales'} ${said}` : null
}
