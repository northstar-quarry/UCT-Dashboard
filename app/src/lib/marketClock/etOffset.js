// app/src/lib/marketClock/etOffset.js
//
// ⭐ (2026-11-29, F7: source-mapped profile run 46281086703) NEW YORK'S UTC OFFSET WITHOUT AN Intl CALL PER DAY. A deep
// intraday ingest (barStore reducer `ingestRows` -> `clampToExtendedSession` -> `etDateOf` / `closeTime`) resolved the
// offset of every new day with two `formatToParts` calls (barTime) and every new date's close with two more
// (sessionCalendar): 43-80 ms of one task on a fresh page, `_rawEtOffsetSec` / `_etParts` the top self time.
//
// The offset only changes at DST transitions, at most one in any calendar month. So per UTC YEAR this reads the offset
// at the first second of each month (13 Intl calls) and, in a month whose two ends differ, bisects to the first second
// of the new offset (~22 calls): ~57 calls a year, once, instead of ~730 (two per day) plus two per date. Every answer
// after that is a comparison. The table is bounded (`YEAR_MAX` years, emptied past it).
//
// ⛔ THE SAME ANSWER AS Intl, TO THE SECOND: `etOffset.test.js` compares it with a direct `formatToParts` read over a
// dense sweep (both 2026 transitions second by second through 01:00-03:00 ET, year boundaries, decades of hours).

const _PARTS = typeof Intl !== 'undefined'
  ? new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  : null

/** The authoritative read, one Intl call: ET's offset from UTC in whole seconds at unix second `sec`. */
export function rawEtOffsetSec(sec) {
  const p = {}
  for (const x of _PARTS.formatToParts(new Date(sec * 1000))) {
    if (x.type !== 'literal') p[x.type] = Number(x.value)
  }
  const hour = p.hour === 24 ? 0 : p.hour
  return Date.UTC(p.year, p.month - 1, p.day, hour, p.minute, p.second) / 1000 - sec
}

export const YEAR_MAX = 400
const _years = new Map()   // UTC year -> { start: offset at the year's first second, tx: [{ at, b }] in time order }

function _year(y) {
  let e = _years.get(y)
  if (e) return e
  const edges = []
  for (let m = 0; m <= 12; m++) edges.push(Date.UTC(y, m, 1) / 1000)
  const offs = edges.map(rawEtOffsetSec)
  const tx = []
  for (let m = 0; m < 12; m++) {
    if (offs[m] === offs[m + 1]) continue
    // offset(lo) === offs[m], offset(hi) === offs[m + 1]: the first second of the new offset is hi
    let lo = edges[m], hi = edges[m + 1]
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if (rawEtOffsetSec(mid) === offs[m]) lo = mid
      else hi = mid
    }
    tx.push({ at: hi, b: offs[m + 1] })
  }
  e = { start: offs[0], tx }
  if (_years.size >= YEAR_MAX) _years.clear()
  _years.set(y, e)
  return e
}

// the year of the last call, in front of the map (a series walks its bars in time order)
let _ly = NaN, _lyLo = NaN, _lyHi = NaN, _le = null

/** ET's offset from UTC, in whole seconds, at unix second `sec` (a number; floored). Same as `rawEtOffsetSec`. */
export function etOffsetAtSec(sec) {
  const s = Math.floor(sec)
  let e
  if (s >= _lyLo && s < _lyHi) e = _le
  else {
    const y = new Date(s * 1000).getUTCFullYear()
    e = _year(y)
    _ly = y; _lyLo = Date.UTC(y, 0, 1) / 1000; _lyHi = Date.UTC(y + 1, 0, 1) / 1000; _le = e
  }
  let o = e.start
  for (const t of e.tx) { if (s >= t.at) o = t.b; else break }
  return o
}

/** The first second of a new offset inside [lo, hi], or NaN when the offset is the same over it. */
export function etTransitionIn(lo, hi) {
  const a = etOffsetAtSec(lo), b = etOffsetAtSec(hi)
  if (a === b) return NaN
  for (const y of [new Date(lo * 1000).getUTCFullYear(), new Date(hi * 1000).getUTCFullYear()]) {
    for (const t of _year(y).tx) if (t.at > lo && t.at <= hi) return t.at
  }
  return NaN
}

/** Test seam: empty the table. */
export function __resetEtOffset() { _years.clear(); _ly = NaN; _lyLo = NaN; _lyHi = NaN; _le = null }
export function __etOffsetYears() { return _years.size }
