/** How the Insights sections put a figure into words. */
import { TOO_FEW_BELOW } from '../../lib/sampleSize'

export const toneOf = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : undefined)
export const tooFew = (n) => !(n >= TOO_FEW_BELOW)
/** The first word of a fixed wording as the start of a line. */
export const sentence = (words) => `${words[0].toUpperCase()}${words.slice(1)}`
/** A name inside a line: only its first letter goes small ("Results in R" is "results in R"). */
export const inside = (name) => (/^[A-Z][a-z]/.test(name) ? `${name[0].toLowerCase()}${name.slice(1)}` : name)
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/**
 * A win rate with its count: "60% (18 of 30)". Under ten there is no percent to go by: "5 of 7". Where only the share is
 * known (`k` null) it stands alone: break-even trades are not in it, so the count cannot be worked out from it.
 */
export function rateText(share, n, k = null) {
  if (share == null || !n) return '—'
  if (k == null) return `${Math.round(share * 100)}%`
  return tooFew(n) ? `${k} of ${n}` : `${Math.round(share * 100)}% (${k} of ${n})`
}

/** "+0.99R"; an R that rounds to nothing is "0.00R", neither up nor down. */
export function rText(r) {
  if (r == null || !Number.isFinite(r)) return '—'
  const words = r.toFixed(2)
  return Number(words) === 0 ? '0.00R' : `${r > 0 ? '+' : ''}${words}R`
}

/** A profit factor; the server stops counting at 5. */
export const factorText = (v) => (v == null || !Number.isFinite(v) ? '—' : v >= 5 ? '5.0+' : v.toFixed(2))

/** "a", "a and b", "a, b and c". */
export const listed = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`)
/** Of trades whose close is known only by its day: "6 trades have no time of exit and are not in the hours." `any`: others have one, so there are hours to speak of. */
export const noTimeText = (n, any = true) => (any ? `${plural(n, 'trade has', 'trades have')} no time of exit and ${n === 1 ? 'is' : 'are'} not in the hours.` : 'No time of exit was logged, so there is nothing by hour of the day.')
/** Words that stay on one line. */
export const whole = (words) => words.replace(/ /g, '\u00a0')

const WEEKDAYS = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' }
export const weekdayWord = (day) => WEEKDAYS[day] || day
/** An hour of the day, 0 to 23: "9 AM". */
export const hourWord = (h) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`
