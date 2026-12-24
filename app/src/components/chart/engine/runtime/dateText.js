// app/src/components/chart/engine/runtime/dateText.js
//
// ─── `str.format_time(time, format, timezone)` ──────────────────────────────
//
// TradingView prints a time with Java's `SimpleDateFormat`, US English. Every letter below was READ, at three instants (winter,
// summer, the week a year ends in) and in seven zones: `hist-check-86` (the common patterns, the default pattern, an `na` time, an
// empty pattern) and `hist-check-87` (every other letter), RDDT 1D, 2026-12-23. What the readings say beyond the letters:
//   · no pattern is `yyyy-MM-dd'T'HH:mm:ssZ`, no zone is the exchange's;
//   · ⚰️ an `na` time prints 1 January 1970, the instant 0. This lane printed no text;
//   · an empty pattern prints nothing;
//   · a letter that is not one (`x`) stops the script, "Invalid `format` value" (RE10122).
// `z` prints a zone's NAME, which no database this engine ships holds in Java's spelling ("IST" is "GMT+5:30" there), so it is
// answered for the zones it was read in and refused by name in any other.

import { canonicalZone, instantField, zoneOffsetMin } from './clockFns.js'

export const DEFAULT_TIME_FORMAT = "yyyy-MM-dd'T'HH:mm:ssZ"

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const LETTERS = 'GyYMLwWDdFEuaHkKhmsSzZX'

/** The pattern as tokens (`{ lit }` or `{ f: letter, n: how many }`), or null where TradingView stops on it. */
const COMPILED = new Map()
export function compileTimeFormat(fmt) {
  if (typeof fmt !== 'string') return null
  if (COMPILED.has(fmt)) return COMPILED.get(fmt)
  const read = () => {
    const out = []
    let i = 0
    while (i < fmt.length) {
      const ch = fmt[i]
      if (ch === "'") {
        if (fmt[i + 1] === "'") { out.push({ lit: "'" }); i += 2; continue }
        let lit = ''
        for (i += 1; ; i += 1) {
          if (i >= fmt.length) return null
          if (fmt[i] !== "'") lit += fmt[i]
          else if (fmt[i + 1] === "'") { lit += "'"; i += 1 } else break
        }
        i += 1
        out.push({ lit })
      } else if (/[A-Za-z]/.test(ch)) {
        let j = i
        while (fmt[j] === ch) j += 1
        if (!LETTERS.includes(ch) || (ch === 'X' && j - i > 3)) return null
        out.push({ f: ch, n: j - i })
        i = j
      } else { out.push({ lit: ch }); i += 1 }
    }
    return out
  }
  const toks = read()
  if (COMPILED.size < 256) COMPILED.set(fmt, toks)
  return toks
}

/** `z` / `zzzz` per zone, standard time first: `[offset in minutes, short, long]`, as read. */
const ZONE_NAMES = Object.freeze({
  __proto__: null,
  exchange: [[-300, 'EST', 'Eastern Standard Time'], [-240, 'EDT', 'Eastern Daylight Time']],
  'fixed:0': [[0, 'GMT', 'Greenwich Mean Time']],
  'iana:Asia/Kolkata': [[330, 'IST', 'India Standard Time']],
  'iana:Europe/London': [[0, 'GMT', null], [60, 'BST', null]],
})
const pad = (v, n) => String(v).padStart(n, '0')
const signed = (min, colon) => `${min < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(min) / 60), 2)}${colon}${pad(Math.abs(min) % 60, 2)}`

function zoneName(zone, offset, long) {
  const row = (ZONE_NAMES[zone] || []).find((r) => r[0] === offset)
  if (row) return row[long ? 2 : 1]
  return !long && zone.startsWith('fixed:') ? `GMT${signed(offset, ':')}` : null
}

/** Why this pattern in this zone is not printed, or null. `zone` is canonical (`clockFns.js::canonicalZone`). */
export function timeFormatWhy(fmt, zone) {
  const toks = compileTimeFormat(fmt)
  if (toks === null) return `TradingView does not read the pattern "${fmt}"`
  for (const t of toks) {
    if (t.f !== 'z') continue
    const known = ZONE_NAMES[zone]
    if (t.n >= 4 ? !(known && known[0][2]) : !(known || zone.startsWith('fixed:'))) {
      return `the name TradingView prints for the zone "${zone.replace(/^(iana|fixed):/, '')}" (\`${'z'.repeat(t.n)}\`) is not one read yet; \`Z\` prints its offset`
    }
  }
  return null
}

/** The text of a UNIX-milliseconds instant, or `{ why }`. */
export function timeText(ms, fmt, zoneText) {
  const zone = typeof zoneText === 'string' && zoneText.trim() !== '' ? canonicalZone(zoneText) : null
  if (zone === null) return { why: `"${zoneText}" is not a zone this engine answers for` }
  const why = timeFormatWhy(fmt, zone)
  if (why) return { why }
  const at = Number.isFinite(ms) ? Math.trunc(ms) : 0
  const field = (name) => instantField(name, at, zone)
  const y = field('year'), mo = field('month'), d = field('dayofmonth'), wd = field('dayofweek') - 1, h = field('hour')
  if (!Number.isFinite(y)) return { why: 'this time is outside every calendar' }
  const day0 = Date.UTC(2000, 0, 1)
  const dayNo = (yy, m, dd) => { const t = new Date(day0); t.setUTCFullYear(yy, m - 1, dd); return Math.round(t.getTime() / 86400000) }
  const dayOfYear = dayNo(y, mo, d) - dayNo(y, 1, 1) + 1
  // the US week: Sunday first, and the week that holds 1 January is week 1, of the new year from its Sunday on
  const nextYear = dayNo(y, mo, d) - wd + 6 >= dayNo(y + 1, 1, 1)
  const week = nextYear ? 1 : Math.floor((dayOfYear - 1 - wd + 6) / 7) + 1
  const offset = zoneOffsetMin(at, zone)
  const value = {
    y: () => y, Y: () => (nextYear ? y + 1 : y), M: () => mo, L: () => mo, w: () => week, D: () => dayOfYear, d: () => d,
    W: () => Math.floor((d - 1 - wd + 6) / 7) + 1, F: () => Math.floor((d - 1) / 7) + 1, u: () => (wd === 0 ? 7 : wd),
    H: () => h, k: () => h || 24, K: () => h % 12, h: () => h % 12 || 12, m: () => field('minute'), s: () => field('second'),
    S: () => ((at % 1000) + 1000) % 1000,
  }
  let out = ''
  for (const { lit, f, n } of compileTimeFormat(fmt)) {
    if (lit !== undefined) out += lit
    else if (f === 'G') out += 'AD'
    else if (f === 'a') out += h < 12 ? 'AM' : 'PM'
    else if (f === 'E') out += n >= 4 ? DAYS[wd] : DAYS[wd].slice(0, 3)
    else if ((f === 'M' || f === 'L') && n >= 3) out += n >= 4 ? MONTHS[mo - 1] : MONTHS[mo - 1].slice(0, 3)
    else if ((f === 'y' || f === 'Y') && n === 2) out += pad(value[f]() % 100, 2)
    else if (f === 'Z') out += signed(offset, '')
    else if (f === 'z') out += zoneName(zone, offset, n >= 4)
    else if (f === 'X') out += offset === 0 ? 'Z' : n === 1 ? signed(offset, '').slice(0, 3) : signed(offset, n === 3 ? ':' : '')
    else out += pad(value[f](), n)
  }
  return { text: out }
}
