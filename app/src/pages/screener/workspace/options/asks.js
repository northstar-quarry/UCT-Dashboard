// What the options widgets ask, and how they say it. Plain rules, no drawing.
//
// The numbers are the options log's: one snapshot of every listed contract at each close (api/services/research/
// options_screener.py). ⛔ Never a live chain, and every widget says which close it is of.
import { formatNumber } from '../../../../lib/presentation/presentationPrimitives'
import { ASC, DESC, nextSort } from '../../../../lib/presentation/dataGrid/gridSort'
import { CONTRACT, CONTRACTS, INTEREST, IV_RANK, VOLUME, isOptionType } from '../widgetTypes'
import SETS_JSON from './sets.json'

const API = '/api/options-screener'
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
export const count = v => (v == null || !Number.isFinite(Number(v)) ? '—' : formatNumber(Math.round(Number(v))))

// ── which stocks ──
// `of`: the whole market (left out), the stock on this color, the stocks of the Results list on this color, or the ones the
// member names (`stocks`).
export const EVERY = 'every', STOCK = 'stock', LIST = 'list', NAMED = 'named'
export const MOST_STOCKS = 50 // the server takes this many in one question
const SCOPES = { [CONTRACTS]: [EVERY, STOCK, LIST, NAMED], [VOLUME]: [EVERY, LIST, NAMED], [IV_RANK]: [EVERY, LIST, NAMED], [INTEREST]: [EVERY, STOCK] }
export const scopesOf = type => SCOPES[type] || []
export const scopeOf = (type, opts) => (scopesOf(type).includes(opts?.of) ? opts.of : EVERY)

/** This list can put a stock on its color by itself, as a Results list does: it is not about the one already there. */
export const leads = (type, opts) => scopesOf(type).length > 0 && scopeOf(type, opts) !== STOCK

/** "nvda, $AMD" or a kept list as symbols, each once, in the order they were typed. */
export const stocksIn = said => [...new Set((Array.isArray(said) ? said : String(said ?? '').split(/[\s,;]+/)).map(s => String(s).trim().replace(/^\$/, '').toUpperCase()))]
  .filter(s => /^[A-Z][A-Z0-9.-]{0,9}$/.test(s)).slice(0, MOST_STOCKS)
/** Named stocks in a few words: "NVDA, AMD and 3 more". */
export const sayStocks = (all, most = 2) => (all.length > most + 1 ? `${all.slice(0, most).join(', ')} and ${all.length - most} more` : all.join(', '))

/** The columns there is room for: the ones a list can do without go first (`spare`: 1 goes first), the one it is sorted by
 *  stays, and so does every one without a `spare`. Where what is left is still too wide, each has only what it needs (`least`),
 *  so the list does not have to be scrolled sideways. `name`: what the longest name in the first one takes; it is never cut. */
export function columnsThatFit(columns, room, sortedBy = null, name = 0) {
  let kept = name > columns[0].width ? [{ ...columns[0], width: name }, ...columns.slice(1)] : columns
  const wide = () => kept.reduce((n, c) => n + c.width, 0)
  for (const c of columns.filter(o => o.spare && o.key !== sortedBy).sort((a, b) => a.spare - b.spare)) { if (wide() <= room) break; kept = kept.filter(o => o.key !== c.key) }
  return wide() <= room ? kept : kept.map(c => (c.least ? { ...c, width: c.least } : c))
}

// ── contracts ──
// The ready-made sets of filters. The first three are the server's own (`PRESETS`), kept equal by a test.
export const SETS = Object.freeze(SETS_JSON)
export const setNamed = key => SETS.find(s => s.key === key) || null
// One a line of the filters panel. `min`/`max`: the server's names for its two ends.
export const FILTERS = Object.freeze([
  { key: 'dte', label: 'Days left', short: 'days', min: 'dte_min', max: 'dte_max' },
  { key: 'otm', label: 'Distance from the price', short: 'away', unit: '%', min: 'otm_min', max: 'otm_max', hint: 'How far out of the money. Below zero is in the money.' },
  { key: 'delta', label: 'Delta', short: 'delta', min: 'delta_min', max: 'delta_max', hint: 'Without its sign: about 0.50 at the money.' },
  { key: 'iv', label: 'Implied volatility', short: 'IV', unit: '%', min: 'iv_min', max: 'iv_max' },
  { key: 'bid', label: 'Bid', short: 'bid', unit: '$', min: 'bid_min' },
  { key: 'ask', label: 'Ask', short: 'ask', unit: '$', max: 'ask_max' },
  { key: 'spread', label: 'Spread', short: 'spread', unit: '%', max: 'spread_max', hint: 'Ask minus bid, as a share of the middle.' },
  { key: 'oi', label: 'Open interest', short: 'open interest', min: 'oi_min' },
  { key: 'volume', label: 'Volume that day', short: 'volume', min: 'volume_min' },
])
const NUMBERS = FILTERS.flatMap(f => [f.min, f.max].filter(Boolean))
export const CONTRACT_SORTS = Object.freeze(['iv', 'volume', 'open_interest', 'spread_pct', 'abs_delta', 'dte', 'otm_pct', 'ask', 'underlying'])

export function cleanRules(raw) {
  const out = {}
  if (!isObj(raw)) return out
  if (raw.type === 'call' || raw.type === 'put') out.type = raw.type
  for (const k of NUMBERS) { const n = raw[k] === '' || raw[k] == null ? NaN : Number(raw[k]); if (Number.isFinite(n)) out[k] = n }
  return out
}
/** A widget about one stock starts near its price: the market's own first set often has nothing for a quiet stock. */
export const firstSet = opts => (scopeOf(CONTRACTS, opts) === STOCK ? 'near_the_money' : 'high_iv_short_premium')
/** The filters in force: { set: the ready-made set they are of, or null, own: changed since, rules }. */
export function rulesOf(opts) {
  if (isObj(opts?.rules)) return { set: setNamed(opts.set), own: true, rules: cleanRules(opts.rules) }
  const set = setNamed(opts?.set) || setNamed(firstSet(opts))
  return { set, own: false, rules: cleanRules(set.rules) }
}
export const sortOf = (opts, keys, first, dir = 'desc') => (keys.includes(opts?.sort?.key) ? { key: opts.sort.key, dir: opts.sort.dir === 'asc' ? 'asc' : 'desc' } : { key: first, dir })
export const contractSort = opts => sortOf(opts, CONTRACT_SORTS, rulesOf(opts).set?.sort || 'open_interest')

const query = said => { const q = new URLSearchParams(); for (const [k, v] of Object.entries(said)) if (v != null && v !== '') q.set(k, v); const s = q.toString(); return s ? `?${s}` : '' }
/** `symbols`: only these stocks' (null: every stock's). */
export function contractsUrl(opts, symbols = null) {
  const sort = contractSort(opts)
  return `${API}/screen${query({ ...rulesOf(opts).rules, underlyings: symbols?.join(','), sort: sort.key, order: sort.dir })}`
}

const amount = (f, n) => (f.unit === '$' ? `$${n.toFixed(2).replace(/\.00$/, '')}` : `${formatNumber(n, { decimals: Number.isInteger(n) ? 0 : 2 })}${f.unit || ''}`)
/** One filter in words, or null when it is not set: "14 to 60 days", "IV 60% or more", "$0.50 or less". */
export function sayFilter(f, rules) {
  const lo = f.min ? rules[f.min] : undefined, hi = f.max ? rules[f.max] : undefined
  if (lo == null && hi == null) return null
  if (f.key === 'otm') {
    if (lo != null && hi != null && lo === -hi) return `within ${amount(f, hi)} of the price`
    if (lo === 0) return hi == null ? 'out of the money' : `up to ${amount(f, hi)} out of the money`
    if (hi === 0) return lo == null ? 'in the money' : `up to ${amount(f, -lo)} in the money`
    if (lo > 0) return `${amount(f, lo)}${hi == null ? ' or more' : ` to ${amount(f, hi)}`} out of the money`
    if (lo < 0 && hi > 0) return `${amount(f, -lo)} in to ${amount(f, hi)} out of the money`
    if (lo == null && hi > 0) return `no more than ${amount(f, hi)} out of the money`
  }
  if (f.key === 'dte') return lo != null && hi != null ? `${lo} to ${hi} days` : lo != null ? `${lo} days or more` : `${hi} days or less`
  const said = lo != null && hi != null ? `${amount(f, lo)} to ${amount(f, hi)}` : lo != null ? `${amount(f, lo)} or more` : `${amount(f, hi)} or less`
  return f.key === 'otm' ? `${said} ${f.short}` : `${f.short} ${said}`
}
export const sayRules = rules => [rules.type === 'call' ? 'calls' : rules.type === 'put' ? 'puts' : null, ...FILTERS.map(f => sayFilter(f, rules))].filter(Boolean)

// ── unusual volume ──
export const VOLUME_SORTS = Object.freeze(['ratio', 'volume', 'call_share', 'average', 'underlying'])
export const FLOORS = Object.freeze([0, 1000, 5000, 10000, 25000])
/** Below this many contracts a day a ratio says little: a fund that trades three a day leads the list on one print. */
export const FLOOR = 5000
export const floorOf = opts => (FLOORS.includes(opts?.floor) ? opts.floor : FLOOR)
export const volumeSort = opts => sortOf(opts, VOLUME_SORTS, 'ratio')
export function volumeUrl(opts, symbols = null) {
  const sort = volumeSort(opts), floor = symbols ? 0 : floorOf(opts) // of a list of its own every stock counts
  return `${API}/unusual-volume${query({ min_volume: floor || null, symbols: symbols?.join(','), sort: sort.key, order: sort.dir })}`
}
export const callShare = r => (r.call_volume + r.put_volume > 0 ? r.call_volume / (r.call_volume + r.put_volume) : null)

// ── IV rank ──
export const HIGH = 'high', LOW = 'low'
export const endOf = opts => (opts?.end === LOW ? LOW : HIGH)
export const RANK_SORTS = Object.freeze(['iv_rank', 'iv', 'open_interest', 'underlying'])
/** Contracts open. Below this the top of the list is small names with nothing to trade near their price. */
export const RANK_FLOOR = 25000
export const rankFloorOf = opts => (FLOORS.includes(opts?.floor) ? opts.floor : RANK_FLOOR)
export const rankUrl = (opts, symbols = null) => (symbols ? `${API}/iv-percentile${query({ symbols: symbols.join(',') })}` : `${API}/iv-rank${query({ min_open_interest: rankFloorOf(opts) || null })}`)
/** Both answers as one kind of row. The market's come in the order the server ranked them. */
export function rankRows(data, opts, own) {
  const rows = (own ? data?.ranked : data?.[endOf(opts)]) || []
  return rows.map(r => ({ underlying: r.underlying || r.symbol, iv: r.atm_iv, iv_rank: r.iv_rank, low: r.low, high: r.high, open_interest: r.open_interest ?? null, sessions: r.n_sessions ?? r.sessions ?? null }))
}
/** Where volatility stands between its low and its high, 0 to 1, or null. */
export const placeIn = ({ iv, low, high }) => (Number.isFinite(iv) && Number.isFinite(low) && high > low ? Math.min(1, Math.max(0, (iv - low) / (high - low))) : null)

// ── open interest ──
export const SIDES = Object.freeze([['any', 'Calls and puts'], ['call', 'Calls'], ['put', 'Puts']])
export const sideAsked = opts => (['call', 'put'].includes(opts?.side) ? opts.side : 'any')
export const byOf = opts => (opts?.by === 'contracts' ? 'contracts' : 'stocks')
export const INTEREST_SORTS = Object.freeze(['change', 'change_pct', 'oi', 'underlying'])
export function interestUrl(opts, stock = null) {
  const side = sideAsked(opts)
  return stock ? `${API}/oi-change/${encodeURIComponent(stock)}${query({ side: side === 'any' ? null : side })}` : `${API}/oi-change${query({ view: byOf(opts), side: side === 'any' ? null : side })}`
}
// The log is recorded after the close, so a contract that expires on its day is over by the time anyone reads it.
const isOver = (r, day) => !!r.expiration && !!day && r.expiration <= day
/** How many of an answer's contracts have expired, which its list leaves out. */
export const expiredIn = data => (data?.rows || []).filter(r => isOver(r, data.session)).length
/** One kind of row for a stock, a contract, and a contract listed since the day before (all of its interest is the change). */
export const interestRows = (data, stock = null) => (data?.rows || []).filter(r => !isOver(r, data.session)).map(r => {
  const isNew = r.kind === 'new' || (!!r.contract && r.prior_oi == null)
  return { ...r, underlying: stock || r.symbol, session: data.session, isNew, change: isNew ? r.oi : r.change, change_pct: isNew ? null : r.change_pct }
})

// ── one contract ──
/** The contract a card shows for a stock nobody has picked one of: the most open interest, near its price, about a month out. */
export const usualUrl = stock => `${API}/screen${query({ underlyings: stock, dte_min: 14, dte_max: 60, otm_min: 0, otm_max: 15, sort: 'open_interest', order: 'desc', limit: 1 })}`
export const rankOfUrl = stock => `${API}/iv-percentile${query({ symbols: stock })}`

/** Rows in the order a header asks for. A row without the number goes last, whichever way. */
export function sorted(rows, { key, dir }) {
  const way = dir === 'asc' ? 1 : -1
  const of = r => (key === 'call_share' ? callShare(r) : r[key])
  return [...rows].sort((a, b) => {
    const x = of(a), y = of(b)
    if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * way
  })
}
/** The sort a press on a header makes: high to low first, names A to Z first, and the other way when it is on already. */
export const sortAfter = (now, key) => nextSort(now, key, k => (k === 'underlying' || k === 'dte' ? ASC : DESC))

/** A widget's kept choices with everything it does not know taken out (a shared board, a plan of UCT Agent's). */
export function cleanOptions(type, opts) {
  if (!isOptionType(type) || !isObj(opts)) return {}
  const out = {}, keep = (k, v) => { if (v !== undefined) out[k] = v }
  if (scopeOf(type, opts) !== EVERY) out.of = opts.of
  if (out.of === NAMED) out.stocks = stocksIn(opts.stocks)
  if (type === CONTRACTS) {
    keep('set', setNamed(opts.set)?.key)
    if (isObj(opts.rules)) out.rules = cleanRules(opts.rules)
    if (CONTRACT_SORTS.includes(opts.sort?.key)) out.sort = contractSort(opts)
  }
  if (type === VOLUME) { if (FLOORS.includes(opts.floor)) out.floor = opts.floor; if (VOLUME_SORTS.includes(opts.sort?.key)) out.sort = volumeSort(opts) }
  if (type === IV_RANK) { if (opts.end === LOW) out.end = LOW; if (FLOORS.includes(opts.floor)) out.floor = opts.floor; if (RANK_SORTS.includes(opts.sort?.key)) out.sort = sortOf(opts, RANK_SORTS, 'iv_rank') }
  if (type === INTEREST) { if (byOf(opts) === 'contracts') out.by = 'contracts'; if (sideAsked(opts) !== 'any') out.side = opts.side; if (INTEREST_SORTS.includes(opts.sort?.key)) out.sort = sortOf(opts, INTEREST_SORTS, 'change') }
  return type === CONTRACT ? {} : out
}

const SORT_WORDS = { iv: 'implied volatility', volume: 'volume', open_interest: 'open interest', spread_pct: 'spread', abs_delta: 'delta', dte: 'days left', otm_pct: 'distance', ask: 'ask', underlying: 'symbol',
  ratio: 'times its usual', call_share: 'share of calls', average: 'average day', change: 'change', change_pct: 'percent change', oi: 'open interest' }
const saySort = sort => (sort?.key ? `by ${SORT_WORDS[sort.key] || sort.key}, ${sort.key === 'underlying' ? (sort.dir === 'asc' ? 'A to Z' : 'Z to A') : sort.dir === 'asc' ? 'lowest first' : 'highest first'}` : null)
/** What an options widget will show, in a line. `stock`: the one it is placed on; `list`: the name of the list it is about. */
export function sayOptions(type, opts, stock = null, list = null) {
  const of = scopeOf(type, opts)
  if (type === CONTRACT) return stock ? `${stock}, and any contract you select` : 'The contract you select'
  const whose = of === STOCK ? stock || 'The stock you select' : of === LIST ? list || 'The stocks on the list' : of === NAMED ? sayStocks(stocksIn(opts.stocks), 4) || 'The stocks you name' : 'Every stock'
  const now = type === CONTRACTS ? rulesOf(opts) : null
  return [whose, ...(now ? (now.own ? sayRules(now.rules) : [now.set.label]) : []),
    type === VOLUME && of === EVERY && floorOf(opts) ? `at least ${count(floorOf(opts))} contracts` : null,
    type === IV_RANK && of === EVERY ? (endOf(opts) === LOW ? 'lowest in their range' : 'highest in their range') : null,
    type === IV_RANK && of === EVERY && rankFloorOf(opts) ? `at least ${count(rankFloorOf(opts))} contracts open` : null,
    type === INTEREST ? (of !== STOCK && byOf(opts) === 'contracts' ? 'by contract' : null) : null, type === INTEREST && sideAsked(opts) !== 'any' ? `${sideAsked(opts)}s` : null,
    saySort(opts?.sort)].filter(Boolean).join(' · ')
}
const DAY_MS = 86_400_000
/** A contract named by a row that has no quote (open interest): its stock's contracts of that kind on that day. */
export function contractUrl({ underlying, type, expiration, session }) {
  const days = Math.round((Date.parse(expiration) - Date.parse(session)) / DAY_MS)
  return `${API}/screen${query({ underlyings: underlying, type, ...(Number.isFinite(days) && days >= 0 ? { dte_min: days, dte_max: days } : {}), sort: 'open_interest', order: 'desc' })}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "2026-12-24" as "Dec 24", or null. */
export const dayWords = iso => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(iso || ''); return m ? `${MONTHS[m[1] - 1]} ${Number(m[2])}` : null }
/** What a list or a card of quotes says it is of. ⛔ The stock's price beside them is the last trade when they were recorded, not the close. */
export const quotesOf = day => `After ${dayWords(day) ? `the close of ${dayWords(day)}` : 'the last close'}, not live`
export const QUOTES_AT = 'Recorded around 4:30 p.m. Eastern, so the stock price used here can differ from the close on the chart.'
