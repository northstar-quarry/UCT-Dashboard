/** What a tool of Compass answered, in words: the name of a field ("net_pnl_dollar" is "Net P&L") and its value. */
import { dateWord, money, moneySigned } from '../../../../lib/journal-2-0'
import tagWords from '../../lib/tagWords'
import { factorText, hourWord, rText, weekdayWord } from '../analytics/partWords'

const NAMES = {
  trade_count: 'Trades', bes: 'Break even', avg_r: 'Average R', r_multiple: 'R', net_pnl_dollar: 'Net P&L', net_pnl_pct: 'Net P&L in percent',
  pnl_dollar: 'P&L', pnl_dollar_net: 'P&L', pnl_pct: 'P&L in percent', pnl_pct_net: 'P&L in percent', original_stop: 'First stop', entry_price: 'Entry', exit_price: 'Exit', stop_price: 'Stop',
  entry_date: 'Opened', exit_date: 'Closed', hold_days: 'Days held', avg_days: 'Days held on average', median_days: 'Days held, the middle one',
  key: 'Name', band: 'Risk per trade', prior_outcome: 'After a', n: 'Trades after it', day_or_week: 'For', open_count: 'Open positions', hint: 'What it shows',
}
/** Kept for the program, not for a reader. */
const LEFT_OUT = /(^|_)id$|_ids$|^(args|r_count|confidence|account_size_is_default|exists|metadata|created_at|updated_at|user|ok|success)$/

export const isLeftOut = (key) => LEFT_OUT.test(key)
export const fieldName = (key) => (Object.hasOwn(NAMES, key) ? NAMES[key] : tagWords(String(key)))

const RESULT = /pnl|profit(?!_factor)|gain|loss_dollar/
const DOLLARS = /dollar|equity|balance|cash|cost|fee|account_size$|price|stop$|target|^(entry|exit|last|high|low|value)$/
const PERCENT = /_pct$|percent/
/** Money, which privacy mode hides. */
export const isMoney = (key, value) => typeof value === 'number' && !PERCENT.test(key) && (RESULT.test(key) || DOLLARS.test(key)) && !/(^|_)(count|days)(_|$)/.test(key)
/** The number whose sign colours the value: a result, never a price or a count. */
export const signOf = (key, value) => (typeof value === 'number' && (RESULT.test(key) || /(^|_)r(_multiple)?$/.test(key)) ? value : undefined)

/** A value in words, or null where there is nothing to say. */
export function fieldText(key, value) {
  if (value === null || value === undefined || value === '' || typeof value === 'object') return null
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') {
    if (/rate$/.test(key)) return `${Math.round(value <= 1 ? value * 100 : value)}%`
    if (/(^|_)r(_multiple)?$/.test(key)) return rText(value)
    if (key === 'profit_factor') return factorText(value)
    if (PERCENT.test(key)) return `${RESULT.test(key) && value > 0 ? '+' : ''}${Number(value.toFixed(2))}%`
    if (isMoney(key, value)) return RESULT.test(key) ? moneySigned(value) : money(value)
    return Number(value.toFixed(2)).toLocaleString('en-US')
  }
  const text = String(value).trim()
  if (/^\d{4}-\d\d-\d\d(T|$)/.test(text)) return dateWord(text.slice(0, 10))
  const range = /^(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)$/.exec(text)
  if (range) return `${dateWord(range[1])} to ${dateWord(range[2])}`
  if (/^\d\d:00$/.test(text)) return hourWord(Number(text.slice(0, 2)))
  if (/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(text)) return tagWords(text)
  return weekdayWord(text)
}
