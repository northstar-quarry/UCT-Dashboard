// ⭐ THE BAR THAT HOLDS AN EVENT DATE, WITHOUT AN INDEX OF EVERY BAR (2026-11-23, next-row chart walks, item i).
//
// The earnings, split and dividend badges (StockChart `earningsEventsOf` / `splitEventsOf` / `dividendEventsOf`)
// placed a handful of dates by building a Map over EVERY bar, keyed by the bar's bucket (`bucketEventDate`: a string
// slice per bar), on every symbol switch: ~8,000 bucket computations on a daily chart to place a few badges
// (production profile of a next-row press: 1.2 ms in the earnings builder alone).
//
// On bars whose times are strings in ascending order, a daily or monthly bucket is a PREFIX of the time (10 or 7
// characters), and a prefix of a sorted string list is sorted too: the bars of one bucket are one contiguous run,
// found by binary search. Of that run the LAST bar is the answer, as the Map's last write was. Any other input (a
// time that is not a string, an order that is not ascending, a weekly chart, whose bucket is a computed Monday) takes
// the Map, built exactly as before. So the answer is the Map's on every input: equality rails in
// `eventBarLookup.test.js` against the builders as they were.

/** An event date (or a D/W/M bar time) to the period it falls in: the day, the ISO week's Monday, or YYYY-MM. */
export function bucketEventDate(dstr, tf) {
  const s = String(dstr).slice(0, 10)
  if (tf === 'W') {
    const dt = new Date(`${s}T00:00:00Z`)
    if (isNaN(dt.getTime())) return s
    dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7)) // → Monday of its ISO week
    return dt.toISOString().slice(0, 10)
  }
  if (tf === 'M') return s.slice(0, 7)   // YYYY-MM
  return s
}

/** Every bar's time a string, in ascending order (equal times allowed). One comparison per bar, nothing built. */
function stringTimesAscending(bars) {
  let prev = null
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    const t = b == null ? undefined : b.t
    if (typeof t !== 'string') return false
    if (prev !== null && t < prev) return false
    prev = t
  }
  return true
}

const _isDigit = (c) => c >= 48 && c <= 57
const _num = (s, i, n) => { let v = 0; for (let k = i; k < i + n; k++) v = v * 10 + (s.charCodeAt(k) - 48); return v }
const _leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
const _daysIn = (y, m) => (m === 2 ? (_leap(y) ? 29 : 28) : (m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31))
const _DATE_DIGITS = [0, 1, 2, 3, 5, 6, 8, 9]
/** A time that starts with a real calendar date `YYYY-MM-DD` (years 1900-9998), read from its characters (no Date). */
function startsWithCalendarDate(t) {
  if (typeof t !== 'string' || t.length < 10 || t.charCodeAt(4) !== 45 || t.charCodeAt(7) !== 45) return false
  for (const i of _DATE_DIGITS) if (!_isDigit(t.charCodeAt(i))) return false
  const y = _num(t, 0, 4), m = _num(t, 5, 2), d = _num(t, 8, 2)
  return y >= 1900 && y <= 9998 && m >= 1 && m <= 12 && d >= 1 && d <= _daysIn(y, m)
}
/** Every bar's time a string starting with a real calendar date, in ascending order (equal times allowed). */
function calendarTimesAscending(bars) {
  let prev = null
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]
    const t = b == null ? undefined : b.t
    if (!startsWithCalendarDate(t)) return false
    if (prev !== null && t < prev) return false
    prev = t
  }
  return true
}

/**
 * `date -> the bar whose period holds it` (or undefined): the same answer as
 * `new Map(bars.map((b) => [bucketEventDate(b.t, tf), b])).get(bucketEventDate(date, tf))`, the last bar of a bucket
 * winning. `bars` must not change while the lookup is used (the builders use it within one call).
 *
 * ⚡ (2026-12-12, eight linked charts) A WEEKLY CHART IS SEARCHED TOO. Its bucket (the ISO week's Monday) is a computed
 * date, so it took the Map: a `Date`, a `setUTCDate` and an ISO string for EVERY weekly bar, on every symbol switch
 * (1.25 ms of each next-row press on a board with a W chart, traced). When every bar's time starts with a real calendar
 * date (`calendarTimesAscending`, read from the characters) and the times ascend, the dates ascend, so do their Mondays
 * and so do the Mondays' ISO strings (four-digit years): one week's bars are one contiguous run. Of that run the LAST
 * bar is the answer, as the Map's last write was. Any other input takes the Map, built exactly as before.
 * ...AND NO MONDAY IS COMPUTED FOR A BAR (traced on the first cut: a bucket per bar the search read, ~13 per earnings
 * row, cost as much as the Map on a chart with a hundred reports). A bar's bucket is the Monday `M` exactly when its
 * date is in [M, M + 7 days), and a time compares with an ISO date as its date does (`t < M` iff its first ten
 * characters are, the rest of `t` only lengthening an equal prefix), so the run is found by comparing the bars' own
 * times with `M` and the Monday after it: two dates per lookup. A target that is not a calendar date (an unparseable
 * event date) searches the bars' buckets as computed, as before.
 */
export function barLookupFor(bars, tf) {
  if (tf === 'W' && Array.isArray(bars) && calendarTimesAscending(bars)) {
    return (date) => {
      const target = bucketEventDate(date, 'W')
      if (startsWithCalendarDate(target) && target.length === 10) {
        const next = new Date(Date.parse(`${target}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10)
        let lo = 0
        let hi = bars.length
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (bars[mid].t < target) lo = mid + 1
          else hi = mid
        }
        let hit
        for (let i = lo; i < bars.length && bars[i].t < next; i++) hit = bars[i]
        return hit
      }
      let lo = 0
      let hi = bars.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (bucketEventDate(bars[mid].t, 'W') < target) lo = mid + 1
        else hi = mid
      }
      let hit
      for (let i = lo; i < bars.length && bucketEventDate(bars[i].t, 'W') === target; i++) hit = bars[i]
      return hit
    }
  }
  if (tf !== 'W' && Array.isArray(bars) && stringTimesAscending(bars)) {
    const k = tf === 'M' ? 7 : 10
    return (date) => {
      const target = bucketEventDate(date, tf)
      let lo = 0
      let hi = bars.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (bars[mid].t.slice(0, k) < target) lo = mid + 1
        else hi = mid
      }
      let hit
      for (let i = lo; i < bars.length && bars[i].t.slice(0, k) === target; i++) hit = bars[i]
      return hit
    }
  }
  const barByBucket = new Map()
  for (const b of bars) barByBucket.set(bucketEventDate(b.t, tf), b)
  return (date) => barByBucket.get(bucketEventDate(date, tf))
}
