// The bars a session next to a holiday is judged on: one an hour for every regular session of 2025 and 2026, from UCT's own
// market calendar (`lib/marketClock/sessionCalendar.js`), never a date typed here. The truths are read off the same file.
import { isTradingDay, isHalfDay } from '../../../lib/marketClock/sessionCalendar.js'

const DAY = 86400000
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
const offsetHours = (day) => (new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false })
  .format(new Date(`${day}T12:00:00Z`)) === '08' ? 4 : 5)

export const SESSIONS = []
for (let ms = Date.UTC(2024, 11, 30); ms <= Date.UTC(2026, 11, 31); ms += DAY) if (isTradingDay(iso(ms))) SESSIONS.push(iso(ms))
export const BARS = SESSIONS.flatMap((day, n) => {
  const open = Date.parse(`${day}T09:30:00Z`) + offsetHours(day) * 3600000
  return Array.from({ length: isHalfDay(day) ? 4 : 7 }, (_, k) => ({ t: open / 1000 + k * 3600, o: 100, h: 101 + ((n * 7 + k * 3) % 11), l: 99 - ((n * 5 + k * 2) % 7), c: 100.5, v: 1000 }))
})
export const DAY_OF = SESSIONS.flatMap((day) => Array(isHalfDay(day) ? 4 : 7).fill(day))

/** the same sessions with extended hours: one bar every half hour from 4:00 to 20:00 (17:00 on a half day) */
export const EXTENDED = (() => {
  const bars = []
  const dayOf = []
  SESSIONS.forEach((day, n) => {
    const from = Date.parse(`${day}T04:00:00Z`) / 1000 + offsetHours(day) * 3600
    for (let k = 0; k < (isHalfDay(day) ? 26 : 32); k++) {
      bars.push({ t: from + k * 1800, o: 100, h: 101 + ((n * 7 + k * 3) % 11), l: 99 - ((n * 5 + k * 2) % 7), c: 100.5, v: 1000 })
      dayOf.push(day)
    }
  })
  return { bars, dayOf }
})()

const weekdayMissing = (a, b) => {
  for (let ms = Date.parse(a) + DAY; ms < Date.parse(b); ms += DAY) { const d = new Date(ms).getUTCDay(); if (d > 0 && d < 6) return true }
  return false
}
export const HALF = SESSIONS.filter((d) => isHalfDay(d))
export const AFTER = SESSIONS.filter((d, i) => i > 0 && weekdayMissing(SESSIONS[i - 1], d))
export const BEFORE = SESSIONS.filter((d, i) => i < SESSIONS.length - 1 && weekdayMissing(d, SESSIONS[i + 1]))
/** a session's own `[high, low]` */
export const rangeOf = (day) => {
  const bars = BARS.filter((_, i) => DAY_OF[i] === day)
  return [Math.max(...bars.map((b) => b.h)), Math.min(...bars.map((b) => b.l))]
}
/** the days a 0/1 column is on for, whole: [days on every bar, days on some bars only] */
export function daysOf(col, dayOf = DAY_OF) {
  const by = new Map()
  dayOf.forEach((d, i) => { const r = by.get(d) || [0, 0]; r[0] += 1; r[1] += col[i] === 1 || col[i] === true ? 1 : 0; by.set(d, r) })
  return [[...by].filter(([, [n, on]]) => on === n).map(([d]) => d), [...by].filter(([, [n, on]]) => on > 0 && on < n).map(([d]) => d)]
}
