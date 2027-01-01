/** What a tool of Compass answered, in words: the name of a field ("net_pnl_dollar" is "Net P&L") and its value. */
import { dateWord, money, moneySigned } from '../../../../lib/journal-2-0'
import { etDayOf, tradeDay } from '../../lib/calendar'
import tagWords from '../../lib/tagWords'
import { factorText, hourWord, rText, weekdayWord } from '../analytics/partWords'

const NAMES = {
  trade_count: 'Trades', total_trades: 'Trades', bes: 'Breakeven', avg_r: 'Average R', r_multiple: 'R', win_rate_pct: 'Win rate',
  net_pnl_dollar: 'Net P&L', pnl_dollar: 'P&L', pnl_dollar_net: 'P&L', gross_pnl_dollar: 'Before fees', pnl_pct: 'P&L in percent', pnl_pct_net: 'P&L in percent', pnl_percent: 'P&L in percent',
  avg_gain_pct: 'Average win', avg_loss_pct: 'Average loss', original_stop: 'First stop', entry_price: 'Entry', exit_price: 'Exit', stop_price: 'Stop', current_price: 'Price',
  unrealized_r: 'R so far', risk_pct: 'Risk', entry_date: 'Opened', exit_date: 'Closed', detected_at: 'Found', started_at: 'Started', hold_days: 'Days held',
  avg_days: 'Average days held', median_days: 'Median days held', days: 'Days looked at', checked_days: 'Days looked at', range: 'Dates', account_name: 'Account',
  paid_dollar: 'Paid', received_dollar: 'Received', mistake_tags: 'Mistakes', emotion_tags: 'Feelings', role: 'Who', sym: 'Symbol', ticker: 'Symbol', pattern_name: 'Pattern', tf: 'Timeframe', band: 'Risk per trade',
  day_or_week: 'For', open_count: 'Open positions', hint: 'What it shows', actual_avg: 'What you risked', claimed: 'Your max', n_trades: 'Trades', risk_heat_pct: 'Heat', notional_exposure_pct: 'Invested',
  categories_covered: 'Talked about', categories_remaining: 'Still to come',
  // As they are called in Account settings.
  max_risk_per_trade_pct: 'Max risk per trade', daily_loss_limit_pct: 'Daily loss limit', cooling_off_minutes_after_loss: 'Pause after a loss', a_plus_setups: 'A+ setups',
  a_plus_risk_multiplier: 'Risk on an A+ setup', trading_mode: 'This account trades', default_size_pct: 'Position size', default_r_multiple_target: 'Target',
}
/** Kept for the program, not for a reader. `net_pnl_pct` is the sum of each trade's own percent: no share of anything. */
const LEFT_OUT = /(^|_)id$|_ids$|^(args|filters|r_count|r_source|source_type|net_pnl_pct|account_size_is_default|exists|metadata|created_at|updated_at|user|ok|success|recovery_hint)$/

/** The settings of the app come as "maxRiskPerTradePct", everything else as "max_risk_per_trade_pct". What else names an entry
 *  ("Fri", "0.5-1.0%") is no field, and stays as it is. */
export const plainKey = (key) => (/^[a-z]+([A-Z][a-z]*)+$/.test(key) ? key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) : String(key))
export const isLeftOut = (key) => LEFT_OUT.test(key)
export const fieldName = (key) => (Object.hasOwn(NAMES, key) ? NAMES[key] : tagWords(String(key)))

const RESULT = /pnl|profit(?!_factor)|gain|loss_dollar/
const DOLLARS = /dollar|equity|balance|cash|cost|fee|account_size$|price|stop$|target|^(entry|exit|last|high|low|value)$/
const PERCENT = /_pct$|percent/
const SHARE_OF_ONE = /^(pnl_percent|max_position_pct)$/      // 0.05 is 5%
/** Money, which privacy mode hides. */
export const isMoney = (key, value) => typeof value === 'number' && !PERCENT.test(key) && (RESULT.test(key) || DOLLARS.test(key)) && !/(^|_)(count|days|r_multiple_target)(_|$)/.test(key)
/** The number whose sign colours the value: a result, never a price or a count. */
export const signOf = (key, value) => (typeof value === 'number' && (RESULT.test(key) || /(^|_)r(_multiple)?$/.test(key)) ? value : undefined)

const UNIT = {
  cooling_off_minutes_after_loss: (n) => (n === 1 ? '1 minute' : `${n} minutes`), default_r_multiple_target: (n) => `${n}R`,
  a_plus_risk_multiplier: (n) => `${n} times your max risk`, account_size: (n) => money(Math.round(n)).slice(0, -3),
}
/** Codes that stand for something else than their letters say. */
const CODES = {
  role: { user: 'You', assistant: 'Compass', summary: 'What was said before' }, tf: { D: 'Daily', W: 'Weekly', M: 'Monthly' },
  trading_mode: { both: 'Shares and options', shares: 'Shares only', options: 'Options only' }, verdict: { GO: 'Go', HOLD: 'Hold', SKIP: 'Skip' },
}
const LABEL = /^(side|direction|status|category|severity|result|period|regime|kind|hint|mistake_tags|emotion_tags|categories_\w+)$/
const ISO_DAY = /\b(\d{4}-\d\d-\d\d)(?:T[\d:.]+(?:Z|[+-]\d\d:\d\d)?)?/g

/** A sentence as it is read: with its dates in words. */
export const inWords = (text) => String(text).replace(ISO_DAY, (_, day) => dateWord(day))

/** A value in words, or null where there is nothing to say. */
export function fieldText(key, value) {
  if (value === null || value === undefined || value === '' || typeof value === 'object') return null
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') {
    if (/_at$/.test(key)) { const day = etDayOf(value); return day && dateWord(day) }
    if (Object.hasOwn(UNIT, key)) return UNIT[key](value)
    if (/rate$|^confidence$/.test(key)) return `${Math.round(value <= 1 ? value * 100 : value)}%`
    if (/(^|_)r(_multiple)?$/.test(key)) return rText(value)
    if (key === 'profit_factor') return factorText(value)
    if (PERCENT.test(key)) return `${RESULT.test(key) && value > 0 ? '+' : ''}${Number((SHARE_OF_ONE.test(key) ? value * 100 : value).toFixed(2))}%`
    if (isMoney(key, value)) return RESULT.test(key) ? moneySigned(value) : money(value)
    return Number(value.toFixed(2)).toLocaleString('en-US')
  }
  if (key === 'confidence') return null      // how sure the figures are, for Compass: "medium"
  const text = String(value).trim()
  if (Object.hasOwn(CODES, key) && Object.hasOwn(CODES[key], text)) return CODES[key][text]
  if (/^\d{4}-\d\d-\d\d(T|$)/.test(text)) return dateWord(tradeDay(text) || text.slice(0, 10))
  if (/^\d\d:00$/.test(text)) return hourWord(Number(text.slice(0, 2)))
  if (/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(text) || LABEL.test(key)) return tagWords(text)
  return weekdayWord(inWords(text))
}
