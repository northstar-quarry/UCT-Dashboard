// DP: dark pool prints, for one stock or the whole market. The pure half of DarkPoolPanel.jsx (no
// React), so the UCT Agent can reuse the reading of each answer.
//
// ⭐ NO NEW ROUTE. Every read is one the Dark Pool page already makes (pages/DarkPool.jsx), all on
// api/darkpool_router.py, each `require_flow_user` (any signed-in session; a 401 otherwise), no flag:
//   NVDA DP     GET /api/darkpool/ticker-detail?sym=&days=30&limit=100   the stock's prints, newest first
//               GET /api/darkpool/zones?sym=&days=180&limit=10           where its prints bunched (levels)
//   DP          GET /api/darkpool/aggregated?days=1      the last full session, one row per stock
//   DP 5D       GET /api/darkpool/aggregated?days=5      the last five sessions
//   DP TODAY    GET /api/darkpool/today                  today so far (the intraday preview)
// `aggregated` is HELD: a warm window answers from its file cache, a cold one starts ONE background
// build and answers `{"status":"computing"}` (the panel asks again every 5 seconds until it lands).
// The two per-stock reads are plain database reads; `zones` is held in the module for a few minutes.
//
// ⛔ NO MARKET CAP. The page bands names by market cap through a Yahoo-backed batch
// (`/api/schwab/mktcap-batch` -> flow_market_data.mktcap_batch); this panel adds no Yahoo read and
// draws no cap. The aggregated rows carry `mktcap: 0` and it is ignored, never shown as $0.
// ⛔ ONLY LARGE PRINTS ARE RECORDED: the ingest keeps off-exchange prints at or above its notional
// floor ($4 million by default, DARKPOOL_MIN_NOTIONAL). An empty list is "no large print", never
// "no dark pool trading", and the panel says so.

export const DP_CODE = 'DP'
export const DP_SOURCE = 'Massive consolidated tape (off-exchange prints)'
export const DP_WHAT = 'Dark pool prints'
export const DP_TICKER_DAYS = 30
export const DP_TICKER_LIMIT = 100
export const DP_ZONE_DAYS = 180
export const DP_ZONE_LIMIT = 10

/** The market views, in chip order. `token` is written back to the command; `last` is the default. */
export const DP_VIEWS = Object.freeze({
  last: Object.freeze({ chip: 'Last session', token: null, words: 'the last full session' }),
  week: Object.freeze({ chip: 'Last 5 sessions', token: '5D', words: 'the last five sessions' }),
  today: Object.freeze({ chip: 'Today so far', token: 'TODAY', words: 'today so far' }),
})
export const DEFAULT_DP_VIEW = 'last'
/** The words after the code (args.js keeps a copy; args.darkPool.test.js pins it). */
export const DP_VIEW_ARG_WORDS = Object.freeze({
  LAST: 'last', '1D': 'last', YESTERDAY: 'last',
  '5D': 'week', WEEK: 'week',
  TODAY: 'today',
})
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
export const parseDpView = (tok) => {
  const k = String(tok ?? '').trim().toUpperCase()
  return own(DP_VIEW_ARG_WORDS, k) ? DP_VIEW_ARG_WORDS[k] : null
}
export const normDpView = (v) => (own(DP_VIEWS, String(v || '')) ? String(v) : DEFAULT_DP_VIEW)
export const dpCommandArgs = ({ view } = {}) => {
  const t = DP_VIEWS[normDpView(view)].token
  return t ? [t] : []
}

export const dpMarketUrl = (view) => {
  const v = normDpView(view)
  if (v === 'today') return '/api/darkpool/today'
  return `/api/darkpool/aggregated?days=${v === 'week' ? 5 : 1}`
}
export const dpPrintsUrl = (sym) =>
  `/api/darkpool/ticker-detail?sym=${encodeURIComponent(String(sym || '').toUpperCase())}&days=${DP_TICKER_DAYS}&limit=${DP_TICKER_LIMIT}`
export const dpZonesUrl = (sym) =>
  `/api/darkpool/zones?sym=${encodeURIComponent(String(sym || '').toUpperCase())}&days=${DP_ZONE_DAYS}&limit=${DP_ZONE_LIMIT}`
/** The Dark Pool page, for "Open the full page" (it reads `?ticker=`). */
export const dpPageHref = (sym) => (sym ? `/dark-pool?ticker=${encodeURIComponent(String(sym).toUpperCase())}` : '/dark-pool')

const num = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null)
const pos = (v) => { const n = num(v); return n != null && n > 0 ? n : null }
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** `M/D/YYYY` (the store's date) as `YYYY-MM-DD`, or null. */
export function mdyToIso(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(String(raw || '').trim())
  if (!m) return null
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])
  const p = (n) => String(n).padStart(2, '0')
  const iso = `${y}-${p(m[1])}-${p(m[2])}`
  const d = new Date(`${iso}T12:00:00Z`)
  return Number.isNaN(d.getTime()) || d.getUTCDate() !== Number(m[2]) ? null : iso
}

/** Pure: `GET /api/darkpool/ticker-detail` as `{ state, rows, newest, total }`. */
export function printsRead(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.prints)) return { state: 'failed', rows: [] }
  const rows = []
  body.prints.forEach((p, i) => {
    const notional = pos(p?.notional)
    const price = pos(p?.price)
    if (notional == null && price == null) return
    rows.push({
      key: `${p?.dateRaw || ''}:${i}`,
      day: mdyToIso(p?.dateRaw),
      dayText: text(p?.dateLong) || text(p?.dateRaw) || text(p?.date),
      price,
      notional,
      shares: pos(p?.volume),
      pctAvgVol: num(p?.pctAvgVol),
      latest: p?.isLatest === true,
    })
  })
  const days = rows.map((r) => r.day).filter(Boolean).sort()
  return {
    state: 'ok',
    rows,
    newest: days.length ? days[days.length - 1] : null,
    total: num(body.totalNotional),
    capped: rows.length >= DP_TICKER_LIMIT,
  }
}

/** Pure: `GET /api/darkpool/zones` as `{ state, rows }`, biggest first (the server's order). */
export function zonesRead(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.zones)) return { state: 'failed', rows: [] }
  const rows = body.zones.map((z, i) => ({
    key: `z${i}`,
    price: pos(z?.price),
    lo: pos(z?.priceLow),
    hi: pos(z?.priceHigh),
    notional: pos(z?.notional),
    prints: num(z?.printCount),
    lastText: text(z?.dateLong) || text(z?.dateRaw),
  })).filter((r) => r.price != null && r.notional != null)
  return { state: 'ok', rows }
}

/** Pure: an aggregated payload (`/aggregated`, or `/today`'s `payload`) as rows, one per stock.
 *   failed     not the route's shape        computing   the server is building the window
 *   ok         `{ rows, newest, range, totalNotional, totalTickers, stats }` */
export function marketRead(body, view = DEFAULT_DP_VIEW) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { state: 'failed', rows: [] }
  if (String(body.status || '').toLowerCase() === 'computing') return { state: 'computing', rows: [] }
  const today = normDpView(view) === 'today'
  const payload = today ? body.payload : body
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.allItems)) return { state: 'failed', rows: [] }
  const rows = []
  for (const it of payload.allItems) {
    const sym = text(it?.t)
    const total = pos(it?.n)
    if (!sym || total == null) continue
    rows.push({
      key: sym,
      sym,
      total,
      prints: num(it.c),
      vwap: pos(it.vwap),
      last: pos(it.last),
      lo: pos(it.lo),
      hi: pos(it.hi),
      bigPrice: pos(it.bigPrint),
      bigNotional: pos(it.bigPrintN),
      bigDate: text(it.bigPrintDate),
      side: it.accDist === 'Acc' ? 'above' : it.accDist === 'Dist' ? 'below' : null,
      fund: /etf|fund/i.test(String(it.securityType || '')),
      sector: text(it.sector),
    })
  }
  rows.sort((a, b) => b.total - a.total)
  const dates = Array.isArray(payload.dates) ? payload.dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d))).sort() : []
  const meta = payload.meta && typeof payload.meta === 'object' ? payload.meta : {}
  const stats = today && body.stats && typeof body.stats === 'object' ? body.stats : null
  return {
    state: 'ok',
    rows,
    newest: dates.length ? dates[dates.length - 1] : (stats ? mdyToIso(stats.date) : null),
    sessions: dates.length,
    range: text(meta.dateRange),
    totalNotional: num(meta.totalNotional),
    totalTickers: num(meta.totalTickers),
    lastPrint: stats ? text(stats.last_timestamp) : null,
  }
}

/** Pure: where the biggest print sat against the average print price, in words. */
export const sideWords = (side) => (side === 'above' ? 'at or above the average print price'
  : side === 'below' ? 'below the average print price' : 'no average price to compare')
