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
/** ⭐⭐ ENGINE 139 — A SESSION TEXT, READ: `{ spans: [{ start, end, wraps }], days }`, or a sentence saying why it is not one read here.
 *  `days` is the set of Pine's weekdays (1 = Sunday), or null for every day; `weekdays` is what a text without a day list means before
 *  Pine v5. The one grammar for a session known only while the script runs; `pine.js::sessionClockOf` holds the same one as a tree for a
 *  session fixed before the first bar, and `clockAndRecords.test.js` holds the two equal on the captures. */
const SESSIONS = new Map()
export function sessionOf(text, weekdays) {
  const key = `${weekdays ? 1 : 0}${text}`
  if (SESSIONS.has(key)) return SESSIONS.get(key)
  const read = () => {
    const halves = /^([^:]*)(?::([1-7]+))?$/.exec(String(text).trim())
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

const MONTHS = Object.freeze({ jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 })

/** Pine's `timestamp(dateString)`: RFC 2822 (`"20 Feb 2020 15:30:00 +0200"`) or
 *  ISO 8601 (`"2020-02-20T15:30:00+02:00"`); no time is 00:00, no zone is GMT+0
 *  (the reference, which says this form diverges from the exchange default).
 *  Returns UNIX milliseconds, or null when the text is not one of those shapes. */
export function dateStringMs(text) {
  const s = String(text).trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(s)
  let y, mo, d, h = 0, mi = 0, sec = 0, tz
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (m[4] !== undefined) { h = Number(m[4]); mi = Number(m[5]); sec = m[6] === undefined ? 0 : Number(m[6]) }
    tz = m[7]
  } else {
    m = /^(?:[A-Za-z]{3},\s*)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s+(GMT|UTC|Z|[+-]\d{4}))?$/.exec(s)
    if (!m) return null
    const mon = MONTHS[m[2].toLowerCase()]
    if (!mon) return null
    ;[d, mo, y] = [Number(m[1]), mon, Number(m[3])]
    if (m[4] !== undefined) { h = Number(m[4]); mi = Number(m[5]); sec = m[6] === undefined ? 0 : Number(m[6]) }
    tz = m[7]
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null
  let offset = 0
  if (tz && tz !== 'Z' && tz !== 'GMT' && tz !== 'UTC') {
    const t = /^([+-])(\d{2}):?(\d{2})$/.exec(tz)
    if (!t) return null
    offset = (t[1] === '-' ? -1 : 1) * (Number(t[2]) * 60 + Number(t[3]))
  }
  const wall = wallAsUtc(y, mo, d, h, mi, sec)
  const back = new Date(wall)
  // ⛔ A DATE THAT DOES NOT EXIST ("2021-02-30") is not normalised here: the
  // reference gives this form a fixed text, and reading it leniently would answer
  // for a different day than the one written.
  if (back.getUTCMonth() + 1 !== mo || back.getUTCDate() !== d) return null
  return wall - offset * 60000
}
