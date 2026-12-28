/**
 * Calendar helpers — color intensity, date math, formatting.
 */
import { shortDollar } from './shortDollar'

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

const WORDS_ON_TINT = 'color-mix(in srgb, var(--text-bright) 84%, transparent)'
/** What a day's tile wears: its tint and small words that read on it (a theme's own grey falls to 3.3:1 on the strongest).
 *  Undefined for a day too close to even for one: it keeps the stylesheet's own fill. */
export function dayTile(value, mode) {
  const background = cellBackground(value, mode)
  return background === 'transparent' ? undefined
    : { background, '--text': WORDS_ON_TINT, '--text-muted': WORDS_ON_TINT, '--set-rest': WORDS_ON_TINT, '--set-dim': WORDS_ON_TINT }
}

/** What a day stands out for, most urgent first, as `{ key, icon, words }`. A day of the month or the week shows two. */
export function dayMarks(summary, { noted = false, tilt = true } = {}) {
  const expiring = summary?.expiringCount || 0
  return [
    tilt && summary?.tilt && { key: 'tilt', icon: 'flame', words: 'Tilt day: quick losses or a revenge trade' },
    (noted || summary?.hasNotes) && { key: 'note', icon: 'edit', words: 'Has a note' },
    expiring > 0 && { key: 'expiring', icon: 'clock', words: `${expiring} option ${expiring === 1 ? 'trade expires' : 'trades expire'}` },
  ].filter(Boolean)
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
/** "Dec 2026", where the whole name has no room. */
export const monthShort = (year, month) => `${MONTH_NAMES[month - 1].slice(0, 3)} ${year}`

// ── weeks: Sunday to Saturday, like the month. A week has the ISO number of its Monday (the server's `_iso_week_bounds`),
// so an address with a week number keeps its trading days. ──
const DAY_MS = 86400000
const utc = (date) => { const [y, m, d] = String(date).split('-').map(Number); return Date.UTC(y, m - 1, d) }
const isoDay = ms => new Date(ms).toISOString().slice(0, 10)
/** The Monday of week 1: the week that holds January 4. */
const firstMonday = (year) => { const at = Date.UTC(year, 0, 4); return at - ((new Date(at).getUTCDay() + 6) % 7) * DAY_MS }

/** The week a YYYY-MM-DD day is in: `{ year, week }`. A Sunday opens the week of the Monday after it, and the first days
 *  of January can belong to last year's last week. */
export function weekOf(date) {
  const at = utc(date)
  const monday = at + (1 - new Date(at).getUTCDay()) * DAY_MS
  const year = new Date(monday + 3 * DAY_MS).getUTCFullYear()
  return { year, week: Math.round((monday - firstMonday(year)) / (7 * DAY_MS)) + 1 }
}
/** 52, or 53 in a long year (2026). */
export const weeksIn = year => Math.round((firstMonday(year + 1) - firstMonday(year)) / (7 * DAY_MS))
/** The seven days of a week, Sunday first. */
export const weekDays = (year, week) => Array.from({ length: 7 }, (_, i) => isoDay(firstMonday(year) + ((week - 1) * 7 + i - 1) * DAY_MS))
/** "Dec 20 to 26, 2026"; "Dec 27, 2026 to Jan 2, 2027". A week with a day of `bareIn` in it goes without a year:
 *  "Dec 27 to Jan 2". */
export function weekLabel(year, week, { bareIn = null } = {}) {
  const days = weekDays(year, week)
  const [a, b] = [days[0], days[6]].map((d) => { const [y, m, n] = d.split('-').map(Number); return { y, m: MONTH_NAMES[m - 1].slice(0, 3), n } })
  const bare = a.y === bareIn || b.y === bareIn
  if (a.y !== b.y && !bare) return `${a.m} ${a.n}, ${a.y} to ${b.m} ${b.n}, ${b.y}`
  return `${a.m} ${a.n} to ${a.m === b.m ? '' : `${b.m} `}${b.n}${bare ? '' : `, ${b.y}`}`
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

const TYPED_DAY = /^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?(Z|\+00:00))?$/
/** The trading day a trade closed on, as the server counts it: a day typed without a time (stored as midnight UTC) is that
 *  day, a moment is its day in New York. YYYY-MM-DD, or null. */
export function tradeDay(iso) {
  if (typeof iso !== 'string') return null
  if (TYPED_DAY.test(iso)) return iso.slice(0, 10)
  const at = Date.parse(iso)
  return Number.isNaN(at) ? null : ET_DAY.format(at)
}

/** Returns YYYY-MM-DD for "today" in America/New_York (consistent with backend).
 *  `now` is the instant to read (default: the clock), so a caller that already
 *  holds an instant gets its Eastern day from this ONE place. */
export function todayET(now = new Date()) {
  return ET_DAY.format(now)
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
/** "Thursday, October 1"; `year` adds it ("Thursday, October 1, 2026"). For a YYYY-MM-DD day. */
export function dayInWords(date, { year = false } = {}) {
  const [y, m, d] = String(date).split('-').map(Number)
  return `${DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${MONTH_NAMES[m - 1]} ${d}${year ? `, ${y}` : ''}`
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

/** What a day made, written for the room it has (components/calendar/useNarrowDays): with cents, `narrow` in whole dollars, `tight`
 *  in six signs at most ("+$4.9K", "+$12K"). An amount too long for its form takes the next one. */
export function dayAmount(value, room = '') {
  const n = Math.abs(value)
  if (room === 'tight' || (room && n >= 1e6)) return shortDollar(n >= 1e4 && n < 1e5 ? Math.round(value / 1e3) * 1e3 : value)
  return fmtSignedDollar(value, room || n >= 1e5 ? 0 : 2)
}

/** A signed number, without a sign on what rounds to nothing ("0.00", never "-0.00"). */
const signed = (n, dp) => { const s = n.toFixed(dp); return Number(s) === 0 ? (0).toFixed(dp) : `${n > 0 ? '+' : ''}${s}` }

/** Format percent like "+0.17%" / "-1.20%". */
export function fmtSignedPct(value, dp = 2) {
  return value == null ? '' : `${signed(value * 100, dp)}%`
}

/** Format R like "+4.2R" / "-1.5R" / "0R". */
export function fmtSignedR(value, dp = 1) {
  return value == null ? '' : value === 0 ? '0R' : `${signed(value, dp)}R`
}
