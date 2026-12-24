/**
 * Calendar helpers — color intensity, date math, formatting.
 */

const DOW_SHORT = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

/** Gain bracket → CSS class suffix; loss bracket → negative suffix */
// `mix`: how much of the theme's gain or loss colour a day is tinted with. Kept low enough that the day's figures, and
// the small ones under them, stay readable on it; a full-strength block drowned both.
const PCT_BRACKETS = [
  { min: 0.01, mix: 34 },
  { min: 0.005, mix: 22 },
  { min: 0.001, mix: 12 },
]

const DOLLAR_BRACKETS = [
  { min: 1000, mix: 34 },
  { min: 250, mix: 22 },
  { min: 50, mix: 12 },
]

const R_BRACKETS = [
  { min: 2.0, mix: 34 },
  { min: 1.0, mix: 22 },
  { min: 0.5, mix: 12 },
]

function bucketMix(value, brackets) {
  const abs = Math.abs(value)
  for (const b of brackets) {
    if (abs >= b.min) return b.mix
  }
  return 0
}

/**
 * @param {number} value      - signed metric (pnlPercent, pnlDollar, rSum)
 * @param {'pct'|'dollar'|'r'} mode
 * @returns {string} a tint of the theme's own --gain / --loss, or 'transparent'
 */
export function cellBackground(value, mode = 'pct') {
  if (value == null || value === 0) return 'transparent'
  const brackets =
    mode === 'dollar' ? DOLLAR_BRACKETS :
    mode === 'r'      ? R_BRACKETS :
                        PCT_BRACKETS
  const mix = bucketMix(value, brackets)
  if (mix === 0) return 'transparent'
  return `color-mix(in srgb, var(${value > 0 ? '--gain' : '--loss'}) ${mix}%, transparent)`
}

/** Saturday or Sunday, for a YYYY-MM-DD day. */
export function isWeekend(date) {
  const [y, m, d] = String(date).split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return dow === 0 || dow === 6
}

/**
 * Build the 7-column grid for a month, rounded to whole weeks.
 * Returns weeks: Array<Array<{date: string, day: number, inMonth: boolean}>>.
 * Sunday-start (US convention).
 */
export function buildMonthGrid(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1))
  const firstDow = first.getUTCDay() // 0=Sun
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()

  const cells = []
  // Leading blank padding from prior month
  for (let i = 0; i < firstDow; i++) {
    cells.push(null)
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    cells.push({ date: dateStr, day: d, inMonth: true })
  }
  // Trailing blanks to round to whole weeks
  while (cells.length % 7 !== 0) cells.push(null)

  const weeks = []
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7))
  }
  return weeks
}

export function monthLabel(year, month) {
  return `${MONTH_NAMES[month - 1]} ${year}`
}

export function dowLabels() {
  return DOW_SHORT
}

// Intl resolves the Eastern offset for the instant it is handed, so this stays right across
// both daylight-saving changes. en-CA renders YYYY-MM-DD.
const ET_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/**
 * The Eastern TRADING day of a moment, as YYYY-MM-DD, or null.
 * Reads a leading `YYYY-MM-DD` string as that day, and a number as epoch seconds or
 * milliseconds. ⛔ Never `toISOString()` for this: UTC is already tomorrow from 8 pm Eastern
 * in summer and 7 pm in winter, which is when a trader reviews.
 * This is the ONE place that turns a moment into an Eastern day: `todayET` below, the chart
 * block's cutoff (`tsToAnchorDay`) and the plan panel's as-of day all answer through it.
 */
export function etDayOf(v) {
  if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const d = new Date(v > 10_000_000_000 ? v : v * 1000)
  return Number.isNaN(d.getTime()) ? null : ET_DAY.format(d)
}

/** Returns YYYY-MM-DD for "today" in America/New_York (consistent with backend).
 *  `now` is the instant to read (default: the clock), so a caller that already
 *  holds an instant gets its Eastern day from this ONE place. */
export function todayET(now = new Date()) {
  return ET_DAY.format(now)
}

export function monthOffset(year, month, delta) {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1))
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }
}

/** Format a P&L $ value like "+$83.00" / "-$50.00" / "$0". */
export function fmtSignedDollar(value, dp = 2) {
  if (value == null) return ''
  if (value === 0) return '$0'
  const sign = value > 0 ? '+' : '-'
  // Grouped like every other amount in the app: +$8,454.10, never +$8454.10.
  const abs = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })
  return `${sign}$${abs}`
}

/** Format percent like "+0.17%" / "-1.20%". */
export function fmtSignedPct(value, dp = 2) {
  if (value == null) return ''
  const pct = value * 100
  const sign = pct > 0 ? '+' : (pct < 0 ? '' : '')
  return `${sign}${pct.toFixed(dp)}%`
}

/** Format R like "+4.2R" / "-1.5R" / "0R". */
export function fmtSignedR(value, dp = 1) {
  if (value == null) return ''
  if (value === 0) return '0R'
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toFixed(dp)}R`
}
