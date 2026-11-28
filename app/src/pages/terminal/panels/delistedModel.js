// DLST's pure half (2026-11-28): the delisted names the site keeps charts for. No React.
//
// api/routers/delisted.py over api/services/delisted_registry.py (paid: 402 "The delisted registry requires a paid
// plan", 401 signed out; no feature flag):
//   GET /api/delisted/list    every entry, A to Z by key: { count, results: [{ ticker, provider_symbol, name, sector,
//                             industry, delisted_date, first_date, last_date, reason, source, bare_live }] }
//                             (about 6,200 names, ~1.7 MB: read once per panel, never polled)
//   GET /api/delisted/{SYM}   one entry ({..., delisted: true}) or { ticker, delisted: false }
// The registry is metadata only (from the market-data provider's reference data: ~6,000 US common stocks delisted
// since 2004, plus a few hand-written older names). The bars come from the chart's own path.
//
// ⛔ `first_date` is a FETCH CLAMP, not a fact: an entry without one gets 1990-01-01. It is never shown.
// ⛔ The key can differ from the symbol it traded under (a reused symbol: Bear Stearns is BSC-OLD because BSC is a
// live fund today). Both are shown where they differ.

export const DLST_CODE = 'DLST'
export const DLST_WHAT = 'The delisted list'
export const DLST_SOURCE = "UCT's delisted registry (the market-data provider's reference data)"
export const DLST_LIST_URL = '/api/delisted/list'
export const DLST_PAGE = 100
export const DLST_MAX_QUERY = 40
export const dlstOneUrl = (sym) => {
  const s = String(sym || '').trim().toUpperCase()
  return s ? `/api/delisted/${encodeURIComponent(s)}` : null
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)

/** One registry entry -> a row (null without a ticker). */
export function dlstRow(raw) {
  if (!isObj(raw)) return null
  const key = str(raw.ticker)?.toUpperCase()
  if (!key) return null
  const traded = str(raw.provider_symbol)?.toUpperCase() || key
  return {
    key,
    traded,
    reused: traded !== key,
    bareLive: raw.bare_live === true,
    name: str(raw.name),
    sector: str(raw.sector),
    industry: str(raw.industry),
    date: isDay(raw.delisted_date) ? raw.delisted_date : null,
    lastDay: isDay(raw.last_date) ? raw.last_date : null,
    reason: str(raw.reason),
  }
}

/** The list answer -> rows, or null when it is not the route's shape. `cut`: the server's count is above the rows sent. */
export function dlstList(body) {
  if (!isObj(body) || !Array.isArray(body.results)) return null
  const rows = body.results.map(dlstRow).filter(Boolean)
  const count = Number.isInteger(body.count) ? body.count : rows.length
  return { rows, count, dropped: body.results.length - rows.length, cut: count > body.results.length }
}

/** The search: a ticker (key or the symbol it traded under) starting with the words, or a name / sector / industry
 *  holding them. Case-insensitive; blank is everything. */
export function dlstFilter(rows, q) {
  const t = String(q || '').trim().toUpperCase().slice(0, DLST_MAX_QUERY)
  if (!t) return rows
  return rows.filter((r) => r.key.startsWith(t) || r.traded.startsWith(t)
    || [r.name, r.sector, r.industry, r.reason].some((v) => v && v.toUpperCase().includes(t)))
}

/** The columns (PanelTable): the stock, the day it was delisted, its sector. "What happened" is hidden until shown:
 *  the registry records it for a handful of names. */
export const DLST_COLUMNS = Object.freeze([
  Object.freeze({ key: 'stock', label: 'Stock', type: 'text', sort: (r) => r.key, required: true, title: 'The symbol, the company and, for a reused symbol, the symbol it traded under' }),
  Object.freeze({ key: 'date', label: 'Delisted', type: 'text', firstDir: 'desc', sort: (r) => r.date, title: 'The last day it traded' }),
  Object.freeze({ key: 'sector', label: 'Sector', type: 'text', sort: (r) => r.sector, title: 'Its sector and industry, as the provider classed it' }),
  Object.freeze({ key: 'reason', label: 'What happened', type: 'text', sort: (r) => r.reason, defaultHidden: true, title: 'Why it was delisted, where the registry records it' }),
])
export const DLST_DEFAULT_SORT = Object.freeze({ key: 'date', dir: 'desc' })

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** 'Oct 7, 2019'. */
export function dateWords(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  return m ? `${MON[+m[2] - 1]} ${+m[3]}, ${m[1]}` : ''
}

/** The count line: '6,175 delisted names' / '12 of 6,175 match "bank"'. */
export function dlstCountLine({ shown, total, q }) {
  const n = (x) => x.toLocaleString('en-US')
  const t = String(q || '').trim()
  return t ? `${n(shown)} of ${n(total)} delisted ${total === 1 ? 'name matches' : 'names match'} "${t}"` : `${n(total)} delisted ${total === 1 ? 'name' : 'names'}`
}

/** The one-stock answer -> `{ state: 'delisted', row }`, `{ state: 'listed', ticker }` or `{ state: 'bad_shape' }`. */
export function dlstOne(body) {
  if (!isObj(body) || typeof body.delisted !== 'boolean') return { state: 'bad_shape' }
  if (!body.delisted) return { state: 'listed', ticker: str(body.ticker)?.toUpperCase() || null }
  const row = dlstRow(body)
  return row ? { state: 'delisted', row } : { state: 'bad_shape' }
}

/** Plain words for a failed read. */
export function dlstFailure(err) {
  const status = err?.status
  if (status === 401) return { state: 'signed_out', kind: 'error', retry: true, title: 'You are signed out, so the delisted list cannot be read. Sign in again.' }
  if (status === 402 || status === 403) return { state: 'plan', kind: 'locked', retry: false, title: 'The delisted list needs a paid plan.' }
  if (status === 404) return { state: 'off', kind: 'locked', retry: false, title: 'The delisted list is not switched on for this server yet.' }
  if (err?.timedOut) return { state: 'timeout', kind: 'error', retry: true, title: 'The delisted list did not answer within 30 seconds.' }
  return { state: 'error', kind: 'error', retry: true, title: 'The delisted list could not be read just now.' }
}
