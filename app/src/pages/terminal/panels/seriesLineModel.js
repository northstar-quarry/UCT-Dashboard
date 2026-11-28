// The small line picture CAP, ECOS and NHNL draw (2026-11-28): the look LIQ and OIL use (RATES' spread
// picture: one stroke in the text colour, the panel's width, a muted axis line under it with the first
// day, the range and the last day). Pure: points in, an SVG path and its numbers out. No React.
//
// A point is `{ x, v }`: `x` any increasing number (a day as UTC milliseconds, a sample as epoch seconds),
// `v` the value or null. ⛔ A NULL IS A BREAK IN THE LINE, NEVER 0: the pen lifts and the next value starts a
// new stroke, so a missing stretch reads as missing.
//
// x is laid out by its own value (a time scale), so uneven spacing (a weekly series beside a daily one, a
// session sampled once a minute with a pause) is drawn where it happened.

const r1 = (n) => Math.round(n * 10) / 10
const fin = (v) => typeof v === 'number' && Number.isFinite(v)

/** The SVG path through laid-out points; a null lifts the pen. */
export function pathThrough(points) {
  let d = ''
  let pen = false
  for (const p of points) {
    if (!p) { pen = false; continue }
    d += `${pen ? 'L' : 'M'}${r1(p.x)} ${r1(p.y)} `
    pen = true
  }
  return d.trim()
}

/**
 * At most `max` points, evenly thinned, always keeping the first and the last point, every break (a null)
 * and the points either side of one, so thinning never joins two strokes or drops the newest value.
 */
export function thinPoints(points, max = 600) {
  const list = Array.isArray(points) ? points : []
  if (max < 3 || list.length <= max) return list
  const step = list.length / max
  const out = []
  let next = 0
  list.forEach((p, i) => {
    const edge = i === 0 || i === list.length - 1 || !fin(p?.v) || !fin(list[i - 1]?.v) || !fin(list[i + 1]?.v)
    if (edge || i >= next) {
      out.push(p)
      if (i >= next) next = i + step
    }
  })
  return out
}

/**
 * One picture for one or more series on one shared value range:
 *   { w, h, min, max, xMin, xMax, series: [{ key, path, count, first, last, low, high }] }
 * `first` / `last` / `low` / `high` are `{ x, v }` of the series' own values. null when no series has two
 * values (a single point is not a line).
 */
export function lineChart(seriesList, { w = 320, h = 120, padX = 2, padY = 8, withZero = false } = {}) {
  const series = (Array.isArray(seriesList) ? seriesList : []).map((s) => ({
    key: s.key,
    points: (Array.isArray(s.points) ? s.points : []).filter((p) => p && fin(p.x)).sort((a, b) => a.x - b.x),
  }))
  const valued = series.flatMap((s) => s.points.filter((p) => fin(p.v)))
  if (!series.some((s) => s.points.filter((p) => fin(p.v)).length >= 2)) return null
  let min = Math.min(...valued.map((p) => p.v))
  let max = Math.max(...valued.map((p) => p.v))
  if (withZero) { min = Math.min(min, 0); max = Math.max(max, 0) }
  const xs = series.flatMap((s) => s.points.map((p) => p.x))
  const xMin = Math.min(...xs)
  const xMax = Math.max(...xs)
  const spanX = xMax - xMin || 1
  const spanV = max - min || 1
  const X = (x) => padX + ((x - xMin) / spanX) * (w - 2 * padX)
  const Y = (v) => padY + (1 - (v - min) / spanV) * (h - 2 * padY)
  return {
    w, h, min, max, xMin, xMax,
    series: series.map((s) => {
      const have = s.points.filter((p) => fin(p.v))
      let low = have[0] || null
      let high = have[0] || null
      for (const p of have) {
        if (p.v < low.v) low = p
        if (p.v > high.v) high = p
      }
      return {
        key: s.key,
        path: pathThrough(s.points.map((p) => (fin(p.v) ? { x: X(p.x), y: Y(p.v) } : null))),
        count: have.length,
        first: have[0] || null,
        last: have[have.length - 1] || null,
        low,
        high,
      }
    }),
  }
}

/** 'YYYY-MM-DD' as UTC milliseconds (a day's x), or null. */
export function dayX(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  if (!m) return null
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3])
  return Number.isFinite(t) ? t : null
}

/** UTC milliseconds back to 'YYYY-MM-DD'. */
export const isoOfX = (ms) => new Date(ms).toISOString().slice(0, 10)

/** Today in New York as 'YYYY-MM-DD' (the day a member's session belongs to). */
export function etDay(ms = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}`
}

/** `iso` moved back `years` calendar years (Feb 29 lands on Feb 28). */
export function yearsBefore(iso, years) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  if (!m || !Number.isFinite(years)) return null
  const y = +m[1] - years
  const mo = +m[2]
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return `${String(y).padStart(4, '0')}-${m[2]}-${String(Math.min(+m[3], last)).padStart(2, '0')}`
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** 'Mar 3, 2031' (always the year: a picture can span decades). */
export function dayWords(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  return m ? `${MON[+m[2] - 1]} ${+m[3]}, ${m[1]}` : ''
}

/** The span words a chart panel takes (CAP and ECOS share them): years back from today, or the whole history. */
export const SPAN_YEARS = Object.freeze({ '1Y': 1, '2Y': 2, '5Y': 5, '10Y': 10, '20Y': 20, HISTORY: null })
export const SPAN_LABELS = Object.freeze({ '1Y': '1 year', '2Y': '2 years', '5Y': '5 years', '10Y': '10 years', '20Y': '20 years', HISTORY: 'All history' })
/** A typed span word (`5Y`, `HISTORY`), or null. ALL and MAX are listed stocks, so the whole history is HISTORY. */
export function parseSpan(tok) {
  const k = String(tok ?? '').trim().toUpperCase()
  return Object.prototype.hasOwnProperty.call(SPAN_YEARS, k) ? k : null
}
/** The first day a span reads from (null = everything held). */
export function spanStart(span, today) {
  const years = SPAN_YEARS[span]
  return years == null ? null : yearsBefore(today, years)
}
