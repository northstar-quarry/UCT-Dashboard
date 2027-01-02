/** What the import window says about a file: its columns, and the rows that could not be read. */
import { plural } from './analytics/partWords'

/** What a trade is made of, in the order of the window, and the words a column with it is likely to carry. */
export const FIELDS = [
  { key: 'symbol', label: 'Symbol', needed: true, like: ['symbol', 'ticker'] },
  { key: 'side', label: 'Side', needed: true, like: ['side', 'direction', 'action', 'b/s', 'buy/sell', 'buysell', 'long/short', 'longshort'] },
  { key: 'entry_date', label: 'Entry date', needed: true, like: ['entrydate', 'buydate', 'opendate', 'dateopened'] },
  { key: 'exit_date', label: 'Exit date', needed: true, like: ['exitdate', 'selldate', 'closedate', 'dateclosed'] },
  { key: 'entry_price', label: 'Entry price', needed: true, like: ['entryprice', 'buyprice', 'openprice', 'openpx', 'entrypx', 'avgentry', 'buy'] },
  { key: 'exit_price', label: 'Exit price', needed: true, like: ['exitprice', 'sellprice', 'closeprice', 'closepx', 'exitpx', 'avgexit', 'sell'] },
  { key: 'shares', label: 'Shares', needed: true, like: ['shares', 'quantity', 'qty', 'count', 'size'] },
  { key: 'original_stop', label: 'Stop', like: ['stop'] },
  { key: 'setup', label: 'Setup', like: ['setup', 'strategy', 'pattern'] },
  { key: 'notes', label: 'Notes', like: ['notes', 'comment', 'memo'] },
]
const NAMES = Object.fromEntries(FIELDS.map((x) => [x.key, x.label]))

/** The columns by their own names: the longest likeness first, so "BuyDate" is the entry date and not the entry price. */
export function guessColumns(headers) {
  const plain = (s) => s.toLowerCase().replace(/[\s_-]/g, '').replace('account', '')   // "Account" is no "count"
  const likes = FIELDS.flatMap(({ key, like }) => like.map((word) => ({ key, word }))).sort((a, b) => b.word.length - a.word.length)
  const found = {}
  const taken = new Set()
  for (const { key, word } of likes) {
    if (found[key]) continue
    const header = headers.find((h) => h && !taken.has(h) && plain(h).includes(word))
    if (header) { found[key] = header; taken.add(header) }
  }
  return found
}
export const columnsMissing = (columns) => FIELDS.filter((x) => x.needed && !columns[x.key])

/** "Side", "Side and Shares", "Side, Shares and Entry price". */
export const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

// What the server reads (csv_import.py `_parse_dt`, `_norm_side`): a day with or without a time, the month before the day, and
// how a trade was opened, in the words of a journal or of a broker.
const A_DAY = '2026-12-24 or 12/24/2026'
const SIDE = /^(long|buy|short|sell)|^(l|b|bought|bto|s|sold|sht|ss|sto)$/i
function isDay(text) {
  const [on] = text.split(/T| (?=.*:)/)
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(on)
  const us = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/.exec(on)
  const [y, m, d] = (iso ? iso.slice(1) : us ? [us[3], us[1], us[2]] : []).map(Number)
  const day = new Date(Date.UTC(y < 100 ? 2000 + y : y, m - 1, d))
  return day.getUTCMonth() === m - 1 && day.getUTCDate() === d      // 31/12/2026 is no day of the calendar
}
/** Why a column with this in it will not be read, from the first value it holds. Null when it looks right. */
export function columnProblem(key, value) {
  const v = String(value ?? '').trim()
  if (!v) return null
  if (key.endsWith('_date')) return isDay(v) ? null : `Says “${v}”. A date has to look like ${A_DAY}.`
  if (key === 'side') return SIDE.test(v) ? null : `Says “${v}”. It has to say Long or Short.`
  if (['shares', 'entry_price', 'exit_price', 'original_stop'].includes(key)) return Number.isFinite(Number(v.replace(/[$,]/g, ''))) ? null : `Says “${v}”. It has to be a number.`
  return null
}

const name = (key) => NAMES[key.trim().toLowerCase().replace(/ /g, '_')] || `${key[0].toUpperCase()}${key.slice(1).replace(/_/g, ' ')}`
const says = (v) => (v ? `, it says “${v}”` : '')
/** The reader's own reports, said for a trader. What is not known here is shown as it came. */
const REPORTS = [
  [/^(.+) must be a number \(got '(.*)'\)$/, (m) => `${name(m[1])} is not a number${says(m[2])}`],
  [/^(.+) must be ISO date \S+ \(got '(.*)'\)$/, (m) => (m[2] ? `${name(m[1])} has to look like ${A_DAY}${says(m[2])}` : `${name(m[1])} is missing`)],
  [/^(.+) is in the future \(got '(.*)'\)$/, (m) => `${name(m[1])} has not come yet${says(m[2])}`],
  [/^side must be Long or Short \(got '(.*)'\)$/, (m) => (m[1] ? `Side has to be Long or Short${says(m[1])}` : 'Side is missing')],
  [/^(.+) is required$/, (m) => `${name(m[1])} is missing`],
  [/^symbol missing/, () => 'Symbol is missing'],
  [/^(.+) must be > 0/, (m) => `${name(m[1])} has to be more than zero`],
  [/^(.+) must be >= 0/, (m) => `${name(m[1])} cannot be less than zero`],
  [/^exit.date cannot be before entry.date$/, () => 'The exit date is before the entry date'],
  [/^open\/entry date unparseable/, () => 'The entry date cannot be read'],
  [/^close\/exit date unparseable/, () => 'The exit date cannot be read'],
  [/ needs .*date/i, () => 'The number of shares, the price or the date cannot be read'],
  [/^(\S+) sell with no prior buy/, (m) => `${m[1]} is sold, but this file does not hold its buy. Log a short sale by hand`],
  [/^(\S+) sell of .* exceeds held/, (m) => `More ${m[1]} is sold than this file buys. Log a short sale by hand`],
]
export function rowReport(message) {
  const text = String(message || '')
  for (const [test, say] of REPORTS) { const m = test.exec(text); if (m) return say(m) }
  return text ? `${text[0].toUpperCase()}${text.slice(1).replace(/\.$/, '')}` : 'It cannot be read'
}

/** The rows that could not be read, a line each: [{ row, words }]. */
export function badRows(errors = []) {
  const rows = new Map()
  for (const e of errors) rows.set(e.row, [...(rows.get(e.row) || []), rowReport(e.message)])
  return [...rows].map(([row, reports]) => ({ row, words: `${reports.join('. ')}.` }))
}

const JOURNALS = { tradezella: 'TradeZella', tradervue: 'Tradervue', tradersync: 'TraderSync', schwab: 'Schwab', ibkr: 'IBKR', etrade: 'E*TRADE' }
export const formatName = (format) => JOURNALS[format] || null

/** Why nothing came in: no trade in the file, none that could be read, or all of them here already. */
export function whyNothing({ trades, bad, already }) {
  if (trades > 0 && already >= trades) return trades === 1 ? 'The one trade in this file is in your Journal already.' : `All ${trades.toLocaleString('en-US')} trades in this file are in your Journal already.`
  if (bad > 0) return `${bad === 1 ? 'One row' : plural(bad, 'row')} could not be read, and there is no other closed trade in the file.`
  return 'This file has no closed trade in it. A position that is still open stays out.'
}
