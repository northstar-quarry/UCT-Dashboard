// GEX: gamma exposure for one stock or fund, by strike. The pure half of GexPanel.jsx (no React),
// so the UCT Agent can reuse the reading of the answer.
//
// ⭐ NO NEW ROUTE. `GET /api/gex/data?ticker=&dte=&adjusted=false|true` (api/gex_router.py ->
// api/gex_service.py `get_gex_data`), the exact read the Options Flow page's GEX view makes
// (OptionsFlow.jsx `fetchGex`), on either of the page's two bases (polish pass 3): naive (the
// default, dealers short all open interest) or trade-aware (`adjusted=true`: each contract scaled by
// the flow-attributed customer net over its open interest, from the dealer_positioning table; a
// contract with no estimate falls back to the naive count, and the answer says how many did:
// `coveragePct`, `contractsWithDp` / `contractsWithoutDp`, `attributionDays`, `avgConfidence`). Signed in (`get_current_user` at the mount); no flag of its own.
// The chain is the licensed Massive options snapshot, walked at most once a minute per window on
// the server (api/services/gex_massive.py `cached_chain`, CHAIN_TTL_S = 60), so a panel read never
// starts a second walk while one is running.
//
// ⛔ THE ROUTE ANSWERS A FAILURE AS 200 `{ "error": "..." }`. That is never "no gamma": each known
// sentence becomes its own state (`gexRead`), anything else is a failed read with Retry.
// ⛔ A STRIKE THE CHAIN COULD NOT PRICE IS NOT ZERO. The server leaves it out of `strikes` and
// names it in `strikesUncomputable`; a strike built without some contracts is `gexStatus:
// "partial"`. The panel says both, and never draws either as 0.
// ⛔ A STAND-IN LEVEL IS NOT A GAMMA FLIP. `zeroGammaIsFlip` is false when no sign change was found
// and a fallback level was used (`zeroGammaMethod`); the panel then says "stand-in level".

export const GEX_CODE = 'GEX'
/** Bare `GEX` (no ticker): the S&P 500 fund, the page's own first ticker (OptionsFlow.jsx `gexTicker`). */
export const GEX_MARKET_SYM = 'SPY'
export const GEX_SOURCE = 'UCT gamma exposure (Massive options chain)'
export const GEX_WHAT = 'Gamma exposure'

/** The expiry windows (the route's `dte`), in chip order. `token` is the word written back to the
 *  command; the page's default ("all", 180 days) is this panel's default, so the bare command and
 *  the page show the same numbers. */
export const GEX_DTES = Object.freeze({
  '0dte': Object.freeze({ chip: '0DTE', token: '0DTE', words: 'options expiring today' }),
  week: Object.freeze({ chip: 'Week', token: 'WEEK', words: 'options expiring in the next 7 days' }),
  month: Object.freeze({ chip: 'Month', token: 'MONTH', words: 'options expiring in the next 30 days' }),
  all: Object.freeze({ chip: 'All', token: null, words: 'options expiring in the next 180 days' }),
})
export const DEFAULT_GEX_DTE = 'all'
/** The words the command line takes after the code (args.js keeps a copy; args.gex.test.js pins it). */
export const GEX_DTE_ARG_WORDS = Object.freeze({
  '0DTE': '0dte', TODAY: '0dte',
  WEEK: 'week', WEEKLY: 'week', '7D': 'week',
  MONTH: 'month', MONTHLY: 'month', '30D': 'month',
})
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
export const parseGexDte = (tok) => {
  const k = String(tok ?? '').trim().toUpperCase()
  return own(GEX_DTE_ARG_WORDS, k) ? GEX_DTE_ARG_WORDS[k] : null
}
export const normGexDte = (v) => (own(GEX_DTES, String(v || '')) ? String(v) : DEFAULT_GEX_DTE)
/** The tokens a pick writes back to the command line (none for a default). */
export const gexCommandArgs = ({ dte, basis } = {}) => {
  const t = GEX_DTES[normGexDte(dte)].token
  const b = GEX_BASES[normGexBasis(basis)].token
  return [t, b].filter(Boolean)
}

/** The two bases (the page's Naive / Trade-Aware toggle), in chip order. `adjusted` is the route's
 *  flag, `token` the word written back to the command (none for the default, naive), `mode` the key of
 *  the page's own assumption sentences (optionsFlow/gexAssumption.js `GEX_ASSUMPTION_BY_MODE`). */
export const GEX_BASES = Object.freeze({
  naive: Object.freeze({ chip: 'Naive', token: null, adjusted: false, mode: 'naive' }),
  aware: Object.freeze({ chip: 'Trade-aware', token: 'AWARE', adjusted: true, mode: 'tradeAware' }),
})
export const DEFAULT_GEX_BASIS = 'naive'
/** The words the command line takes for the basis (args.js keeps a copy; args.flowPanels.test.js pins it).
 *  None is a real ticker (args.flowPanels.test.js checks the universe). */
export const GEX_BASIS_ARG_WORDS = Object.freeze({
  NAIVE: 'naive',
  AWARE: 'aware', TRADEAWARE: 'aware', 'TRADE-AWARE': 'aware', ADJUSTED: 'aware',
})
export const parseGexBasis = (tok) => {
  const k = String(tok ?? '').trim().toUpperCase()
  return own(GEX_BASIS_ARG_WORDS, k) ? GEX_BASIS_ARG_WORDS[k] : null
}
export const normGexBasis = (v) => (own(GEX_BASES, String(v || '')) ? String(v) : DEFAULT_GEX_BASIS)

/** The URL, on the chosen basis (naive unless asked: the page's own default). */
export const gexUrl = (sym, dte = DEFAULT_GEX_DTE, basis = DEFAULT_GEX_BASIS) =>
  `/api/gex/data?ticker=${encodeURIComponent(String(sym || '').toUpperCase())}&dte=${normGexDte(dte)}&adjusted=${GEX_BASES[normGexBasis(basis)].adjusted ? 'true' : 'false'}`

/** The page that holds the full GEX view, for "Open the full page". */
export const gexPageHref = (sym) => `/options-flow?view=gex&ticker=${encodeURIComponent(String(sym || '').toUpperCase())}`

/** Strikes within this % of the price are drawn first; "Show every strike" draws the rest the
 *  server sent (it sends strikes within 15% of the price). */
export const GEX_NEAR_PCT = 5

const num = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null)
const pos = (v) => { const n = num(v); return n != null && n > 0 ? n : null }

/** Pure: one of the route's error sentences as a state. */
export function gexErrorState(message) {
  const m = String(message || '')
  if (/MASSIVE_API_KEY not set/i.test(m)) return 'off'
  if (/^No spot price/i.test(m)) return 'no-price'
  if (/^No options data with greeks/i.test(m)) return 'no-options'
  if (/^GEX not computable/i.test(m)) return 'uncomputable'
  return 'error'
}

/** Pure: a level from `levels` (call_wall / put_wall / zero_gamma) as `{ strike, label, distPct }`. */
function levelOf(levels, key, fallbackStrike) {
  const l = levels && typeof levels === 'object' ? levels[key] : null
  const strike = pos(l?.strike) ?? pos(fallbackStrike)
  if (strike == null) return null
  return {
    strike,
    label: typeof l?.label === 'string' && l.label ? l.label : null,
    role: typeof l?.role === 'string' ? l.role : null,
    distPct: num(l?.distance_pct),
  }
}

/** Pure: the route's answer as `{ state, ... }`.
 *   failed        not the route's shape (no body, not an object)
 *   off | no-price | no-options | uncomputable | error     the route's own `error` sentence
 *   ok            `{ sym, spot, total, calls, puts, flip, callWall, putWall, rows, ... }` */
export function gexRead(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { state: 'failed', rows: [] }
  if (typeof body.error === 'string' && body.error) return { state: gexErrorState(body.error), message: body.error, rows: [] }
  const spot = pos(body.spot)
  if (spot == null || !Array.isArray(body.strikes)) return { state: 'failed', rows: [] }
  const callWallStrike = pos(body.callWall?.strike)
  const putWallStrike = pos(body.putWall?.strike)
  const rows = []
  for (const s of body.strikes) {
    const strike = pos(s?.strike)
    const net = num(s?.gex)
    if (strike == null || net == null) continue
    const distPct = ((strike - spot) / spot) * 100
    rows.push({
      key: String(strike),
      strike,
      net,
      calls: num(s.callGex),
      puts: num(s.putGex),
      callOi: num(s.callOI),
      putOi: num(s.putOI),
      partial: s.gexStatus === 'partial',
      missing: num(s.missingContracts) || 0,
      distPct,
      near: Math.abs(distPct) <= GEX_NEAR_PCT,
      callWall: callWallStrike != null && strike === callWallStrike,
      putWall: putWallStrike != null && strike === putWallStrike,
    })
  }
  // The list's own order is a price ladder: the highest strike first.
  rows.sort((a, b) => b.strike - a.strike)
  const levels = body.levels && typeof body.levels === 'object' ? body.levels : {}
  const flip = levelOf(levels, 'zero_gamma', body.zeroGamma)
  const uncomputable = Array.isArray(body.strikesUncomputable) ? body.strikesUncomputable.filter((s) => pos(s?.strike) != null) : []
  return {
    state: 'ok',
    sym: typeof body.ticker === 'string' ? body.ticker : null,
    dte: typeof body.dteFilter === 'string' ? body.dteFilter : null,
    spot,
    total: num(body.totalGex),
    calls: num(body.callGex),
    puts: num(body.putGex),
    flip: flip ? { ...flip, isFlip: body.zeroGammaIsFlip === true, method: body.zeroGammaMethod || null } : null,
    callWall: levelOf(levels, 'call_wall', callWallStrike),
    putWall: levelOf(levels, 'put_wall', putWallStrike),
    dangerActive: body.warnings?.below_danger_active === true,
    rows,
    nearCount: rows.filter((r) => r.near).length,
    partialCount: rows.filter((r) => r.partial).length,
    uncomputable,
    missingContracts: num(body.contractsMissingGreeksOrOi) || 0,
    truncated: body.chainTruncated === true,
    wallBandPct: pos(body.wallBandPct),
    source: typeof body.chainSource === 'string' ? body.chainSource : null,
    // The basis the SERVER used (it echoes `adjusted`), and for trade-aware how far the flow reached.
    basis: body.adjusted === true ? 'aware' : 'naive',
    flow: body.adjusted === true ? flowCoverage(body) : null,
  }
}

/** The page's own line for "low coverage": under 30% of contracts with a flow estimate, or no day of
 *  attribution (OptionsFlow.jsx, the trade-aware banner: `cov < 0.30 || days === 0`). */
export const GEX_LOW_COVERAGE = 0.3

/** Pure: how far the trade-aware basis reached, from the answer's own counts.
 *   `{ withDp, total, coverage (0-1 | null), confidence (0-1 | null), days, level }`
 *   level  'none'  no contract carried a flow estimate (or no day of attribution): every contract was
 *                  counted the naive way, so these ARE the naive numbers
 *          'low'   some did, under GEX_LOW_COVERAGE: mostly naive
 *          'ok'    the rest */
export function flowCoverage(body) {
  const withDp = Math.max(0, num(body?.contractsWithDp) || 0)
  const without = Math.max(0, num(body?.contractsWithoutDp) || 0)
  const total = withDp + without
  const coverage = total > 0 ? withDp / total : null
  const confidence = num(body?.avgConfidence)
  const days = Math.max(0, num(body?.attributionDays) || 0)
  const level = !withDp || !days ? 'none' : coverage < GEX_LOW_COVERAGE ? 'low' : 'ok'
  return { withDp, total, coverage, confidence, days, level }
}

/** Pure: the trade-aware reach in words (one sentence; null on the naive basis). */
export function flowCoverageWords(flow, sym = 'this stock') {
  if (!flow) return null
  const pct = (v) => `${Math.round(v * 100)}%`
  const days = `${flow.days} ${flow.days === 1 ? 'day' : 'days'} of flow attribution`
  if (flow.level === 'none') {
    return `No bought or sold flow has been matched to ${sym}'s contracts yet (${days}), so every contract is counted the naive way: these are the naive numbers.`
  }
  const reach = `${pct(flow.coverage)} of contracts (${flow.withDp} of ${flow.total}) carry a flow estimate`
  const conf = flow.confidence == null ? '' : `, at ${pct(flow.confidence)} average confidence`
  if (flow.level === 'low') {
    return `Only ${reach}${conf}, from ${days}. The rest are counted the naive way, so these levels are mostly naive; treat the flip as tentative.`
  }
  return `${reach}${conf}, from ${days}. The rest are counted the naive way.`
}

/** Pure: a strike's distance from the price in words: `+2.1% above`, `-0.4% below`, `at the price`. */
export function distanceWords(distPct) {
  if (distPct == null || !Number.isFinite(distPct)) return ''
  if (Math.abs(distPct) < 0.05) return 'at the price'
  const t = `${distPct > 0 ? '+' : '-'}${Math.abs(distPct).toFixed(1)}%`
  return `${t} ${distPct > 0 ? 'above' : 'below'}`
}

/** Pure: the sign of a gamma number as a word, so color is never the only signal. */
export const gammaSide = (v) => (v == null ? null : v > 0 ? 'positive' : v < 0 ? 'negative' : 'flat')

/** Pure: the server's wall label in plain words (its own words, lower-cased mid-sentence). */
export function wallWords(level, kind) {
  if (!level) return kind === 'call' ? 'No call wall found' : 'No put wall found'
  const base = kind === 'call' ? 'call wall' : 'put wall'
  const label = level.label ? String(level.label).toLowerCase() : null
  return label && label !== base ? `${base}, read as a ${label}` : base
}

/** Pure: the largest absolute net gamma in `rows`, for the bars (0 when none). */
export const maxAbsNet = (rows) => (rows || []).reduce((m, r) => Math.max(m, Math.abs(r.net || 0)), 0)

/** Pure: the bar's width in percent of half the track, 0 to 100. */
export const barPct = (v, max) => (max > 0 && Number.isFinite(v) ? Math.min(100, Math.round((Math.abs(v) / max) * 100)) : 0)
