/**
 * DEV-ONLY (Breadth demo data). A US equity session calendar: weekdays minus the
 * NYSE's regular full-day holidays. Dates are 'YYYY-MM-DD' strings throughout and
 * every computation is in UTC, so no local timezone can shift a day.
 */

const DAY_MS = 86_400_000

export const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10)
export const msOf = (iso) => Date.parse(`${iso}T00:00:00Z`)
export const dowOf = (iso) => new Date(msOf(iso)).getUTCDay()
export const addDays = (iso, n) => isoOf(msOf(iso) + n * DAY_MS)

function nthWeekday(year, month, weekday, n) {
  // month 0-based; n >= 1, or -1 for the last one
  if (n > 0) {
    const first = new Date(Date.UTC(year, month, 1)).getUTCDay()
    const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7
    return isoOf(Date.UTC(year, month, day))
  }
  const lastDay = new Date(Date.UTC(year, month + 1, 0))
  const back = (lastDay.getUTCDay() - weekday + 7) % 7
  return isoOf(Date.UTC(year, month, lastDay.getUTCDate() - back))
}

function observed(iso) {
  const d = dowOf(iso)
  if (d === 6) return addDays(iso, -1)
  if (d === 0) return addDays(iso, 1)
  return iso
}

function easter(year) {
  // Anonymous Gregorian algorithm
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return isoOf(Date.UTC(year, month - 1, day))
}

const holidayCache = new Map()
export function holidaysOf(year) {
  if (holidayCache.has(year)) return holidayCache.get(year)
  const pad = (n) => String(n).padStart(2, '0')
  const fixed = (m, d) => `${year}-${pad(m)}-${pad(d)}`
  const set = new Set([
    observed(fixed(1, 1)),
    nthWeekday(year, 0, 1, 3),             // MLK Day
    nthWeekday(year, 1, 1, 3),             // Presidents' Day
    addDays(easter(year), -2),             // Good Friday
    nthWeekday(year, 4, 1, -1),            // Memorial Day
    observed(fixed(7, 4)),
    nthWeekday(year, 8, 1, 1),             // Labor Day
    nthWeekday(year, 10, 4, 4),            // Thanksgiving
    observed(fixed(12, 25)),
  ])
  if (year >= 2022) set.add(observed(fixed(6, 19)))
  holidayCache.set(year, set)
  return set
}

export function isSession(iso) {
  const d = dowOf(iso)
  if (d === 0 || d === 6) return false
  return !holidaysOf(Number(iso.slice(0, 4))).has(iso)
}

/** Every session from `from` through `to`, inclusive, ascending. */
export function sessionsBetween(from, to) {
  const out = []
  for (let ms = msOf(from), end = msOf(to); ms <= end; ms += DAY_MS) {
    const iso = isoOf(ms)
    if (isSession(iso)) out.push(iso)
  }
  return out
}

/** The UTC offset (hours, negative) of New York on `iso`: US DST rule since 2007. */
export function nyOffsetHours(iso) {
  const y = Number(iso.slice(0, 4))
  const start = nthWeekday(y, 2, 0, 2)    // second Sunday of March
  const end = nthWeekday(y, 10, 0, 1)     // first Sunday of November
  return iso >= start && iso < end ? -4 : -5
}

/** Epoch seconds of `hh:mm` New York time on `iso`. */
export function nyEpoch(iso, hh, mm) {
  return Math.round((msOf(iso) + ((hh - nyOffsetHours(iso)) * 60 + mm) * 60_000) / 1000)
}

/** Today's date and clock minute in New York (from a ms timestamp). */
export function nyNow(nowMs = Date.now()) {
  // Offset from the UTC date first, then re-check across the day boundary.
  const utcIso = isoOf(nowMs)
  let off = nyOffsetHours(utcIso)
  let local = nowMs + off * 3_600_000
  const iso = isoOf(local)
  off = nyOffsetHours(iso)
  local = nowMs + off * 3_600_000
  const d = new Date(local)
  return { date: isoOf(local), minute: d.getUTCHours() * 60 + d.getUTCMinutes() }
}

export const OPEN_MIN = 9 * 60 + 30
export const CLOSE_MIN = 16 * 60
