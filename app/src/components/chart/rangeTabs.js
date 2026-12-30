/* Range tabs: 1D 1W 1M 3M YTD 1Y 5Y All (Robinhood's and TradingView mobile's most-used chart control).
 *
 * ONE table answers "what does this range show": the interval it draws on and the window it frames. The phone chart
 * (pages/charts/mobile/MobileRangeTabs + MobileChartsApp) uses it, and so can any other surface (the stock page): the
 * module is plain data plus pure functions, no React and no chart.
 *
 *   key   interval  window
 *   1D    5m        the latest session (pre and post market included when the chart shows them)
 *   1W    30m       the latest 5 sessions
 *   1M    1h        one calendar month back from the newest bar
 *   3M    1D        three months back
 *   YTD   1D        from 1 January of the newest bar's year
 *   1Y    1D        twelve months back
 *   5Y    1W        five years back
 *   All   1M        every bar
 *
 * Three of the eight share the daily interval on purpose: a member on the daily chart moves between 3M, YTD and 1Y
 * with no fetch at all (the loaded bars are reframed), which is the switch a member makes most.
 *
 * The WINDOW is counted in bars of the range's own interval, from the rows the chart has (`rangeBarCount`), so the frame
 * is exact for any symbol and session (a half day, a holiday week, extended hours on or off). A window that reaches
 * before the first loaded row is counted at the rows' own spacing, the way the desktop range bar does it: a young
 * listing keeps normal candle widths with blank space to the left, and deeper history fills it as it arrives.
 */
import { etDateOf } from './barTime'
import { MIN_RANGE_BARS } from './rangeSpan'

export const RANGE_TABS = Object.freeze([
  Object.freeze({ key: '1D', label: '1D', name: '1 day', tf: '5', sessions: 1 }),
  Object.freeze({ key: '1W', label: '1W', name: '1 week', tf: '30', sessions: 5 }),
  Object.freeze({ key: '1M', label: '1M', name: '1 month', tf: '60', months: 1 }),
  Object.freeze({ key: '3M', label: '3M', name: '3 months', tf: 'D', months: 3 }),
  Object.freeze({ key: 'YTD', label: 'YTD', name: 'Year to date', tf: 'D', ytd: true }),
  Object.freeze({ key: '1Y', label: '1Y', name: '1 year', tf: 'D', months: 12 }),
  Object.freeze({ key: '5Y', label: '5Y', name: '5 years', tf: 'W', months: 60 }),
  Object.freeze({ key: 'ALL', label: 'All', name: 'All time', tf: 'M', all: true }),
])

const BY_KEY = new Map(RANGE_TABS.map((r) => [r.key, r]))

/** The range for a key, or null for anything else (a stored value from an older build reads as "no range"). */
export function rangeSpec(key) {
  return (typeof key === 'string' && BY_KEY.get(key)) || null
}

/** The interval (timeframe code) a range draws on; null for an unknown key. */
export function rangeTf(key) {
  return rangeSpec(key)?.tf ?? null
}

/** The range a timeframe switch to `key` means for a chart now on `tf`:
 *  `{ tf, switchTf }`, where `switchTf` says the interval changes (the frame is applied when the new rows land) and
 *  false means the loaded rows are reframed at once. null for an unknown key. */
export function planRange(key, tf) {
  const r = rangeSpec(key)
  if (!r) return null
  return { key: r.key, tf: r.tf, switchTf: String(tf) !== r.tf }
}

/** A range is shown as the active tab only while the chart is on that range's interval: after a pick from the
 *  timeframe sheet the tabs show no range rather than one the chart is not drawing. */
export function activeRange(key, tf) {
  const r = rangeSpec(key)
  return r && String(tf) === r.tf ? r.key : null
}

// ── the window, in bars ─────────────────────────────────────────────────────

/** A row's time as epoch ms: unix seconds or ms, an ISO date or date-time, or a business-day object. */
export function rowMs(row) {
  const v = row && typeof row === 'object' && !(row instanceof Date) ? (row.t ?? row.time) : row
  if (v == null) return NaN
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v
  if (typeof v === 'object' && Number.isFinite(v.year)) return Date.UTC(v.year, (v.month || 1) - 1, v.day || 1)
  const s = String(v)
  return Date.parse(s.length <= 10 ? `${s}T00:00:00Z` : s)
}

/** The ET trading date of a row (intraday rows are UTC instants; a date string is its own date). */
function etDayOfRow(row) {
  const v = row && typeof row === 'object' ? (row.t ?? row.time) : row
  if (typeof v === 'string' && v.length <= 10) return v
  const ms = rowMs(row)
  return Number.isFinite(ms) ? etDateOf(Math.floor(ms / 1000)) : null
}

/** The window's left edge (epoch ms) for a months / YTD range, counted back from the newest bar's date. */
export function rangeCutoffMs(key, lastMs) {
  const r = rangeSpec(key)
  if (!r || !Number.isFinite(lastMs)) return NaN
  if (r.all) return -Infinity
  const d = new Date(lastMs)
  if (r.ytd) return Date.UTC(d.getUTCFullYear(), 0, 1)
  if (r.months) return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - r.months, d.getUTCDate())
  return NaN
}

/** How many bars of `rows` (oldest first, the range's own interval) the range shows. 0 when it cannot say. */
export function rangeBarCount(key, rows) {
  const r = rangeSpec(key)
  const n = Array.isArray(rows) ? rows.length : 0
  if (!r || n === 0) return 0
  if (r.all) return n
  if (r.sessions) {
    // walk back from the newest row, counting distinct ET dates; stop at the first row of one session too many
    let seen = 0
    let prev = null
    for (let i = n - 1; i >= 0; i--) {
      const day = etDayOfRow(rows[i])
      if (day !== prev) {
        seen += 1
        prev = day
        if (seen > r.sessions) return n - 1 - i
      }
    }
    return n
  }
  const lastMs = rowMs(rows[n - 1])
  const cutoff = rangeCutoffMs(key, lastMs)
  if (!Number.isFinite(cutoff)) return 0
  // first row at or after the cutoff (rows are oldest first)
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rowMs(rows[mid]) >= cutoff) hi = mid
    else lo = mid + 1
  }
  // (YTD in the year's first sessions: never fewer steps back than a range button frames on the desktop chart, ./rangeSpan)
  if (lo > 0) return r.ytd ? Math.max(n - lo, MIN_RANGE_BARS + 1) : n - lo
  // the window reaches before the first loaded row: count it at the rows' own spacing (blank space to the left)
  const firstMs = rowMs(rows[0])
  if (n < 2 || !(lastMs > firstMs) || !(firstMs > cutoff)) return n
  const perBar = (lastMs - firstMs) / (n - 1)
  return Math.max(n, Math.round((lastMs - cutoff) / perBar) + 1)
}

// ── the member's last range (Robinhood remembers it) ────────────────────────

export const RANGE_STORAGE_KEY = 'uct.charts.mobileRange'
/** The stock page's own last range (Lane R1 #3): a surface of its own, so a pick there never moves the phone chart's. */
export const STOCK_PAGE_RANGE_KEY = 'uct.stockPage.range'

const LS = () => (typeof localStorage !== 'undefined' ? localStorage : null)

export function loadRange(storage = LS()) {
  try { return rangeSpec(storage?.getItem(RANGE_STORAGE_KEY))?.key ?? null } catch { return null }
}

export function saveRange(key, storage = LS()) {
  try {
    if (rangeSpec(key)) storage?.setItem(RANGE_STORAGE_KEY, key)
    else storage?.removeItem(RANGE_STORAGE_KEY)
  } catch { /* private mode: the range is not remembered */ }
}

// The stock page's pair. Written out with its own constant (not a key parameter) so the persistence census
// (lib/persistence/persistenceManifest.test.js) resolves every key at the storage call itself.
export function loadStockPageRange(storage = LS()) {
  try { return rangeSpec(storage?.getItem(STOCK_PAGE_RANGE_KEY))?.key ?? null } catch { return null }
}

export function saveStockPageRange(key, storage = LS()) {
  try {
    if (rangeSpec(key)) storage?.setItem(STOCK_PAGE_RANGE_KEY, key)
    else storage?.removeItem(STOCK_PAGE_RANGE_KEY)
  } catch { /* private mode: the range is not remembered */ }
}
