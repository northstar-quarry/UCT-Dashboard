// A read whose answer the server does not hold yet, asked for the way its panel asks for it, then read again.
//
// Dozens of gateway reads answer only from what a panel's own request left on the server ("Open SHINT for GME in UCT, then
// ask again"), and never start that work themselves: a model's turn must not spend a vendor's calls. With few members on the
// site nothing is held, so "how shorted is GME" was a dead end (live, 2026-12-27). The member is signed in and asked for
// exactly this, so their own browser makes the request the panel makes: same route, same plan check, same caches and limits.
// ⛔ Its reply is thrown away here. What the answer says still comes from the gateway read that follows (source, as_of and
// the model boundary unchanged): nothing in this file reads a value.
const enc = encodeURIComponent
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const sym = (p) => { const s = String(p?.symbol || '').trim().toUpperCase().replace(/^\$/, ''); return TICKER.test(s) ? s : null }
const forStock = (...paths) => (p) => { const s = sym(p); return s ? paths.map(f => f(enc(s))) : [] }
const always = (...urls) => () => urls
const stockOrMarket = (one, all) => (p) => { const s = sym(p); return s ? one(enc(s)) : p?.symbol ? [] : all }
const oneOf = (v, list, otherwise) => (list.includes(v) ? v : otherwise)

/** The economy boards' own series, in the panels' order (tests/test_agent_open_first_routes.py holds them to the reader's). */
export const ECON_SERIES = Object.freeze({
  'econ.latest': 'USCPIYOY,USCPIMOM,USCORECPIYOY,USCORECPIMOM,USPCEPIYOY,USPCEPIMOM,USCOREPCEYOY,USCOREPCEMOM,USPPIYOY,USPPIMOM,USNFPCHG,USUNRATE,USICSA,USAHEYOY,USJOLTSO,USRGDPQA,USINDPRO,USPERSINC,USPCE,USHOUST,USPERMIT,USNEWHOME,USFHFAHPIYOY,USEFFR,UST10Y,USDOLLARIDX',
  'market.liquidity': 'USFEDBAL,USTGAFED,USTGA,USRRP,USRESBAL,USM2,USM2YOY,USSOFR',
  'market.oil': 'USCRUDEINV,USCRUDEINVCHG,USGASINV,USDISTINV,USSPR,USCRUDEPROD,USREFUTIL,USNATGASSTOR,USNATGASCHG,USGASPRICE,USDIESELPRICE',
})
const econ = (kind) => () => [`/api/econ/latest?symbols=${ECON_SERIES[kind]}`]

// ⛔ `market.analogs` is left out: its route is one of the Breadth team's, which the Agent never calls over http
// (tests/test_uct_agent_breadth_current.py), so a server job keeps that
// answer held instead (api/main.py register_analogues_keep_job).
/** kind → the request(s) its own panel makes. tests/test_agent_open_first_routes.py holds every path to a real route. */
export const OPENS = Object.freeze({
  // one stock
  'short.interest': forStock(s => `/api/research/short-data/${s}`),
  'analyst.ratings': forStock(s => `/api/research/analyst-ratings/${s}`),
  'company.deals': forStock(s => `/api/research/mergers?sym=${s}`, s => `/api/research/index-changes?sym=${s}`),
  'company.publicRecords': forStock(s => `/api/research/public-records/${s}`),
  'company.segments': forStock(s => `/api/research/revenue-segments/${s}?period=annual`),
  'dilution.watch': forStock(s => `/api/research/dilution-watch/${s}`),
  'earnings.expectedMove': forStock(s => `/api/research/expected-move/${s}?grade=0`),
  'estimates.history': forStock(s => `/api/research/estimate-history/${s}`),
  'filings.blackline': (p) => (sym(p) ? [`/api/research/blackline/${enc(sym(p))}?form=${oneOf(p?.form, ['10-K', '10-Q'], '10-K')}`] : []),
  'levels.gamma': forStock(s => `/api/signature/gex-walls?sym=${s}`),
  'options.ivHistory': forStock(s => `/api/research/iv-history/${s}`),
  'options.oiChange': forStock(s => `/api/options-screener/oi-change/${s}`),
  'options.positioning': forStock(s => `/api/options/positioning/${s}/max-pain?dte=month`),
  'options.straddleHistory': forStock(s => `/api/research/options-history/${s}/straddle`),
  'options.volatility': forStock(s => `/api/options/vol/${s}/realized`, s => `/api/research/options/${s}/surface`),
  'seasonality.stock': forStock(s => `/api/research/seasonality/${s}`),
  'stock.corporateActions': forStock(s => `/api/research/corporate-actions/${s}`),
  'stock.eventsTimeline': forStock(s => `/api/research/events/${s}`),
  'stock.factorExposure': forStock(s => `/api/research/factor-exposure/${s}`),
  'stock.failsToDeliver': forStock(s => `/api/research/ftd/${s}`),
  'stock.setupHistory': forStock(s => `/api/research/setup-history/${s}`),
  'stock.stats': forStock(s => `/api/research/stock-stats/${s}`),
  'stock.volumeFootprint': forStock(s => `/api/research/volume-footprint/${s}`),
  // one stock, or the whole market when no stock is named
  'congress.trades': stockOrMarket(s => [`/api/research/congress-trades/${s}`], ['/api/research/congress-latest']),
  'filings.feed': stockOrMarket(s => [`/api/research/filings-feed/${s}`], ['/api/research/filings-feed']),
  // the market
  'calendar.dividends': (p) => (Array.isArray(p?.symbols) ? p.symbols : []).map(s => sym({ symbol: s })).filter(Boolean).slice(0, 5).map(s => `/api/calendar/dividends?syms=${enc(s)}`),
  // the reader names the window it looked for ("held on this server for 2026-12-21 to 2027-01-08"): that one is asked for
  'calendar.ipos': (_p, why) => { const m = /(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/.exec(why || ''); return m ? [`/api/calendar/ipos?from=${m[1]}&to=${m[2]}`] : [] },
  'earnings.reactions': (p) => (DAY.test(p?.date || '') ? [`/api/calendar/reactions?date=${p.date}`] : ['/api/calendar/reactions']),
  'earnings.season': (p) => (DAY.test(p?.date || '') ? [`/api/calendar/earnings-season?date=${p.date}`] : ['/api/calendar/earnings-season']),
  'earnings.seasonBySector': (p) => [`/api/research/sector-earnings?season=${oneOf(p?.season, ['current', 'previous', 'year_ago'], 'current')}`],
  'econ.latest': econ('econ.latest'),
  'estimates.revisionBreadth': (p) => [`/api/research/estimate-history?metric=${oneOf(p?.metric, ['eps', 'revenue'], 'eps')}&window=${oneOf(Number(p?.window), [7, 30], 30)}`],
  'fed.watch': always('/api/research/fed-watch'),
  'group.drill': always('/api/rs-rankings'),
  'groups.crowding': (p) => [`/api/research/group-stats?kind=${oneOf(p?.kind, ['sector', 'industry'], 'sector')}`],
  'groups.rank': (p) => [`/api/research/group-stats?kind=${oneOf(p?.kind, ['sector', 'industry'], 'sector')}`],
  'insider.market': always('/api/insider/clusters', '/api/insider/feed?scope=market'),
  'ipo.lockups': always('/api/scans/ipo-lockups'),
  'market.deals': always('/api/research/mergers', '/api/research/index-changes'),
  'market.failsToDeliver': always('/api/research/ftd-market'),
  'market.history': always('/api/research/market-history'),
  'market.liquidity': econ('market.liquidity'),
  'market.oil': econ('market.oil'),
  'market.periodChange': (p) => (DAY.test(p?.start || '') && DAY.test(p?.end || '') ? [`/api/scans/period-change?start=${p.start}&end=${p.end}`] : []),
  'market.regime': always('/api/regime'),
  'options.oiChangeMarket': always('/api/options-screener/oi-change'),
  'rates.auctions': always('/api/research/treasury-auctions'),
  'rates.realYields': always('/api/research/treasury-yields'),
  'rates.treasury': always('/api/research/treasury-yields'),
  'seasonality.board': always('/api/research/seasonality-board'),
  'short.list': always('/api/research/short-interest-list'),
  themes: always('/api/theme-performance'),
  'themes.rotation': always('/api/theme-rotation'),
})

export const OPEN_WAIT_MS = 15000      // the member is watching "is working": past this the honest "not held" is the answer
export const BUILD_WAIT_MS = 2500      // a panel whose first request starts the work in the background is asked once more
const NOT_HELD = /\bheld\b|\bthis read never\b|\bwarming\b/i

export const ECON_FRESH_MS = 60 * 60 * 1000   // the econ cache serves a series at any age: a new print must not wait for a member to open ECON

/** Part of an answer is missing though the rest is held: the insider read's two halves, the economy boards' series. */
function halfHeld(kind, envl, now) {
  const d = envl?.data
  if (!d || typeof d !== 'object') return false
  if (kind === 'insider.market') return d.purchases?.state === 'not_held' || d.clusters?.state === 'not_held'
  if (!ECON_SERIES[kind]) return false
  const body = d.latest || d
  if ((body.not_held || []).length) return true
  const read = (body.series || []).map(r => Date.parse(r?.read_at || '')).filter(Number.isFinite)
  return read.length > 0 && now - Math.min(...read) > ECON_FRESH_MS
}

/** The requests that would fill this answer: none unless the read says the server holds nothing, or only part of it
 *  (never for a refusal). */
export function opensFor(kind, params, envl, now = Date.now()) {
  const why = (envl?.notes || []).filter(n => typeof n === 'string').join(' ')
  const missing = (envl?.status === 'unavailable' && NOT_HELD.test(why)) || (['ok', 'partial'].includes(envl?.status) && halfHeld(kind, envl, now))
  return missing && OPENS[kind] ? OPENS[kind](params || {}, why) : []
}

/** Make the panel's own requests, together, for at most `ms`. True when one of them answered. Never throws. */
export async function openFirst(urls, ms = OPEN_WAIT_MS) {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), ms)
  try {
    const done = await Promise.all(urls.map(u => fetch(u, { credentials: 'include', signal: stop.signal })
      .then(r => r.arrayBuffer().then(() => r.ok, () => r.ok)).catch(() => false)))   // the body is not used: its status is the answer
    return done.some(Boolean)
  } finally { clearTimeout(timer) }
}
