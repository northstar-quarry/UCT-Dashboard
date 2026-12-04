/**
 * DEV-ONLY (Breadth demo data). The Positioning tab's answers over synthetic data:
 *   COT legacy rows   ↔ /api/cot/{symbol}?weeks=        (cot_service.get_cot_data)
 *   COT breakdown     ↔ /api/cot/{symbol}/breakdown     (cot_finer.market_answer)
 *   symbols / status  ↔ /api/cot/symbols, /api/cot/status
 *   series / overview ↔ /api/positioning/series, /overview (positioning_service; cot_markets = every market)
 *   weekly/daily bars ↔ /api/bars/{ticker}?tf=W|D       (price context only)
 */
import { rng, hashSeed, clamp, round } from './prng'
import { addDays, dowOf, isoOf, msOf } from './calendar'

export const SYMBOL_NAMES = {
  ES: 'S&P 500 E-Mini', NQ: 'Nasdaq-100 E-Mini', YM: 'DJIA E-Mini', QR: 'Russell 2000 Mini',
  EW: 'S&P MidCap 400', VI: 'VIX', NK: 'Nikkei 225',
  GC: 'Gold', SI: 'Silver', HG: 'Copper', PL: 'Platinum', PA: 'Palladium', AL: 'Aluminum',
  CL: 'Crude Oil (WTI)', HO: 'Heating Oil', RB: 'RBOB Gasoline', NG: 'Natural Gas', FL: 'Fuel Ethanol', BZ: 'Brent Crude',
  ZW: 'Wheat (SRW)', ZC: 'Corn', ZS: 'Soybeans', ZM: 'Soybean Meal', ZL: 'Soybean Oil', ZR: 'Rough Rice',
  KE: 'Wheat (HRW)', MW: 'Wheat (Spring)', OA: 'Oats',
  CT: 'Cotton No. 2', OJ: 'Orange Juice', KC: 'Coffee C', SB: 'Sugar No. 11', CC: 'Cocoa', LB: 'Lumber',
  LE: 'Live Cattle', GF: 'Feeder Cattle', HE: 'Lean Hogs', DF: 'Nonfat Dry Milk', BJ: 'Cheese',
  ZB: '30-Year T-Bond', UD: 'Ultra T-Bond', ZN: '10-Year T-Note', ZF: '5-Year T-Note', ZT: '2-Year T-Note',
  ZQ: 'Fed Funds 30-Day', SR3: 'SOFR 3-Month',
  DX: 'US Dollar Index', B6: 'British Pound', D6: 'Canadian Dollar', J6: 'Japanese Yen', S6: 'Swiss Franc',
  E6: 'Euro FX', A6: 'Australian Dollar', M6: 'Mexican Peso', N6: 'New Zealand Dollar', L6: 'Brazilian Real',
  BTC: 'Bitcoin', ETH: 'Ether',
}

export const SYMBOL_GROUPS = {
  'MOST WATCHED': ['ES', 'NQ', 'YM', 'QR', 'EW', 'VI', 'NK', 'DX', 'J6', 'ZN', 'BTC', 'ETH'],
  INDICES: ['ES', 'NQ', 'YM', 'QR', 'EW', 'VI', 'NK'],
  METALS: ['GC', 'SI', 'HG', 'PL', 'PA', 'AL'],
  ENERGIES: ['CL', 'HO', 'RB', 'NG', 'FL', 'BZ'],
  GRAINS: ['ZW', 'ZC', 'ZS', 'ZM', 'ZL', 'ZR', 'KE', 'MW', 'OA'],
  SOFTS: ['CT', 'OJ', 'KC', 'SB', 'CC', 'LB'],
  'LIVESTOCK & DAIRY': ['LE', 'GF', 'HE', 'DF', 'BJ'],
  FINANCIALS: ['ZB', 'UD', 'ZN', 'ZF', 'ZT', 'ZQ', 'SR3'],
  CURRENCIES: ['DX', 'B6', 'D6', 'J6', 'S6', 'E6', 'A6', 'M6', 'N6', 'L6', 'BTC', 'ETH'],
}

const TFF = new Set([...SYMBOL_GROUPS.INDICES, ...SYMBOL_GROUPS.FINANCIALS, ...SYMBOL_GROUPS.CURRENCIES])
const REPORTS = {
  tff: { name: 'Traders in Financial Futures', watch: 'leveraged_funds',
    classes: [['dealer', 'Dealer/Intermediary'], ['asset_manager', 'Asset Manager/Institutional'],
      ['leveraged_funds', 'Leveraged Funds'], ['other_reportable', 'Other Reportables'], ['nonreportable', 'Nonreportable Positions']] },
  disaggregated: { name: 'Disaggregated', watch: 'managed_money',
    classes: [['producer_merchant', 'Producer/Merchant/Processor/User'], ['swap_dealer', 'Swap Dealers'],
      ['managed_money', 'Managed Money'], ['other_reportable', 'Other Reportables'], ['nonreportable', 'Nonreportable Positions']] },
}
const FINER_SOURCE = 'CFTC Commitments of Traders (Traders in Financial Futures / Disaggregated), futures only'

/** The newest COT report date (a Tuesday) on or before `today`'s prior Friday release. */
export function latestReportDate(today) {
  // Positions as of Tuesday, published Friday: before Friday, the newest is the prior week's Tuesday.
  const d = dowOf(today)
  const back = d >= 5 ? d - 2 : d + 5   // Fri/Sat → this Tuesday; Sun..Thu → last week's Tuesday
  return addDays(today, -back)
}

const cotCache = new Map()

/** Every Tuesday from 2008 to the latest report: the legacy nets (large specs, commercials, small specs). */
export function cotHistory(symbol, today) {
  const ck = `${symbol}|${today}`
  if (cotCache.has(ck)) return cotCache.get(ck)
  const last = latestReportDate(today)
  const r = rng(hashSeed(`cot:${symbol}`))
  const oi0 = Math.round(40_000 + r.uniform() * 2_400_000)
  let level = r.normal() * 0.4
  let small = r.normal() * 0.2
  let oiDrift = 0
  const period = 40 + r.uniform() * 80
  const phase = r.uniform() * Math.PI * 2
  const rows = []
  let i = 0
  for (let d = '2008-01-01'; d <= last; d = addDays(d, 7), i++) {
    level = clamp(0.93 * level + 0.07 * Math.sin((i / period) * 2 * Math.PI + phase) + 0.08 * r.normal(), -1, 1)
    small = clamp(0.9 * small + 0.1 * level * 0.5 + 0.05 * r.normal(), -1, 1)
    oiDrift = clamp(oiDrift + 0.02 * r.normal(), -0.5, 0.6)
    const oi = Math.round(oi0 * Math.exp(oiDrift))
    const large = Math.round(oi * 0.28 * level)
    const sm = Math.round(oi * 0.06 * small)
    rows.push({ date: d, large_spec_net: large, commercial_net: -(large + sm), small_spec_net: sm, open_interest: oi })
  }
  const out = { rows, report: TFF.has(symbol) ? 'tff' : 'disaggregated' }
  if (cotCache.size > 200) cotCache.clear()
  cotCache.set(ck, out)
  return out
}

/**
 * The finer report's classes for every legacy week: three reportable nets drawn around the
 * legacy split, non-reportables = small specs, and the first class takes the remainder so
 * every week nets to zero, like the CFTC's own table.
 */
function cotFinerRows(symbol, today) {
  const { rows, report } = cotHistory(symbol, today)
  const r = rng(hashSeed(`finer:${symbol}`))
  const shares = [0.18 + 0.1 * r.uniform(), 0.15 + 0.1 * r.uniform(), 0.2 + 0.1 * r.uniform()]
  const keys = REPORTS[report].classes.map(c => c[0])
  return rows.map(({ date, large_spec_net: large, small_spec_net: sm, open_interest: oi }) => {
    const nets = {}
    nets[keys[2]] = Math.round(large * 0.85 + oi * 0.03 * r.normal())
    nets[keys[1]] = Math.round(-large * 0.35 + oi * 0.04 * r.normal())
    nets[keys[3]] = Math.round(large * 0.15 + oi * 0.02 * r.normal())
    nets[keys[4]] = sm
    nets[keys[0]] = -(nets[keys[1]] + nets[keys[2]] + nets[keys[3]] + sm)
    const classes = {}
    keys.forEach((k, j) => {
      const base = Math.round(oi * (shares[j % 3] * 0.5 + 0.04))
      const net = nets[k]
      const noSpread = k === 'producer_merchant' || k === 'nonreportable'
      const spread = noSpread ? null : Math.round(oi * 0.02 * (1 + r.uniform()))
      classes[k] = {
        long: base + Math.max(net, 0), short: base + Math.max(-net, 0), spread,
        traders_long: k === 'nonreportable' ? null : Math.round(8 + 60 * r.uniform()),
        traders_short: k === 'nonreportable' ? null : Math.round(8 + 60 * r.uniform()),
        traders_spread: noSpread ? null : Math.round(4 + 25 * r.uniform()),
      }
    })
    return { date, open_interest: oi, traders_total: Math.round(120 + 300 * r.uniform()), classes }
  })
}

export function cotRowsAnswer(symbol, weeks, today) {
  const { rows } = cotHistory(symbol, today)
  return rows.slice(-Math.max(1, weeks))
}

export function cotBreakdownAnswer(symbol, weeks, today) {
  const h = cotHistory(symbol, today)
  const rep = REPORTS[h.report]
  const rows = cotFinerRows(symbol, today).slice(-Math.max(1, Math.min(weeks, 520)))
  const newest = rows[rows.length - 1]
  const r = rng(hashSeed(`conc:${symbol}`))
  const conc = (lo, hi) => round(lo + (hi - lo) * r.uniform(), 1)
  return {
    symbol, source: FINER_SOURCE, state: 'ok', report: h.report, report_name: rep.name, watch: rep.watch,
    classes: rep.classes.map(([key, cftc]) => ({
      key, cftc, spread: !(key === 'producer_merchant' || key === 'nonreportable'), traders: key !== 'nonreportable',
    })),
    records: [{ cftc_code: `DEMO${hashSeed(symbol) % 1000}`, market_name: `${SYMBOL_NAMES[symbol] ?? symbol} (demo)`, match: 'code',
      first: rows[0].date, last: newest.date }],
    rows,
    concentration: {
      date: newest.date, gross_4_long: conc(15, 40), gross_4_short: conc(15, 40), gross_8_long: conc(25, 55),
      gross_8_short: conc(25, 55), net_4_long: conc(8, 30), net_4_short: conc(8, 30), net_8_long: conc(15, 40), net_8_short: conc(15, 40),
    },
    next_check: `${addDays(newest.date, 3)}T21:10`, building: false,
  }
}

export function cotSymbolsAnswer() {
  return {
    groups: Object.fromEntries(Object.entries(SYMBOL_GROUPS).map(([g, syms]) => [g, syms.map(s => ({ symbol: s, name: SYMBOL_NAMES[s] ?? s }))])),
  }
}

export function cotStatusAnswer(today) {
  const last = latestReportDate(today)
  return {
    last_updated: `${addDays(last, 3)}T20:52:00+00:00`, last_records_inserted: 61, last_status: 'success',
    next_scheduled_refresh: `${addDays(last, 10)} 15:50 ET (retries 16:15, 16:45)`,
    record_count: Object.keys(SYMBOL_NAMES).length * 984,
  }
}

// ── positioning series ────────────────────────────────────────────────────────────
const SERIES_META = {
  aaii_spread: ['AAII bull−bear spread', 'weekly'], aaii_bulls: ['AAII bulls', 'weekly'], aaii_bears: ['AAII bears', 'weekly'],
  naaim: ['NAAIM exposure', 'weekly'], cnn_fear_greed: ['CNN Fear & Greed', 'daily'], cboe_putcall: ['CBOE equity put/call', 'daily'],
  vix: ['VIX', 'daily'], vix9d: ['VIX9D', 'daily'], vix3m: ['VIX3M', 'daily'], vix6m: ['VIX6M', 'daily'], vvix: ['VVIX', 'daily'],
  skew: ['SKEW', 'daily'], vxn: ['VXN', 'daily'], rvx: ['RVX', 'daily'], vix_term: ['VIX term structure (VIX / VIX3M)', 'daily'],
}
export const POSITIONING_KEYS = Object.keys(SERIES_META)

const seriesCache = new WeakMap()
/** `{key: [{t, v}]}` ascending, the full history for every positioning key. */
export function positioningSeries(hist) {
  if (seriesCache.has(hist)) return seriesCache.get(hist)
  const { rows, dates, paths } = hist
  const daily = (vals, d = 2) => dates.map((t, i) => ({ t, v: round(vals[i], d) }))
  const weekly = (key, dateKey) => {
    const seen = new Set()
    const out = []
    for (const r of rows) {
      const d = r[dateKey]
      if (!d || seen.has(d) || r[key] == null) continue
      seen.add(d)
      out.push({ t: d, v: r[key] })
    }
    return out
  }
  const out = {
    aaii_bulls: weekly('aaii_bulls', 'aaii_survey_date'),
    aaii_bears: weekly('aaii_bears', 'aaii_survey_date'),
    aaii_spread: weekly('aaii_spread', 'aaii_survey_date'),
    naaim: weekly('naaim', 'naaim_date'),
    cnn_fear_greed: rows.map(r => ({ t: r.date, v: r.cnn_fear_greed })),
    cboe_putcall: rows.map(r => ({ t: r.date, v: r.cboe_putcall })),
    vix: daily(paths.vix), vix9d: daily(paths.vix9d), vix3m: daily(paths.vix3m), vix6m: daily(paths.vix6m),
    vvix: daily(paths.vvix), skew: daily(paths.skew), vxn: daily(paths.vxn),
    rvx: daily(paths.vix.map(v => v * 1.24 + 1.2)),
    vix_term: dates.map((t, i) => ({ t, v: round(paths.vix[i] / paths.vix3m[i], 4) })),
  }
  seriesCache.set(hist, out)
  return out
}

function yearsBefore(iso, years) {
  return `${Number(iso.slice(0, 4)) - years}${iso.slice(4)}`
}
function trailing(points, years) {
  if (!points.length) return []
  const floor = yearsBefore(points[points.length - 1].t, years)
  return points.filter(p => p.t > floor)
}

export function positioningSeriesAnswer(hist, keys, range) {
  const all = positioningSeries(hist)
  const years = range === '1y' ? 1 : range === 'max' ? null : 5
  const series = {}
  for (const k of keys) {
    let pts = all[k] ?? []
    if (years != null) pts = trailing(pts, years)
    const [label, frequency] = SERIES_META[k] ?? [k, 'daily']
    series[k] = { label, frequency, points: pts, first: pts[0]?.t ?? null, last: pts[pts.length - 1]?.t ?? null }
  }
  return { range: range || '5y', series }
}

function percentileRank(values, x) {
  if (x == null || values.length < 2) return null
  const less = values.filter(v => v < x).length
  const equal = values.filter(v => v === x).length
  const others = values.length - (equal > 0 ? 1 : 0)
  if (others <= 0) return null
  return ((less + 0.5 * (equal > 0 ? equal - 1 : 0)) / others) * 100
}
const leanOf = (p) => (p == null ? 'unknown' : p >= 90 ? 'extreme greed' : p >= 70 ? 'greed' : p <= 10 ? 'extreme fear' : p <= 30 ? 'fear' : 'neutral')
function cotIndex(vals) {
  if (vals.length < 2) return null
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  return hi === lo ? 50 : ((vals[vals.length - 1] - lo) / (hi - lo)) * 100
}

export function positioningOverviewAnswer(hist, today) {
  const all = positioningSeries(hist)
  const GAUGES = [
    ['aaii_spread', 'AAII bull−bear spread', 1, 'Weekly survey'],
    ['naaim', 'NAAIM exposure', 1, "Active managers' equity exposure"],
    ['cnn_fear_greed', 'CNN Fear & Greed', 1, 'Composite index'],
    ['cboe_putcall', 'CBOE equity put/call', -1, 'High = puts bought = fear'],
    ['vix_term', 'VIX term structure', -1, 'VIX / VIX3M — above 1 is backwardation'],
    ['skew', 'SKEW', -1, 'Tail-risk hedging demand'],
  ]
  const gauges = GAUGES.map(([key, label, direction, note]) => {
    const pts = all[key]
    const win = trailing(pts, 3)
    const cur = pts[pts.length - 1]
    const pct = percentileRank(win.map(p => p.v), cur.v)
    const pos = pct == null ? null : direction > 0 ? pct : 100 - pct
    return {
      key, label, note, direction, kind: 'percentile', value: cur.v, date: cur.t,
      percentile: round(pct, 1), position: round(pos, 1), lean: leanOf(pos), window_n: win.length, window_start: win[0]?.t ?? null,
    }
  })
  for (const [key, label, sym] of [['es_large_specs', 'ES large specs', 'ES'], ['nq_large_specs', 'NQ large specs', 'NQ']]) {
    const rows = cotHistory(sym, today).rows.slice(-156)
    const vals = rows.map(r => r.large_spec_net)
    const idx = cotIndex(vals)
    gauges.push({
      key, label, note: 'COT 3-year index, net contracts', direction: 1, kind: 'cot_index', symbol: sym,
      value: vals[vals.length - 1], date: rows[rows.length - 1].date, percentile: round(idx, 1), position: round(idx, 1),
      lean: leanOf(idx), window_n: vals.length, window_start: rows[0].date,
    })
  }
  const order = ['aaii_spread', 'naaim', 'es_large_specs', 'nq_large_specs', 'cnn_fear_greed', 'cboe_putcall', 'vix_term', 'skew']
  gauges.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))

  const extremes = []
  const markets = []
  for (const sym of Object.keys(SYMBOL_NAMES)) {
    const all157 = cotHistory(sym, today).rows.slice(-157)
    const rows = all157.slice(-156)
    const prevRows = all157.slice(0, -1)
    markets.push({
      symbol: sym, name: SYMBOL_NAMES[sym], date: rows[rows.length - 1].date,
      groups: [['commercials', 'Commercials', 'commercial_net'], ['large_specs', 'Large specs', 'large_spec_net'], ['small_specs', 'Small specs', 'small_spec_net']]
        .map(([gkey, glabel, field]) => ({
          key: gkey, label: glabel,
          index: round(cotIndex(rows.map(r => r[field])), 1),
          prev: round(cotIndex(prevRows.map(r => r[field])), 1),
        })),
    })
    const groups = [['commercials', 'Commercials', 'commercial_net'], ['large_specs', 'Large specs', 'large_spec_net'], ['small_specs', 'Small specs', 'small_spec_net']]
      .map(([gkey, glabel, field]) => {
        const idx = cotIndex(rows.map(r => r[field]))
        return { key: gkey, label: glabel, index: round(idx, 1), extreme: idx >= 90 || idx <= 10 }
      })
    const hits = groups.filter(g => g.extreme)
    if (!hits.length) continue
    const top = hits.reduce((a, b) => (Math.abs(b.index - 50) > Math.abs(a.index - 50) ? b : a))
    extremes.push({
      symbol: sym, name: SYMBOL_NAMES[sym], date: rows[rows.length - 1].date, groups, top: top.key,
      extremeness: round(Math.abs(top.index - 50), 1), side: top.index >= 90 ? 'long' : 'short',
    })
  }
  extremes.sort((a, b) => b.extremeness - a.extremeness || a.symbol.localeCompare(b.symbol))
  return {
    window_years: 3, gauges, missing: [], cot_extremes: extremes, thresholds: { hi: 90, lo: 10 },
    cot_markets: markets.sort((a, b) => a.symbol.localeCompare(b.symbol)),
    generated_at: new Date().toISOString().replace(/\.\d+Z$/, '+00:00'),
  }
}

// ── price bars ────────────────────────────────────────────────────────────────────
/**
 * `{bars:[{t,o,h,l,c,v}]}` for a ticker, daily ('D') or weekly ('W', dated Friday).
 * SPY / QQQ / VIX follow the synthetic market; anything else is its own seeded walk.
 */
export function barsAnswer(hist, ticker, tf, count) {
  const { rows, dates } = hist
  const T = ticker.toUpperCase()
  let closes
  if (T === 'SPY') closes = rows.map(r => r.sp500_close / 10)
  else if (T === 'QQQ') closes = rows.map(r => r.qqq_close)
  else if (T === 'VIX') closes = rows.map(r => r.vix)
  else {
    const r = rng(hashSeed(`bars:${T}`))
    let lp = Math.log(20 + 180 * r.uniform())
    const drift = (r.uniform() - 0.4) * 0.0005
    const vol = 0.008 + 0.012 * r.uniform()
    closes = dates.map(() => { lp += drift + vol * r.normal(); return Math.exp(lp) })
  }
  const r = rng(hashSeed(`ohlc:${T}`))
  const bar = (t, o, c, hi, lo) => ({
    t, o: round(o, 2), h: round(Math.max(hi, o, c), 2), l: round(Math.min(lo, o, c), 2), c: round(c, 2),
    v: Math.round(1e6 * (5 + 20 * r.uniform())),
  })
  let bars = []
  if (tf === 'W') {
    let wk = null
    for (let i = 0; i < dates.length; i++) {
      const ms = msOf(dates[i])
      const fri = isoOf(ms + ((5 - dowOf(dates[i]) + 7) % 7) * 86_400_000)
      if (!wk || wk.t !== fri) {
        if (wk) bars.push(bar(wk.t, wk.o, wk.c, wk.h, wk.l))
        wk = { t: fri, o: i ? closes[i - 1] : closes[i], c: closes[i], h: closes[i], l: closes[i] }
      } else {
        wk.c = closes[i]; wk.h = Math.max(wk.h, closes[i]); wk.l = Math.min(wk.l, closes[i])
      }
    }
    if (wk) bars.push(bar(wk.t, wk.o, wk.c, wk.h, wk.l))
  } else {
    bars = dates.map((t, i) => {
      const c = closes[i]
      const o = i ? closes[i - 1] : c
      const span = Math.abs(c - o) + c * 0.004 * r.uniform()
      return bar(t, o, c, Math.max(o, c) + span * 0.5, Math.min(o, c) - span * 0.5)
    })
  }
  return { symbol: T, tf, bars: bars.slice(-Math.max(1, count || 600)) }
}
