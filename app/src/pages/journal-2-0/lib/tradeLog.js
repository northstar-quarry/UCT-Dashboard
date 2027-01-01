// The trade log: every figure of a closed trade, what its columns are called, which of them a member sees first, how each one sorts,
// and what the trades come to together. The table draws a row's figures and sorts by the same ones (as positionColumns.js does for
// what is open), so a column cannot sort by a number it does not show.
import { dateWord, isStop } from '../../../lib/journal-2-0'
import { symbolKey } from '../../../lib/journal-2-0/scope'
import { tradeDay } from './calendar'
import { optionFits } from './optionCalcs'

export const TRADE_COLUMNS = [
  { key: 'symbol', label: 'Symbol', nonHideable: true, align: 'left' },
  { key: 'side', label: 'Side', align: 'left', tooltip: 'Long or short' },
  { key: 'account', label: 'Account', align: 'left', tooltip: 'The account it is in' },
  { key: 'entryDate', label: 'Entry date', align: 'left', tooltip: 'The day it was opened' },
  { key: 'exitDate', label: 'Exit date', align: 'left', tooltip: 'The day it was closed' },
  { key: 'shares', label: 'Shares', align: 'right', tooltip: 'How many were closed. For an option, contracts' },
  { key: 'entryPrice', label: 'Entry', align: 'right', tooltip: 'Your average entry price' },
  { key: 'exitPrice', label: 'Exit', align: 'right', tooltip: 'Your average exit price' },
  { key: 'pnlDollarNet', label: 'P&L', align: 'right', tooltip: 'What it made, after fees' },
  { key: 'pnlPercent', label: 'P&L %', align: 'right', tooltip: 'The same as a percent of what you paid, before fees. For an option trade: of the premium, after fees' },
  { key: 'rMultiple', label: 'R', align: 'right', tooltip: 'What it made against what you risked: the way from your entry to your first stop, or the most an option trade could lose' },
  { key: 'holdDays', label: 'Held', align: 'right', tooltip: 'Days from entry to exit' },
  { key: 'setup', label: 'Setup', align: 'left' },
  { key: 'result', label: 'Result', align: 'left', tooltip: 'Win, loss or breakeven, by the range you set for breakeven', hiddenByDefault: true },
  { key: 'pnlDollar', label: 'Before fees', align: 'right', tooltip: 'What it made before fees', hiddenByDefault: true },
  { key: 'fees', label: 'Fees', align: 'right', tooltip: 'Commissions and fees', hiddenByDefault: true },
  { key: 'originalStop', label: 'First stop', align: 'right', tooltip: 'The stop it was opened with. R is worked out from it', hiddenByDefault: true },
]

/** The sets this table wrote to storage by itself before 2026-12-28, when it saved on every visit (useGridColumns.js): the first set
 *  of columns, as it grew, and the order a set got when a column was added to it later. */
const [NET, LATE] = [['pnlDollarNet', 'fees'], { hidden: ['originalStop'] }]
const EARLY = ['symbol', 'result', 'shares', 'entryPrice', 'entryDate', 'exitPrice', 'exitDate', 'pnlDollar', 'pnlPercent', 'rMultiple', 'holdDays', 'setup', 'originalStop']
const FULL = ['symbol', 'result', 'shares', 'entryPrice', 'entryDate', 'exitPrice', 'exitDate', 'pnlDollar', 'pnlDollarNet', 'fees', 'pnlPercent', 'rMultiple', 'holdDays', 'setup', 'originalStop']
const TWO_HIDDEN = ['fees', 'originalStop']
export const FORMER_TRADE_DEFAULTS = [
  { order: ['symbol', 'side', ...FULL.slice(1)], hidden: TWO_HIDDEN },
  { order: FULL, hidden: TWO_HIDDEN },
  { order: [...FULL, 'side'], hidden: TWO_HIDDEN },
  { order: EARLY, ...LATE },
  { order: [...EARLY, ...NET], ...LATE },
  { order: [...EARLY, ...NET, 'side'], ...LATE },
  { order: [...EARLY, 'side', ...NET], ...LATE },
]

/** What a card leaves out when it has no room for every column, the least needed first (lib/fitColumns.js). */
export const SPARE_TRADE_COLUMNS = ['originalStop', 'fees', 'pnlDollar', 'result', 'entryPrice', 'exitPrice', 'shares', 'holdDays', 'entryDate', 'account', 'side', 'pnlPercent', 'setup']

/** Privacy mode masks the member's own size and money. Prices, percents and R stay. */
export const PRIVATE_TRADE_COLUMNS = new Set(['shares', 'pnlDollarNet', 'pnlDollar', 'fees'])

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
/** What a result is called, everywhere in the Journal. */
export const RESULTS = { Win: 'Win', Loss: 'Loss', BE: 'Breakeven' }

/** Why an option trade has no R. A broker says what it made and not what it could have lost, and a call sold bare could lose without end. */
export const NO_OPTION_R = 'An option trade has an R when you closed it in the Journal and its loss was limited.'

/** Why none of these trades has an R, for the kinds they are. */
export function noRWords(trades) {
  const options = trades.filter(t => t.isOption).length
  if (!options) return 'None of them had a stop, so there is nothing to compare them with.'
  return options === trades.length ? NO_OPTION_R
    : 'A share trade has an R when it had a stop, an option trade when you closed it in the Journal and its loss was limited.'
}

/** After fees. A trade from before fees were kept has only the one number. */
export const netOf = t => num(t.pnlDollarNet) ?? num(t.pnlDollar)

/** Every figure of one row. null: there is none. `accountNames` (hooks/useAccountNames.js): by id, while several accounts stand in one table.
 */
export function tradeFigures(t, accountNames = null) {
  return {
    symbol: t.symbol, side: t.side || null, account: accountNames?.get(t.accountId) ?? null, entryDate: t.entryDate || null, exitDate: t.exitDate || null, shares: num(t.shares),
    entryPrice: num(t.entryPrice), exitPrice: num(t.exitPrice), pnlDollarNet: netOf(t), pnlPercent: num(t.pnlPercent), rMultiple: num(t.rMultiple),
    holdDays: num(t.holdDays), setup: t.setup || null, result: RESULTS[t.result] || null, pnlDollar: num(t.pnlDollarGross) ?? num(t.pnlDollar), fees: num(t.fees) > 0 ? t.fees : null,
    originalStop: isStop(t.originalStop, t.entryPrice) ? t.originalStop : null,
  }
}

const WORDS = new Set(['symbol', 'side', 'account', 'setup', 'result'])
const DAYS = new Set(['entryDate', 'exitDate'])
const later = (a, b) => (a === b ? 0 : a < b ? 1 : -1)
const moment = (iso) => { const at = Date.parse(iso); return Number.isNaN(at) ? -Infinity : at }
const places = new WeakMap()      // worked out once for a row: a sort asks for it again and again
const placeOf = (t) => {
  if (!places.has(t)) places.set(t, [
    tradeDay(t.exitDate) || '', moment(t.exitDate), moment(t.firstSeen ?? t.entryDate), t.isOption ? 0 : 1, t.tradeRef?.startsWith('ext:') ? t.tradeRef.slice(4) : '', String(t.id),
  ])
  return places.get(t)
}
/** The order the log starts in, and the one a trade's own page walks to its neighbours in: what was closed last stands first, as in the
 *  calendar and in every "recent trades". It was the entry date, so a position held for weeks came out deep in the list on the day it was
 *  closed, and on a card without room for the entry date the rows looked shuffled (2026-12-28).
 *  Trades of one moment (some brokers send the day alone) go by the server's order, filters.py `close_order`: the one opened later first,
 *  then a share trade before an option trade. So "the last 20" here are the 20 that Performance and Insights count (2026-12-30). */
export const closedLast = (a, b) => {
  const [x, y] = [placeOf(a), placeOf(b)]
  const at = x.findIndex((v, i) => v !== y[i])
  return at < 0 ? 0 : later(x[at], y[at])
}
// A column of days goes by the day in New York and then by the moment, as closedLast does. It went by the letters of the stamp, so one
// moment written in two ways ("16:00-04:00", "20:00Z") was no tie, and the two stood the other way round than everywhere else.
const stamp = iso => (iso ? `${tradeDay(iso) || ''} ${String(Math.max(moment(iso), 0)).padStart(16, '0')}` : null)
/** The table's sort, for the grid's one rule (useGridSort.js). Each row carries its figures as `is`. */
export const TRADES_SORT = Object.freeze({
  initialKey: 'exitDate',
  initialDir: 'desc',
  // the first press on a word goes A to Z, on a figure or a date the biggest or newest first
  defaultDirFor: key => (WORDS.has(key) ? 'asc' : 'desc'),
  valueOf: (key, row) => (DAYS.has(key) ? stamp(row.is[key]) : row.is[key]),
  isNumeric: key => !WORDS.has(key) && !DAYS.has(key),
  tiebreak: (a, b) => closedLast(a.of, b.of),
})

/** "Oct 26", or "Oct 19 – Oct 23" when it was held over a night. Its last day alone, where nobody knows when it was opened. Both in one
 *  year that is not this one: it is said once, at the end (as in rangeDays.js). A phone's line has no room for it twice. */
export function tradeDays(t) {
  const [from, to] = [dateWord(t.entryDate), dateWord(t.exitDate)]
  if (from === to || !t.entryDate) return to
  const year = /, \d{4}$/.exec(to)?.[0]
  return `${year && from.endsWith(year) ? from.slice(0, -year.length) : from} – ${to}`
}

/** What a list of closed trades comes to. A break-even trade is one of the trades and in the money, and neither won nor lost: the
 *  boards' own definitions (api/services/journal_two/measures.py), so the same trades have the same win rate on both. */
export function tradeTotals(trades) {
  const won = trades.filter(t => t.result === 'Win').length
  const lost = trades.filter(t => t.result === 'Loss').length
  const rs = trades.map(t => num(t.rMultiple)).filter(r => r != null)
  return {
    trades: trades.length, won, decided: won + lost,
    net: trades.reduce((sum, t) => sum + (netOf(t) ?? 0), 0),
    averageR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null, withR: rs.length,
  }
}

/** The filter as the server takes it, without its page: the log reads every trade that matches at once. */
export function everyMatch(apiParams) {
  const { limit: _limit, offset: _offset, ...rest } = apiParams || {}
  return rest
}

/** Closed on one of the days a filter asks for: the trading day in New York, as the server counts it and the log writes it. (It read the
 *  day in Greenwich: an option closed on Friday evening was left out of a week that ended on that Friday, 2026-12-28.) */
const onItsDays = (row, { from, to }) => {
  const day = tradeDay(row.exitDate) || ''
  return !(from && day < from) && !(to && day > to)
}

/**
 * Whether a closed option strategy (a row of optionClosedToRow) belongs among the trades a filter shows: by the filter (optionFits)
 * and by the day it was closed. The server filters the shares; the options are added here.
 */
export const optionInScope = (row, scope) => optionFits(row.strategy, scope) && onItsDays(row, scope)

/** The same for a share trade, by the server's own rule (filters.py `trades_where`), for a list that is already here: a trade's own page
 *  finds the one before and the one after among them. A trade fits a tag when it is one of its mistakes or one of its feelings. */
export function tradeInScope(t, scope) {
  const { symbol, exact = false, sides, setups, tags } = scope
  const want = symbolKey(symbol), its = symbolKey(t.symbol)
  if (want && !(exact ? its === want : its.startsWith(want))) return false
  if (sides?.length && !sides.includes(t.side)) return false
  if (setups?.length && !setups.includes(t.setup)) return false
  if (tags?.length && !tags.some((x) => t.mistakeTags?.includes(x) || t.emotionTags?.includes(x))) return false
  return onItsDays(t, scope)
}
