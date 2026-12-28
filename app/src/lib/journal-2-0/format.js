/**
 * Journal 2.0 — display formatters.
 * Spec §14.8.
 *
 * Separation of concerns: calculations.js returns raw numbers (or null).
 * This module turns them into display strings. Every render call goes
 * through here so rounding and dash-rendering rules live in one place.
 */

const DASH = '—'

/**
 * USD with thousands separator and 2 dp.
 *   $1,234.56   -$250.00   $0.00
 * Null → `—`.
 * @param {number|null|undefined} n
 */
export const money = (n) => {
  if (n == null || !Number.isFinite(n)) return DASH
  const sign = n < 0 ? '-' : ''
  const abs = Math.abs(n)
  return `${sign}$${abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

/**
 * Money with an explicit + sign on positives. Used for P&L cells.
 *   +$1,234.56   -$250.00   $0.00
 * @param {number|null|undefined} n
 */
export const moneySigned = (n) => {
  if (n == null || !Number.isFinite(n)) return DASH
  if (n > 0) return `+${money(n)}`
  return money(n)
}

/**
 * Percent formatter. Input is a ratio (0.20 → "20.00%") OR already a
 * percent (20 → "20.00%") — controlled by `isRatio`.
 * Null → `—`.
 *
 * @param {number|null|undefined} n
 * @param {{ dp?: number, signed?: boolean, isRatio?: boolean }} [opts]
 */
export const percent = (n, opts = {}) => {
  if (n == null || !Number.isFinite(n)) return DASH
  const { dp = 2, signed = false, isRatio = true } = opts
  const value = isRatio ? n * 100 : n
  const formatted = value.toFixed(dp)
  if (signed && value > 0) return `+${formatted}%`
  return `${formatted}%`
}

/**
 * R-multiple. 1 dp per §14.8. Signed. Null → `—`.
 * @param {number|null|undefined} n
 */
export const rMultiple = (n) => {
  if (n == null || !Number.isFinite(n)) return DASH
  const formatted = n.toFixed(1)
  if (Number(formatted) === 0) return '0.0R'      // never "-0.0R": that small it is neither
  if (n > 0) return `+${formatted}R`
  return `${formatted}R`
}

/**
 * Share count.
 * - Non-fractional: integer display.
 * - Fractional: up to 4 dp, trailing zeros stripped (0.5, not 0.5000).
 *
 * @param {number|null|undefined} n
 * @param {boolean} allowFractional
 */
export const shares = (n, allowFractional) => {
  if (n == null || !Number.isFinite(n)) return DASH
  if (!allowFractional) return String(Math.round(n))
  // 4 dp then strip trailing zeros and trailing decimal point
  const rounded = Math.round(n * 10000) / 10000
  const s = rounded.toFixed(4)
  return s.replace(/\.?0+$/, '') || '0'
}

// A day typed without a time is stored as exact midnight UTC. That is the DAY, not a moment: read in New York it is the
// evening before, so a position entered 12/20 was shown as 12/19. Same rule as the server's `timeutil._is_date_only`.
const TYPED_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00(?:\.0+)?)?(?:Z|\+00:00))?$/

/** [yyyy, mm, dd] of the trading day `d` names, or null: a typed day as typed, a moment as its day in New York. */
const dayParts = (d) => {
  const typed = typeof d === 'string' && TYPED_DAY.exec(d.trim())
  const date = typeof d === 'string' ? new Date(d) : d
  if (Number.isNaN(date.getTime())) return null
  if (typed) return typed.slice(1, 4)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: '2-digit', day: '2-digit', year: 'numeric',
  }).formatToParts(date)
  const of = (type) => parts.find((p) => p.type === type)?.value
  return [of('year'), of('month'), of('day')]
}

/**
 * Date for table cells: MM/DD/YY, the trading day in New York whatever zone the viewer is in.
 * @param {string|Date|null|undefined} d
 */
export const dateShort = (d) => {
  const day = d ? dayParts(d) : null
  return day ? `${day[1]}/${day[2]}/${day[0].slice(-2)}` : DASH
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/**
 * A day in words, as the Journal's boards write it: "Dec 21", with the year only when it is not this one.
 * @param {string|Date|null|undefined} d
 * @param {number} [thisYear]
 */
export const dateWord = (d, thisYear = new Date().getFullYear()) => {
  const day = d ? dayParts(d) : null
  if (!day) return DASH
  return `${MONTHS[Number(day[1]) - 1]} ${Number(day[2])}${Number(day[0]) === thisYear ? '' : `, ${day[0]}`}`
}

/**
 * Date for modal/form inputs: MM/DD/YYYY. The same day as dateShort.
 * @param {string|Date|null|undefined} d
 */
export const dateLong = (d) => {
  const day = d ? dayParts(d) : null
  return day ? `${day[1]}/${day[2]}/${day[0]}` : DASH
}

/**
 * Profit factor: number or '∞' or '0'.
 * @param {number|null|undefined} n
 */
export const profitFactor = (n) => {
  if (n == null || !Number.isFinite(n)) {
    return n === Infinity ? '∞' : DASH
  }
  if (n === 0) return '0.00'
  return n.toFixed(2)
}

/**
 * Hold-days formatter: "1.2d", "0d".
 * @param {number|null|undefined} n
 */
export const holdDaysDisplay = (n) => {
  if (n == null || !Number.isFinite(n)) return DASH
  return `${n.toFixed(1)}d`
}
