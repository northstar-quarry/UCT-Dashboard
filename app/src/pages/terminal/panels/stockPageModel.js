// PAGE, the pure half: one stock on one page. The numbers are the stock's own Screener row (GET /api/screener/row/:ticker), so the
// page and the Screener can never disagree; this file words them.
import { formatCompactTerminal } from '../../../lib/presentation/presentationPrimitives'
import { dayText } from './ratesModel'

export const PAGE_CODE = 'PAGE'
export const ROW_COLUMNS = Object.freeze([
  'company', 'sector', 'industry', 'theme', 'is_etf', 'market_cap', 'price', 'chg_pct_1d', 'chg_pct_1m', 'next_earnings_date', 'days_to_earnings', 'snapshot_date',
  'uct_composite', 'rs_rank', 'rating_eps', 'rating_growth', 'rating_smr', 'rating_value',
  'pe_fwd', 'ps', 'gross_margin', 'net_margin', 'roic', 'fcf_yield', 'debt_to_equity', 'rev_growth', 'eps_growth', 'eps_beat_streak', 'eps_surprise_last',
  'analyst_consensus', 'pt_target', 'pt_upside_pct', 'inst_pct', 'insider_own_pct', 'short_float_pct', 'short_ratio', 'iv_rank', 'opt_net_premium_5d', 'accdis',
  'dist_52w_high_pct', 'pct_vs_sma50', 'pct_vs_sma200', 'shares_chg_1y', 'insider_buys_30d', 'upgrades_30d', 'downgrades_30d',
])
export const rowUrl = (sym) => `/api/screener/row/${encodeURIComponent(sym)}?columns=${ROW_COLUMNS.join(',')}`
export const PEER_COLUMNS = Object.freeze(['company', 'price', 'chg_pct_1d', 'chg_pct_1m', 'rs_rank', 'pe_fwd', 'rev_growth'])
export const PEERS_SHOWN = 6
export const rowsUrl = (syms) => (syms.length ? `/api/screener/rows?tickers=${syms.map(encodeURIComponent).join(',')}&columns=${PEER_COLUMNS.join(',')}` : null)

/** The page's own menu: the code each word opens beside the page. */
export const SECTIONS = Object.freeze([
  ['Chart', 'GP'], ['Financials', 'FA'], ['Estimates', 'EE'], ['Analysts', 'ANR'], ['Owners', 'OWN'], ['Short interest', 'SHINT'], ['Options', 'OMON'],
  ['Calls', 'TRAN'], ['News', 'CN'], ['Filings', 'CF'], ['Over time', 'METR'], ['My history', 'MYH'],
])

export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const has = (v) => num(v) !== null
const n0 = (v) => Math.round(Math.abs(v)).toLocaleString('en-US')
const n1 = (v) => (Math.abs(v) >= 10 ? n0(v) : String(Math.round(Math.abs(v) * 10) / 10))
const p1 = (v) => (has(v) ? `${v.toFixed(1)}%` : 'n/a')
const x1 = (v) => (has(v) ? v.toFixed(1) : 'n/a')
export const money = (v) => (has(v) ? `${v < 0 ? '-' : ''}${formatCompactTerminal(Math.abs(v), { money: true })}` : 'n/a')

/** The line under the name: what it is, how big, when it reports. */
export function whatItIs(sym, r) {
  return [
    sym, r.is_etf === 1 ? 'Fund' : r.industry || r.sector || null, has(r.market_cap) ? `worth ${money(r.market_cap)}` : null,
    r.next_earnings_date && !(num(r.days_to_earnings) < 0) ? `next report expected ${dayText(r.next_earnings_date, { short: true })}` : null,
  ].filter(Boolean).join(' · ')
}

/** Up to `most` facts for and `most` against, each a plain sentence from one stored number: `[{ good, text }]`, the good first.
 *  A number that is missing says nothing; a number in the ordinary range is not a fact worth telling. */
export function standsOut(r, most = 4) {
  const out = []
  const say = (when, good, text) => { if (when) out.push({ good, text }) }
  const [rev, eps] = [num(r.rev_growth), num(r.eps_growth)]
  if (rev >= 20 && eps >= 20) say(true, true, `Sales grew ${n0(rev)}% and earnings ${n0(eps)}% last quarter from a year earlier`)
  else {
    say(rev >= 20, true, `Sales grew ${n0(rev)}% last quarter from a year earlier`)
    say(eps >= 20, true, `Earnings grew ${n0(eps)}% last quarter from a year earlier`)
    say(rev !== null && rev <= -5, false, `Sales fell ${n0(rev)}% last quarter from a year earlier`)
    say(eps !== null && eps <= -10, false, `Earnings fell ${n0(eps)}% last quarter from a year earlier`)
  }
  say(num(r.eps_beat_streak) >= 4, true, `Beat earnings estimates ${n0(r.eps_beat_streak)} quarters in a row`)
  say(has(r.eps_surprise_last) && r.eps_surprise_last < 0, false, `Missed earnings estimates last quarter by ${n1(r.eps_surprise_last)}%`)
  say(has(r.net_margin) && r.net_margin < 0, false, 'Loses money: its net margin is below zero')
  const rs = num(r.rs_rank)
  say(rs >= 85, true, `One of the strongest stocks in the market: RS rank ${rs}`)
  say(rs !== null && rs <= 30, false, `Weaker than most of the market: RS rank ${rs}`)
  const high = num(r.dist_52w_high_pct)
  say(high !== null && high >= -3, true, high >= -0.05 ? 'At its 52-week high' : `Within ${n1(high)}% of its 52-week high`)
  say(high !== null && high <= -25, false, `${n0(high)}% below its 52-week high`)
  const [s50, s200] = [num(r.pct_vs_sma50), num(r.pct_vs_sma200)]
  say(s50 > 0 && s200 > 0, true, 'Above its 50-day and 200-day averages')
  say(s50 !== null && s200 !== null && s50 < 0 && s200 < 0, false, 'Below its 50-day and 200-day averages')
  const grade = String(r.accdis || '')
  say(/^[AB]/.test(grade), true, `Volume points to buying: accumulation grade ${grade}`)
  say(/^[DE]/.test(grade), false, `Volume points to selling: accumulation grade ${grade}${grade === 'E' ? ', the lowest there is' : ''}`)
  const sh = num(r.shares_chg_1y)
  say(sh !== null && sh <= -0.5, true, `Shares outstanding fell ${n1(sh)}% in a year`)
  say(sh !== null && sh >= 5, false, `Shares outstanding grew ${n1(sh)}% in a year, which dilutes owners`)
  say(num(r.insider_buys_30d) >= 2, true, `${n0(r.insider_buys_30d)} insider purchases filed in the last 30 days`)
  const net = (num(r.upgrades_30d) ?? 0) - (num(r.downgrades_30d) ?? 0)
  say(net >= 2, true, `${n0(r.upgrades_30d)} analyst upgrades in the last 30 days`)
  say(net <= -2, false, `${n0(r.downgrades_30d)} analyst downgrades in the last 30 days`)
  say(num(r.short_float_pct) >= 15, false, `${n0(r.short_float_pct)}% of its float is sold short`)
  const due = num(r.days_to_earnings)
  say(due !== null && due >= 0 && due <= 7, false, due === 0 ? 'Reports earnings today' : `Reports earnings in ${due} ${due === 1 ? 'day' : 'days'}`)
  return [...out.filter((f) => f.good).slice(0, most), ...out.filter((f) => !f.good).slice(0, most)]
}

/** The ratings card: name and 0 to 99 value, those the stock has. */
export const ratingRows = (r) => [
  ['Overall', r.uct_composite], ['Price strength', r.rs_rank], ['Earnings', r.rating_eps], ['Growth', r.rating_growth], ['Quality', r.rating_smr], ['Value', r.rating_value],
].filter(([, v]) => has(v)).map(([name, v]) => ({ name, v: Math.round(v) }))

export const valueRows = (r) => [
  ['Price to expected earnings (forward P/E)', x1(num(r.pe_fwd))], ['Price to sales', x1(num(r.ps))], ['Gross margin', p1(num(r.gross_margin))], ['Net margin', p1(num(r.net_margin))],
  ['Return on invested capital', p1(num(r.roic))], ['Free cash flow yield', p1(num(r.fcf_yield))], ['Debt to equity', has(r.debt_to_equity) ? r.debt_to_equity.toFixed(2) : 'n/a'],
]

export function marketRows(r) {
  const up = num(r.pt_upside_pct)
  return [
    ['Analysts say', [r.analyst_consensus, has(r.pt_target) ? `target $${r.pt_target.toFixed(r.pt_target >= 100 ? 0 : 2)}${up === null ? '' : ` (${up >= 0 ? '+' : '-'}${n0(up)}%)`}` : null].filter(Boolean).join(', ') || 'n/a'],
    ['Owned by funds', p1(num(r.inst_pct))], ['Owned by insiders', p1(num(r.insider_own_pct))],
    ['Sold short', has(r.short_float_pct) ? `${p1(r.short_float_pct)}${has(r.short_ratio) ? `, ${x1(r.short_ratio)} days to cover` : ''}` : 'n/a'],
    ['Options price rank (IV rank)', has(r.iv_rank) ? `${Math.round(r.iv_rank)} of 100` : 'n/a'], ['Net options money, 5 days', money(num(r.opt_net_premium_5d))],
  ]
}
