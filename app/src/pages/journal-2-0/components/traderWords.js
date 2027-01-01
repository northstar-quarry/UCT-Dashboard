/** How a trader's figures of the whole record are said, in the list and on their page. */
import { rText, rateText } from './analytics/partWords'
import { activeStop, isStop, stopInProfit } from '../../../lib/journal-2-0/calculations'

// Out of percents, not dollars (no dollar amount is shared): named apart from the Journal's own profit factor.
export const FACTOR_HINT = 'Percent gained on winning trades over percent lost on losing trades. No dollar amounts are shared.'

/** "58% (240 of 412)", under ten trades "5 of 7"; `winRate` comes as a percent. Break-even trades are not in it. */
export const winRateWords = ({ winRate, wins, losses }) => (winRate == null ? '—' : rateText(winRate / 100, wins + losses, wins))
export const averageR = ({ avgRMultiple }) => rText(avgRMultiple)
/** No factor although there are wins: there was no loss to divide by. */
export const factorWords = ({ profitFactor, wins, losses }) => (profitFactor != null ? profitFactor.toFixed(2) : wins > 0 && !losses ? 'No losses' : '—')

/** Where the stop of an open position is now, and what to call a moved one. None at all: a broker's import has its entry price for one.
 *  (Until 2026-12-31 every moved stop was "at breakeven", also one in profit, and a position without a stop showed its entry.) */
export function stopOf(x) {
  const moved = x.raiseToBreakeven && x.breakevenStop > 0
  const stop = moved || isStop(x.stopPrice, x.entryPrice) ? activeStop(x) : null
  return { stop, word: !moved ? '' : !isStop(stop, x.entryPrice) ? 'breakeven' : stopInProfit(x.side, x.entryPrice, stop) ? 'in profit' : 'moved' }
}

/** "3.5 days", "1 day", "Same day". */
export function heldWords(days) {
  if (days == null || !Number.isFinite(days)) return '—'
  const n = Math.round(days * 10) / 10
  return n === 0 ? 'Same day' : `${n} ${n === 1 ? 'day' : 'days'}`
}
