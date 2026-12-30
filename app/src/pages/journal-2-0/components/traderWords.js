/** How a trader's figures of the whole record are said, in the list and on their page. */
import { rText, rateText } from './analytics/partWords'

// Out of percents, not dollars (no dollar amount is shared): named apart from the Journal's own profit factor.
export const FACTOR_HINT = 'Percent gained on winning trades over percent lost on losing trades. No dollar amounts are shared.'

/** "58% (240 of 412)", under ten trades "5 of 7"; `winRate` comes as a percent. Break-even trades are not in it. */
export const winRateWords = ({ winRate, wins, losses }) => (winRate == null ? '—' : rateText(winRate / 100, wins + losses, wins))
export const averageR = ({ avgRMultiple }) => rText(avgRMultiple)
/** No factor although there are wins: there was no loss to divide by. */
export const factorWords = ({ profitFactor, wins, losses }) => (profitFactor != null ? profitFactor.toFixed(2) : wins > 0 && !losses ? 'No losses' : '—')

/** "3.5 days", "1 day", "Same day". */
export function heldWords(days) {
  if (days == null || !Number.isFinite(days)) return '—'
  const n = Math.round(days * 10) / 10
  return n === 0 ? 'Same day' : `${n} ${n === 1 ? 'day' : 'days'}`
}
