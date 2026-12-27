// app/src/components/chart/engine/runtime/clockFns.js
//
// ─── P3 WS-B: PINE'S CLOCK OVER AN ARBITRARY INSTANT ────────────────────────
//
// `timestamp(…)` and the calendar functions `year(t)`, `month(t)`,
// `dayofmonth(t)`, `dayofweek(t)`, `hour(t)`, `minute(t)`, `second(t)` when `t` is
// NOT the bar's own `time` (`dayofweek(time + offset)`, `year(_time)`), or a zone
// is named. The bar's own clock stays `OP.READ_CLOCK` / the columnar clock
// columns; these answer the question for an instant the RUN computes.
//
// ⭐ UNITS ARE PINE'S: an instant is UNIX MILLISECONDS (the reference: "UNIX
// time is the number of milliseconds that have elapsed since 00:00:00 UTC").
//
// ⭐ THE ZONES ARE THE ONES THE REFERENCE NAMES AND THIS ENGINE CAN ANSWER
// EXACTLY: the exchange's (`syminfo.timezone`, which on this platform is
// America/New_York, the zone every clock column already reads), the IANA name
// "America/New_York" itself, and a FIXED UTC/GMT offset ("UTC", "GMT+0",
// "UTC-5", "GMT+0530", "GMT+5:30"), which is arithmetic on the instant; and
// (census-fn2) any other IANA `Area/Location` name, read from the IANA database
// the JS engine ships — never New York hours for a Tokyo question. A name the
// database does not hold is refused by the front end by name.
//
// ⛔ NO CLOCK READ, NO MODULE STATE BEYOND A BOUNDED CACHE — the VM's purity
// contract (`vm.js:19-22`). `Intl.DateTimeFormat` is a pure function of its input.
//
// ⚠️ NEEDS CAPTURE (named in the P3 WS-B report): what TradingView does with an
// OUT-OF-RANGE component (`timestamp(y, m, 32, …)`, minute 75) and with a New
// York wall time that does not exist (the spring-forward hour) or exists twice
// (the fall-back hour). This normalises out-of-range components the way a
// lenient calendar does (`Date.UTC`'s rule: minute 75 is 01:15 of the next hour)
// and reads a missing wall time at the standard-time offset, an ambiguous one at
// the EARLIER instant.
import { tradingViewCloseMinute, SESSION_OPEN_MINUTE } from '../../../../lib/marketClock/tradingViewSession.js'

import { longPeriodBucket } from '../requestPeriods.js'
import { covers, isHalfDay, isTradingDay } from '../../../../lib/marketClock/sessionCalendar.js'

/** A zone, canonicalised: `'exchange'`, or `'fixed:<minutes east of UTC>'`, or
 *  `null` when this engine does not answer for it. */
export function canonicalZone(text) {
  if (text === null || text === undefined) return 'exchange'
  const s = String(text).trim()
  if (s === '' || s === 'America/New_York' || s === 'US/Eastern') return 'exchange'
  if (s === 'UTC' || s === 'GMT' || s === 'Etc/UTC' || s === 'Etc/GMT' || s === 'Z') return 'fixed:0'
  const m = /^(?:UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/.exec(s)
  if (!m) return ianaFormatter(s) === null ? null : `iana:${s}`
  const h = Number(m[2])
  const mi = m[3] === undefined ? 0 : Number(m[3])
  if (h > 14 || mi > 59) return null
  return `fixed:${(m[1] === '-' ? -1 : 1) * (h * 60 + mi)}`
}

const NY = typeof Intl !== 'undefined'
  ? new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric',
    day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short',
  })
  : null
const WEEKDAY = Object.freeze({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })
// ⭐ BOUNDED, keyed by the UTC HOUR: every New York offset change happens on an
// hour boundary, so the hour's parts plus the minutes inside it are the answer.
const NY_BY_HOUR = new Map()
const NY_CAP = 4096

/** New York wall-clock parts of a UNIX-milliseconds instant, or null. */
function nyParts(ms) {
  if (!Number.isFinite(ms) || NY === null) return null
  const hourMs = Math.floor(ms / 3600000) * 3600000
  let p = NY_BY_HOUR.get(hourMs)
  if (p === undefined) {
    if (NY_BY_HOUR.size >= NY_CAP) NY_BY_HOUR.clear()
    const d = new Date(hourMs)
    if (Number.isNaN(d.getTime())) return null
    p = { y: 0, m: 0, d: 0, wd: 0, h: 0 }
    for (const part of NY.formatToParts(d)) {
      if (part.type === 'year') p.y = Number(part.value)
      else if (part.type === 'month') p.m = Number(part.value)
      else if (part.type === 'day') p.d = Number(part.value)
      else if (part.type === 'weekday') p.wd = WEEKDAY[part.value] ?? 0
      else if (part.type === 'hour') p.h = Number(part.value) % 24
    }
    NY_BY_HOUR.set(hourMs, p)
  }
  const inHour = ms - hourMs
  return { y: p.y, m: p.m, d: p.d, wd: p.wd, h: p.h,
    min: Math.floor(inHour / 60000), sec: Math.floor((inHour % 60000) / 1000) }
}

/** UTC parts of an instant shifted by a fixed offset, or null. */
function shiftedParts(ms, offsetMin) {
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms + offsetMin * 60000)
  if (Number.isNaN(d.getTime())) return null
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: d.getUTCDay(),
    h: d.getUTCHours(), min: d.getUTCMinutes(), sec: d.getUTCSeconds() }
}

// ⭐ ENGINE NUMBER PENDING (census-fn2) — ANY OTHER IANA ZONE, READ FROM THE IANA DATABASE THE
// JS ENGINE SHIPS (`Intl.DateTimeFormat`), the database TradingView's zones are named from
// ("Europe/Sofia", "Asia/Tokyo"). Only an `Area/Location` name the database accepts; an
// abbreviation ("EST", "CET") stays refused — it is not a zone name Pine documents.
// Canonicalised as `iana:<name>`. New York keeps its own path (`'exchange'`) untouched.
const IANA_NAME = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/
const IANA_FMT = new Map()
function ianaFormatter(name) {
  if (typeof Intl === 'undefined' || !IANA_NAME.test(name)) return null
  if (IANA_FMT.has(name)) return IANA_FMT.get(name)
  let f = null
  try {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: name, hourCycle: 'h23', year: 'numeric', month: 'numeric',
      day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short',
    })
  } catch { f = null }
  if (IANA_FMT.size < 64) IANA_FMT.set(name, f)
  return f
}
/** Wall-clock parts of an instant in an IANA zone, or null. Read at the exact second:
 *  a zone's offset need not be whole hours (Asia/Kolkata), so no hour cache. */
function ianaParts(ms, name) {
  const f = ianaFormatter(name)
  if (f === null || !Number.isFinite(ms)) return null
  const at = Math.floor(ms / 1000) * 1000
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return null
  const p = { y: 0, m: 0, d: 0, wd: 0, h: 0, min: 0, sec: 0 }
  for (const part of f.formatToParts(d)) {
    if (part.type === 'year') p.y = Number(part.value)
    else if (part.type === 'month') p.m = Number(part.value)
    else if (part.type === 'day') p.d = Number(part.value)
    else if (part.type === 'weekday') p.wd = WEEKDAY[part.value] ?? 0
    else if (part.type === 'hour') p.h = Number(part.value) % 24
    else if (part.type === 'minute') p.min = Number(part.value)
    else if (part.type === 'second') p.sec = Number(part.value)
  }
  return p
}
/** Minutes east of UTC an IANA zone keeps at an instant, or NaN. */
function ianaOffsetMin(ms, name) {
  const p = ianaParts(ms, name)
  if (p === null) return NaN
  return Math.round((wallAsUtc(p.y, p.m, p.d, p.h, p.min, p.sec) - Math.floor(ms / 1000) * 1000) / 60000)
}

const partsIn = (ms, zone) => {
  if (zone === 'exchange') return nyParts(ms)
  if (typeof zone === 'string' && zone.startsWith('fixed:')) return shiftedParts(ms, Number(zone.slice(6)))
  if (typeof zone === 'string' && zone.startsWith('iana:')) return ianaParts(ms, zone.slice(5))
  return null
}

/** ⭐ ENGINE NUMBER PENDING (time-zone) — THE ONE OFFSET AN IANA ZONE KEEPS, or null.
 *  The IANA database (`Intl`) is asked the zone's offset on the 1st and the 15th of every
 *  month from 1970 to 2100; a zone that answers ONE offset on all of them (Asia/Tokyo +540,
 *  Asia/Kolkata +330) is that fixed offset over every bar a chart can hold, and the fixed-offset
 *  arithmetic is the one measured on "GMT-4" / "GMT-5". A zone that keeps daylight saving, or
 *  changed its offset since 1970 (Asia/Manila, 1978), answers null: its offset is a per-bar
 *  question. A name the database does not hold answers null. */
const CONSTANT_OFFSET = new Map()
export function constantZoneOffsetMin(name) {
  const s = typeof name === 'string' ? name.trim() : ''
  if (CONSTANT_OFFSET.has(s)) return CONSTANT_OFFSET.get(s)
  let out = null
  if (ianaFormatter(s) !== null) {
    out = ianaOffsetMin(Date.UTC(1970, 0, 1), s)
    for (let y = 1970; y <= 2100 && out !== null; y += 1) {
      for (let m = 0; m < 12 && out !== null; m += 1) {
        for (const d of [1, 15]) {
          const o = ianaOffsetMin(Date.UTC(y, m, d), s)
          if (!Number.isFinite(o) || o !== out) { out = null; break }
        }
      }
    }
    if (!Number.isFinite(out)) out = null
  }
  if (CONSTANT_OFFSET.size < 64) CONSTANT_OFFSET.set(s, out)
  return out
}

/** Minutes east of UTC a canonical zone keeps at an instant, or NaN. */
export function zoneOffsetMin(ms, zone) {
  const p = partsIn(ms, zone)
  if (p === null) return NaN
  return Math.round((wallAsUtc(p.y, p.m, p.d, p.h, p.min, p.sec) - Math.floor(ms / 1000) * 1000) / 60000)
}

/** The wall clock `y-mo-d h:mi:s`, NORMALISED (a lenient calendar: day 32 is the
 *  1st of the next month), read as UTC milliseconds. `Date.UTC` maps years 0–99
 *  onto 1900–1999, so the year is set separately. */
function wallAsUtc(y, mo, d, h, mi, s) {
  const dt = new Date(Date.UTC(2000, 0, 1, 0, 0, 0))
  dt.setUTCFullYear(y, mo - 1, d)
  dt.setUTCHours(h, mi, s, 0)
  return dt.getTime()
}

/** Pine's `timestamp(zone, y, mo, d, h, mi, s)` in UNIX milliseconds, or NaN. */
export function timestampMs(zone, y, mo, d, h, mi, s) {
  const xs = [y, mo, d, h, mi, s]
  if (!xs.every(Number.isFinite)) return NaN
  const [Y, MO, D, H, MI, S] = xs.map((v) => Math.trunc(v))
  const wall = wallAsUtc(Y, MO, D, H, MI, S)
  if (!Number.isFinite(wall)) return NaN
  if (typeof zone === 'string' && zone.startsWith('fixed:')) return wall - Number(zone.slice(6)) * 60000
  if (typeof zone === 'string' && zone.startsWith('iana:')) {
    // The same rules as New York's below, for any zone: the wall time read back by
    // exactly one offset is that instant; by two (a fall-back hour), the EARLIER; by
    // none (a spring-forward gap), the offset in force BEFORE the change.
    const name = zone.slice(5)
    const before = ianaOffsetMin(wall - 86400000, name)
    const offs = [...new Set([before, ianaOffsetMin(wall, name), ianaOffsetMin(wall + 86400000, name)])]
    if (!offs.every(Number.isFinite)) return NaN
    const hits = offs.map((o) => wall - o * 60000).filter((c) => ianaOffsetMin(c, name) * 60000 === wall - c)
    return hits.length ? Math.min(...hits) : wall - before * 60000
  }
  if (zone !== 'exchange') return NaN
  // ⭐ New York is UTC-4 or UTC-5 at every instant this engine draws; exactly one
  // candidate reads the wall time back unless it is the fall-back hour (both do:
  // the EARLIER instant, EDT, is taken) or the spring-forward hour (neither does:
  // the standard-time reading is taken). Both are NEEDS CAPTURE.
  const want = new Date(wall)
  for (const off of [4, 5]) {
    const cand = wall + off * 3600000
    const p = nyParts(cand)
    if (p && p.y === want.getUTCFullYear() && p.m === want.getUTCMonth() + 1 && p.d === want.getUTCDate()
      && p.h === want.getUTCHours() && p.min === want.getUTCMinutes()) return cand
  }
  return wall + 5 * 3600000
}

/** The calendar fields Pine's functions answer, from the parts. Pine's
 *  `dayofweek` is 1 = Sunday … 7 = Saturday. */
const FIELD = Object.freeze({
  year: (p) => p.y, month: (p) => p.m, dayofmonth: (p) => p.d, dayofweek: (p) => p.wd + 1,
  hour: (p) => p.h, minute: (p) => p.min, second: (p) => p.sec,
})
export const INSTANT_FIELDS = Object.freeze(Object.keys(FIELD))

/** Pine's `<field>(t, zone)` for a UNIX-milliseconds instant, or NaN. */
export function instantField(field, ms, zone) {
  const f = FIELD[field]
  if (!f) return NaN
  const p = partsIn(ms, zone)
  return p === null ? NaN : f(p)
}

/** ⭐⭐ ENGINE 148 — THE SESSIONS EITHER SIDE OF A DAY (`hist-check-305`, NYSE:RDDT 1D, 693 bars): `time("D", 0, 1)` is the day before the
 *  bar's on the exchange's calendar (the bar before the listing's first too), `time("D", -1)` the day after it (Thursday 24 December on
 *  the newest bar of the 23rd), each at 09:30; the close is that day's own (13:00 on a half day). `t` is the daily bar asked about,
 *  `before` the bar before it, `step` -1 or 1.
 *  ⛔ The calendar and the chart must agree: a day the calendar holds and the chart has no bar for (a halt, a closure TradingView's
 *  calendar leaves out) stops the script by name, as no reading shows which of the two is counted. */
export function sessionInstantFrom(t, before, step, closing) {
  if (Number.isNaN(t)) return NaN
  const day = (ms) => Date.UTC(...['year', 'month', 'dayofmonth'].map((f, i) => instantField(f, ms, 'exchange') - (i === 1 ? 1 : 0))) / 86400000
  const parts = (d) => { const x = new Date(d * 86400000); return [x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()] }
  const closeOf = (d) => { const [y, m, dd] = parts(d); return tradingViewCloseMinute(y * 10000 + m * 100 + dd) }
  const next = (d, by) => { let x = d + by; while (closeOf(x) === null) x += by; return x }
  const today = day(t)
  if (closeOf(today) === null || (!Number.isNaN(before) && next(today, -1) !== day(before))) {
    throw new Error(`the day ${step > 0 ? 'after' : 'before'} ${parts(today).join('-')}: the chart's bars skip a day the exchange's calendar holds, or hold one it does not, and TradingView was not asked which it counts there`)
  }
  let at = today
  for (let k = Math.abs(step); k > 0; k -= 1) at = next(at, Math.sign(step))
  return timestampMs('exchange', ...parts(at), 0, closing ? closeOf(at) : SESSION_OPEN_MINUTE, 0)
}

/** ⭐⭐ ENGINE 153 — THE PERIODS EITHER SIDE OF A BAR'S (`hist-check-582`, NYSE:RDDT 1D, every one of 694 bars): `time("M", timeframe_bars_back = -1)`
 *  is 09:30 of the first session of the calendar month after the bar's, `1` of the one before it (from the listing's first bar on), and
 *  `time_close` the close of that period's last session (13:00 on a half day). `step` counts back, as the argument does.
 *  ⛔ A fortnight is left out: from 23 December 2024 TradingView's next is 6 January, not the 30 December our count of a year's weeks says (A33). */
export const PERIODS_BACK = Object.freeze(['W', 'M', '3M', '6M', '12M'])
/** ⭐⭐ ENGINE 157 — any number of days, weeks or months, for the period a daily bar is in (`hist-check-686`: `time` and `time_close` of eighteen of them):
 *  the code this file counts by, or null. */
export const periodCodeOf = (raw) => {
  const m = /^(\d{0,3})([DWM])$/.exec(String(raw).trim().toUpperCase())
  const n = m && (m[1] === '' ? 1 : Number(m[1]))
  return !m || !(n >= 1) || n > (m[2] === 'D' ? 365 : m[2] === 'W' ? 52 : 60) ? null : n === 1 ? m[2] : `${n}${m[2]}`
}
const _periodsBack = new Map()
export function periodInstantFrom(t, code, step, closing) {
  if (Number.isNaN(t)) return NaN
  const DAY = 86400000
  const [y, m, d] = ['year', 'month', 'dayofmonth'].map((f) => instantField(f, t, 'exchange'))
  const iso = (at) => new Date(at).toISOString().slice(0, 10)
  const closeOf = (at) => tradingViewCloseMinute(Number(iso(at).replace(/-/g, '')))
  const bucket = (at) => (code === 'D' ? iso(at) : code === 'M' ? iso(at).slice(0, 7)
    : code === 'W' ? String(Math.floor((at / DAY + 3) / 7)) : longPeriodBucket(iso(at), code))
  let at = Date.UTC(y, m - 1, d)
  if (closeOf(at) === null) throw new Error(`${iso(at)} is no session of the exchange's calendar, and TradingView was not asked which period a bar there counts from`)
  const key = `${code}|${bucket(at)}|${step}|${closing ? 1 : 0}`
  if (_periodsBack.has(key)) return _periodsBack.get(key)
  const by = step > 0 ? -DAY : DAY
  for (let left = Math.abs(step); left > 0; left -= 1) {
    const here = bucket(at)
    while (bucket(at) === here || closeOf(at) === null) at += by
  }
  const own = bucket(at)
  let end = at
  for (let x = at; bucket(x) === own; x += closing ? DAY : -DAY) if (closeOf(x) !== null) end = x
  const e = new Date(end)
  const out = timestampMs('exchange', e.getUTCFullYear(), e.getUTCMonth() + 1, e.getUTCDate(), 0, closing ? closeOf(end) : SESSION_OPEN_MINUTE, 0)
  if (_periodsBack.size > 5000) _periodsBack.clear()
  _periodsBack.set(key, out)
  return out
}

/** ⭐⭐ ENGINE 139 — THE TIMEFRAMES A CLOCK IS READ ON WHEN ITS TIMEFRAME IS ONLY KNOWN WHILE THE SCRIPT RUNS (`timeframe.change(tf)` with
 *  `tf` a function's parameter, an auto-chosen higher timeframe): one column each, the same one the timeframe written out answers, and
 *  the text says which is read. A timeframe that is not here, or that this chart cannot answer, stops the script by name. */
export const PICKED_TFS = Object.freeze(['', '1', '2', '3', '5', '10', '15', '20', '30', '45', '60', '90', '120', '180', '240', '360', '480',
  '720', 'D', 'W', 'M', '3M', '6M', '12M'])
const PICKED_AT = new Map(PICKED_TFS.map((code, i) => [code, i]))
const PICKED_ALIAS = Object.freeze({ __proto__: null, '1D': 'D', 1440: 'D', '1W': 'W', '1M': 'M' })
export const pickedTfAt = (text) => {
  const code = String(text).trim().toUpperCase()
  const i = PICKED_AT.get(PICKED_ALIAS[code] || code)
  return i === undefined ? -1 : i
}
/** ⭐⭐ ENGINE 157 — the minutes `time(tf, session)` counts by where `tf` is a text only known while the script runs (0: the chart's own), or null. */
export const sessionMinutesAt = (text) => {
  const code = PICKED_TFS[pickedTfAt(text)]
  const long = longSpanOf(periodCodeOf(text))
  return long !== null ? long : code === undefined ? null : code === '' ? 0 : code === 'D' ? 1440 : Number(code)
}
/** ⭐⭐ ENGINE 139 — A SESSION TEXT, READ: `{ spans: [{ start, end, wraps }], days }`, or a sentence saying why it is not one read here.
 *  `days` is the set of Pine's weekdays (1 = Sunday), or null for every day; `weekdays` is what a text without a day list means before
 *  Pine v5. The one grammar for a session known only while the script runs; `pine.js::sessionClockOf` holds the same one as a tree for a
 *  session fixed before the first bar, and `clockAndRecords.test.js` holds the two equal on the captures. */
const SESSIONS = new Map()
export function sessionOf(text, weekdays) {
  const key = `${weekdays ? 1 : 0}${text}`
  if (SESSIONS.has(key)) return SESSIONS.get(key)
  const read = () => {
    // (`"24x7"`, `session` of a symbol that never closes: the whole day, every day, as `pine.js::sessionClockOf` reads it, `hist-check-897`)
    const halves = /^([^:]*)(?::([1-7]+))?$/.exec(String(text).trim() === '24x7' ? '0000-0000:1234567' : String(text).trim())
    const windows = (halves ? halves[1].split(',') : []).map((one) => /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(one.trim()))
    if (!windows.length || windows.some((w) => !w)) return `"${text}" is not a session read here (windows of HHMM-HHMM, then a colon and the days 1 to 7)`
    const spans = []
    for (const w of windows) {
      const [sh, sm, eh0, em] = w.slice(1, 5).map(Number)
      const eh = eh0 === 24 && em === 0 ? 0 : eh0
      if (sh > 23 || eh > 23 || sm > 59 || em > 59) return `"${text}" names a time that does not exist`
      const start = sh * 60 + sm
      const end = eh * 60 + em
      spans.push({ start, end: end === 0 ? 1440 : end, wraps: end <= start && end !== 0 })
    }
    const list = halves[2] ? [...new Set(halves[2].split('').map(Number))].sort() : weekdays || spans.length > 1 ? [2, 3, 4, 5, 6] : null
    const days = list && list.length < 7 ? list : null
    if (spans.length > 1 && (spans.some((s) => s.wraps) || (days && days.join('') !== '23456'))) {
      return `"${text}" is several windows with a day list no reading here settles`
    }
    return { spans, days: days && new Set(days) }
  }
  const out = read()
  if (SESSIONS.size < 256) SESSIONS.set(key, out)
  return out
}
/** ⭐⭐ ENGINE 139 — `time(tf, session, zone)` / `time_close(…)` for the bar that opens at `ms`, in a zone that may keep daylight saving
 *  (`hist-check-72` t5 to t11: London, Sydney, Chicago; NYSE:RDDT on 15 minutes with extended hours, 15 minutes and 1D). Bars of
 *  `minutes` (0: the chart's own, `ownSecs` long; 1440: the window itself) are counted from the window's start in that zone; outside it the
 *  answer is `na`. `closing` answers the end of that bar, cut short by the end of the window. */
export function sessionInstant(ms, ownSecs, minutes, session, zone, closing) {
  if (minutes > 1440) return longSessionInstant(ms, ownSecs, minutes, session, zone, closing)
  const p = partsIn(ms, zone)
  if (p === null) return NaN
  const now = p.h * 60 + p.min
  const today = p.wd + 1
  const on = (d) => session.days === null || session.days.has(d)
  for (const { start, end, wraps } of session.spans) {
    const inside = wraps ? (now >= start && on(today % 7 + 1)) || (now < end && on(today)) : now >= start && now < end && on(today)
    if (!inside) continue
    const since = (((now - start) % 1440) + 1440) % 1440 * 60
    // (a chart of whole days holds no shorter bar: the window itself)
    const grid = ownSecs >= 86400 ? 86400 : minutes > 0 ? minutes * 60 : ownSecs
    const gone = since % grid
    const left = (((end - now) % 1440) + 1440) % 1440 * 60
    return ms + (closing ? Math.min(grid - gone, left) : -gone) * 1000
  }
  return NaN
}

/** ⭐⭐ ENGINE 157 — A WEEK'S OR A LONGER BAR WITH A SESSION (`time("W", "0930-1600")`): the plain calendar, a holiday or not. It opens where the session
 *  of its first day does and ends with its last day's on a daily chart, or where the next one opens on an intraday one; its days are the session's (all
 *  seven for one window with no list), and a session that passes midnight belongs to the day it ends on. The chart's bar is in it from that opening on:
 *  a Monday 09:30 bar is in last week for `"1000-1200"` (`hist-check-685` and `-688`, 694 days; `-687` and `-688`, 989 hours; `-57` a13).
 *  → what stands for such a timeframe beside the minutes of a shorter one (weeks in minutes, months in millions), or null. */
export const longSpanOf = (code) => {
  const m = /^(\d*)([WM])$/.exec(String(code))
  return m ? (m[2] === 'W' ? 10080 : 1000000) * Number(m[1] || 1) : null
}
const A_DAY = 86400000
const DATE = (y, m, d) => Date.UTC(y, m, d)
/** The first and the last calendar day of the period of `span` the day `at` (UTC midnight) stands in: weeks from the year's first Monday, months from January. */
function longSpanDays(at, span) {
  const t = new Date(at)
  if (span >= 1000000) {
    const n = Math.min(12, span / 1000000)
    const from = Math.floor(t.getUTCMonth() / n) * n
    return [DATE(t.getUTCFullYear(), from, 1), DATE(t.getUTCFullYear(), Math.min(12, from + n), 1) - A_DAY]
  }
  const monday = at - ((t.getUTCDay() + 6) % 7) * A_DAY
  const y = new Date(monday).getUTCFullYear()
  const firstOf = (year) => DATE(year, 0, 1 + ((8 - new Date(DATE(year, 0, 1)).getUTCDay()) % 7))
  const from = firstOf(y) + Math.floor((monday - firstOf(y)) / (span / 1440 * A_DAY)) * (span / 1440 * A_DAY)
  return [from, Math.min(from + span / 1440 * A_DAY, firstOf(y + 1)) - A_DAY]
}
function longSessionInstant(ms, ownSecs, span, session, zone, closing) {
  if (Number.isNaN(ms)) return NaN
  const { spans, days } = session
  const listed = (at) => !days || days.has(new Date(at).getUTCDay() + 1)
  const minuteOf = (at, minute) => {
    const x = new Date(at)
    return timestampMs(zone, x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), 0, minute, 0)
  }
  const opens = ([from]) => { let at = from; while (!listed(at)) at += A_DAY; return minuteOf(at, spans[0].start - (spans[0].wraps ? 1440 : 0)) }
  const [y, m, d] = ['year', 'month', 'dayofmonth'].map((f) => instantField(f, ms, zone))
  let period = longSpanDays(DATE(y, m - 1, d), span)
  const next = (one) => longSpanDays(one[1] + A_DAY, span)
  if (ms < opens(period)) period = longSpanDays(period[0] - A_DAY, span)
  else if (ms >= opens(next(period))) period = next(period)
  if (!closing) return opens(period)
  if (ownSecs < 86400) return opens(next(period))
  let at = period[1]
  while (!listed(at)) at -= A_DAY
  return minuteOf(at, spans[spans.length - 1].end)
}

/** ⭐⭐ ENGINE 149 — THE BAR `ahead` BARS TO COME (`time(timeframe.period, -1)`) → `{ opens, closes }` in UNIX milliseconds, or why
 *  not (a string). TradingView counts the exchange's own calendar: the sessions of the days ahead, holidays left out and an early
 *  close kept (`hist-check-264`: 1D, 15 minutes regular and 60 minutes extended, 1 to 6 bars ahead on every one of 3,953 bars).
 *  With extended hours an hour nobody traded in still counts, and a day that closes at 13:00 ends at 17:00.
 *  A longer timeframe (`time("W", -1)`) is the week or month that bar is in (`hist-check-264` c1, c3, c4).
 *  ⛔ A stock's session only: 09:30 for a day's bar, whole steps from 09:30 or from 04:00 inside a day. Any other bar is named. */
const REGULAR = 570
const steps = new Map()
const dayGrid = (iso, minutes, first) => {
  const key = `${iso}|${minutes}|${first}`
  let g = steps.get(key)
  if (g === undefined) {
    g = []
    if (isTradingDay(iso)) {
      const close = isHalfDay(iso) ? 780 : 960
      const end = first === REGULAR ? close : close === 960 ? 1200 : 1020
      if (minutes === 0) g.push([REGULAR, close])
      else for (let m = first; m < end; m += minutes) g.push([m, Math.min(m + minutes, end)])
    }
    if (steps.size > 20000) steps.clear()
    steps.set(key, g)
  }
  return g
}
export function barAhead(ms, ownSecs, ahead, dayOpen, period = '') {
  const zone = 'exchange'
  const p = partsIn(ms, zone)
  // (a chart with extended hours opens its day at 04:00: `time("D")`, `chartDayRegime`)
  const opened = partsIn(dayOpen, zone)
  const extended = opened !== null && opened.h * 60 + opened.min === 240
  if (p === null || !Number.isInteger(ahead) || ahead < 1) return 'this is no bar to count from'
  if (ahead > 5000) return `${ahead} bars ahead is past what is counted here (5,000)`
  const minutes = ownSecs === 86400 ? 0 : ownSecs / 60
  if (!(ownSecs === 86400 || (ownSecs < 86400 && Number.isInteger(minutes) && minutes >= 1))) return 'on this timeframe the bars to come were never read on TradingView'
  const first = minutes > 0 && extended ? 240 : REGULAR
  const now = p.h * 60 + p.min
  let day = Date.UTC(p.y, p.m - 1, p.d)
  const isoAt = (d) => new Date(d).toISOString().slice(0, 10)
  let grid = dayGrid(isoAt(day), minutes, first)
  let at = grid.findIndex((s) => s[0] === now)
  if (at < 0) return 'this bar does not start where a US stock session puts one, so the bars to come cannot be counted'
  let left = ahead
  while (at + left >= grid.length) {
    left -= grid.length - at
    at = 0
    do {
      day += 86400000
      if (!covers(isoAt(day))) return `the exchange calendar held here does not reach ${isoAt(day)}`
      grid = dayGrid(isoAt(day), minutes, first)
    } while (!grid.length)
  }
  const at0 = (on, m) => {
    const d = new Date(on)
    return timestampMs(zone, d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), Math.floor(m / 60), m % 60, 0)
  }
  const [open, close] = grid[at + left]
  if (period === '') return { opens: at0(day, open), closes: at0(day, close) }
  // `time("W", -1)` is the week the bar ahead is in, `"M"` its month, `"D"` its day: from the first session's open to the last one's close
  const inPeriod = (on) => {
    const a = new Date(on)
    const b = new Date(day)
    if (period === 'D') return on === day
    if (period === 'M') return a.getUTCMonth() === b.getUTCMonth()
    return Math.floor((on / 86400000 + 3) / 7) === Math.floor((day / 86400000 + 3) / 7) // 1970-01-01 was a Thursday
  }
  let start = day
  let end = day
  for (let on = day - 86400000; inPeriod(on); on -= 86400000) if (dayGrid(isoAt(on), minutes, first).length) start = on
  for (let on = day + 86400000; inPeriod(on); on += 86400000) if (dayGrid(isoAt(on), minutes, first).length) end = on
  const opens = at0(start, dayGrid(isoAt(start), minutes, first)[0][0])
  if (minutes === 0) return { opens, closes: at0(end, dayGrid(isoAt(end), minutes, first)[0][1]) }
  // inside a day a week ends where the next one opens (`hist-check-264` c4, 15 and 60 minutes); a day's and a month's end were not read there
  if (period !== 'W') return { opens, closes: null }
  let next = end + 86400000
  while (!dayGrid(isoAt(next), minutes, first).length) next += 86400000
  return { opens, closes: at0(next, dayGrid(isoAt(next), minutes, first)[0][0]) }
}

const MONTH_NAMES = Object.freeze(['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december'])
/** The number of a month written as its three letters or in full, any case, or 0. */
const monthOf = (word) => {
  const w = word.toLowerCase()
  return MONTH_NAMES.findIndex((n) => n === w || n.slice(0, 3) === w) + 1
}

/** A zone written after a date: `Z`/`UTC`/`GMT`/`UT`, `±hhmm`, `±hh:mm`, `±h`, optionally
 *  prefixed `GMT`/`UTC` (`GMT+10`, `UTC-5`). Minutes EAST of UTC, or null. */
export function zoneMinutes(z) {
  if (z === undefined || z === null || z === '') return 0
  const t = String(z).trim()
  if (/^(?:Z|UTC|GMT|UT)$/i.test(t)) return 0
  const m = /^(?:(?:GMT|UTC)\s*)?([+-])(\d{1,2})(?::?(\d{2}))?$/i.exec(t)
  if (!m) return null
  const h = Number(m[2])
  const mi = m[3] ? Number(m[3]) : 0
  if (h > 14 || mi > 59) return null
  return (m[1] === '-' ? -1 : 1) * (h * 60 + mi)
}

const ISO_TEXT = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*(\S.*))?$/i
const DAY_FIRST = /^(?:[A-Za-z]{3},\s*)?(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s+(\S.*))?$/
const MONTH_FIRST = /^([A-Za-z]{3,9})\s+(\d{1,2})\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s+(\S.*))?$/

/** ⭐ Pine's `timestamp(dateString)` — UNIX milliseconds, or null for a text this cannot read EXACTLY. The ONE reader: the
 *  run's `timestamp("…")` and a time input's default (`runtimeInputs.js`) ask it.
 *  The reference: RFC 2822 (`"20 Feb 2020 15:30:00 +0200"`) or ISO 8601 (`"2020-02-20T15:30:00+02:00"`); no time is 00:00,
 *  and no zone is GMT+0, not the exchange's.
 *  ⭐⭐ ENGINE 141 (`hist-check-64`, NYSE:RDDT 1D, eleven texts through `timestamp` and five through `input.time`): ISO with a
 *  space and any offset (`+0000`, ` GMT+2`), `UTC-5` read as written (east is +), an hour of one digit, a month in full, in
 *  capitals (`11 OCT 2010`) or standing first (`Jan 01 2018`). `hist-check-65`: a day the month does not have ("2025-06-31")
 *  is counted on into the next one (1 July). ⛔ ONE day past the end only: what 31 February is was not read, so it is null. */
export function dateStringMs(text) {
  if (typeof text !== 'string') return null
  const s = text.trim()
  let m = ISO_TEXT.exec(s)
  let y, mo, d
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]]
  else {
    m = DAY_FIRST.exec(s)
    if (m) [y, mo, d] = [+m[3], monthOf(m[2]), +m[1]]
    else {
      m = MONTH_FIRST.exec(s)
      if (!m) return null
      ;[y, mo, d] = [+m[3], monthOf(m[1]), +m[2]]
    }
  }
  const [h, mi, sec] = [m[4], m[5], m[6]].map((v) => (v === undefined ? 0 : +v))
  const zone = zoneMinutes(m[7])
  if (zone === null || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null
  if (d > new Date(wallAsUtc(y, mo + 1, 0, 0, 0, 0)).getUTCDate() + 1) return null
  return wallAsUtc(y, mo, d, h, mi, sec) - zone * 60000
}
