// app/src/components/chart/drawingTimeBase.js — ONE time base for stored intraday drawing points.
//
// ⭐ A numeric (intraday) point `time` is RAW UNIX SECONDS: the overlay writes the hovered bar's own
// `bars[i].t` (ChartDrawingOverlay toChart; StockChart hands it the raw series), so every hand-drawn
// point is a true instant and is immune to DST. The UCT Agent used to write a CHART time instead
// (drawingTimeFor → ET wall clock read as UTC, always the 09:30 ET open of a day). From 2026-11-10 it
// writes raw unix too and stamps the drawing `tb: 'unix'`.
//
// ⛔ LEGACY AGENT POINTS are recognisable without a guess at magnitude: an Agent anchor was ALWAYS the
// 09:30 ET open, i.e. a chart time ≡ 09:30:00 mod one day (34200 s). Raw unix seconds land on that
// residue only at 09:30 UTC (04:30 EST / 05:30 EDT pre-market), so a drawing WITHOUT the `tb` stamp
// whose point sits exactly there is read as a legacy chart time. Residual: a hand-drawn point on that
// exact pre-market minute reads 4-5h late (documented; the overlay could stamp `tb` to retire it).
import { etDateOf, etMinuteOfDay, fromChartTime, toChartTime } from './barTime'
import { parseTf } from './timeframes'
import { EARLY_CLOSE_ROWS, HOLIDAY_ROWS } from '../../lib/marketClock/sessionCalendar'

const LEGACY_AGENT_RESIDUE = 9 * 3600 + 30 * 60   // 09:30 wall clock as a chart time

export function isLegacyChartTimePoint(t, drawing = null) {
  if (typeof t !== 'number' || !Number.isFinite(t)) return false
  if (drawing && drawing.tb === 'unix') return false
  return (((t % 86400) + 86400) % 86400) === LEGACY_AGENT_RESIDUE
}

/** A stored numeric point time → true unix seconds (string D/W/M times pass through). */
export function pointUnixTime(t, drawing = null) {
  return isLegacyChartTimePoint(t, drawing) ? fromChartTime(t) : t
}

/** The drawing with every legacy chart-time point rewritten to raw unix and stamped `tb: 'unix'`.
 *  Only for a drawing the Agent is ALREADY rewriting (a move) — never as a read-time normalisation
 *  (drawingSchema rule 1: points are not rewritten on read). */
export function toUnixTimeBase(drawing) {
  if (!drawing || !Array.isArray(drawing.points)) return drawing
  return { ...drawing, tb: 'unix', points: drawing.points.map(p => (p && isLegacyChartTimePoint(p.time, drawing) ? { ...p, time: fromChartTime(p.time) } : p)) }
}

/** The overlay's working copy: every unstamped legacy Agent drawing re-expressed in raw unix (and
 *  stamped), every other drawing the SAME object (no identity churn). Display/hit-test only — it
 *  reaches storage only through a real edit, which is exactly when a rewrite is allowed. */
export function toRawUnixView(drawings) {
  if (!Array.isArray(drawings)) return drawings
  let changed = false
  const out = drawings.map((d) => {
    if (!d || d.tb === 'unix' || !Array.isArray(d.points)) return d
    if (!d.points.some(p => isLegacyChartTimePoint(p?.time, d))) return d
    changed = true
    return toUnixTimeBase(d)
  })
  return changed ? out : drawings
}

/** The time (unix seconds) of the oldest bar these drawings stand on, on an INTRADAY chart: Infinity when none stands on a bar.
 *  Asked by a press that may hand such a chart other rows (samePicture.js). Left out: a hidden drawing, a horizontal line (it
 *  is drawn from its price alone, edge to edge; ⛔ one placed by hand still carries the time of the bar under the pointer, so
 *  it is left out by its type, not by a missing time), and a point at a D / W / M date, which no intraday bar matches whatever
 *  the rows are. A callout not placed yet stands on its day. -Infinity for a time that is none of these (older than any bar:
 *  the caller refuses). */
export function drawingsFrom(drawings) {
  let from = Infinity
  const take = (t, d) => {
    if (t == null || typeof t === 'string') return
    const u = pointUnixTime(t, d)
    from = Math.min(from, typeof u === 'number' && Number.isFinite(u) ? u : -Infinity)
  }
  for (const d of Array.isArray(drawings) ? drawings : []) {
    if (!d || d.hidden || d.type === 'horizontal') continue
    for (const p of d.points || []) take(p?.time, d)
    take(d.rightBoundTime, d)
    if (d.calloutAnchorTime != null && !d.points?.length) take(typeof d.calloutAnchorTime === 'string' ? Date.parse(`${d.calloutAnchorTime.slice(0, 10)}T00:00:00Z`) / 1000 : d.calloutAnchorTime, d)
  }
  return from
}

/** The same on a D / W / M chart: the oldest date ('YYYY-MM-DD') they stand on, '~' (after every date) when none does, '' (before every
 *  date: the caller refuses) for one nobody can read. There an intraday point (a number) matches no bar and is not drawn. */
export function drawingsFromDate(drawings) {
  let from = '~'
  const take = (t) => {
    if (t == null || typeof t === 'number') return
    const day = String(t).slice(0, 10)
    const u = /^\d{4}-\d\d-\d\d$/.test(day) ? day : ''
    if (u < from) from = u
  }
  for (const d of Array.isArray(drawings) ? drawings : []) {
    if (!d || d.hidden || d.type === 'horizontal') continue
    for (const p of d.points || []) take(p?.time)
    take(d.rightBoundTime)
    if (d.calloutAnchorTime != null && !d.points?.length) take(typeof d.calloutAnchorTime === 'number' ? '?' : d.calloutAnchorTime)
  }
  return from
}

/** Stamp a create/update payload whose points carry numeric (intraday) times. */
export function stampTimeBase(obj) {
  if (!obj || !Array.isArray(obj.points) || obj.tb === 'unix') return obj
  return obj.points.some(p => typeof p?.time === 'number') ? { ...obj, tb: 'unix' } : obj
}

// ─── A POINT PAST THE LAST CANDLE ───────────────────────────────────────────
//
// ⭐ (2026-12-29) It is `time` (the last candle when it was placed) plus `futureBars` bars, and it is counted from THAT
// candle: `futureSlot`. ⚰️ It was counted from the NEWEST candle, so the end of the line moved right with every new candle
// and the line turned: at one and the same candle its price went from 106.55 to 104.63 within an hour of five-minute bars.
// `futureTf` is the timeframe the bars were counted on, so another chart puts the end at the same moment. A point stored
// before it (no `futureTf`) is counted in the bars of the chart that shows it, as ever.

/** One bar of any chart, the custom ones too: so many minutes, or trading days ("3D" is three days of the calendar). */
const TRADED = { days: 5 / 7, weeks: 5, months: 21 }
export function spanOf(tf) {
  const { unit, count, minutes } = parseTf(tf)
  return minutes != null ? { intraday: true, size: minutes } : { intraday: false, size: tf === 'D' ? 1 : count * TRADED[unit] }
}
const inBarsOf = (n, from, to) => {
  const a = spanOf(from), b = spanOf(to)
  return from && from !== to && a.size > 0 && b.size > 0 && a.intraday === b.intraday ? Math.round((n * a.size) / b.size) : n
}

/** The fields of a point `bars` past the last candle of a `tf` chart; what a point ON a candle must not keep. */
export const futureFields = (bars, tf) => ({ futureBars: bars, ...(tf ? { futureTf: tf } : {}) })
export const withoutFuture = (p) => { const next = { ...p }; delete next.futureBars; delete next.futureTf; return next }

/**
 * The place of a point past the last candle among `rows` (this chart's candles: { t }), counted on beyond the last one.
 * `indexOf(time)`: the row that contains a time (`placeOf` below), or null when this chart's times are of another kind.
 */
export function futureSlot(p, rows, indexOf, tf = null) {
  const n = Number.isFinite(p?.futureBars) ? p.futureBars : 0
  if (!(n > 0) || !rows?.length) return null
  const at = p.time == null ? null : indexOf(p.time)
  if (at == null) return rows.length - 1 + n
  return at + inBarsOf(n, p.futureTf, tf)
}

// ─── A POINT OLDER THAN EVERY ROW LOADED ────────────────────────────────────
//
// ⭐ (2026-12-29) It stands as many candles left of the first row as the chart will draw when the older rows join, so the
// line does not move then. ⚰️ It was put ON the first row: a switch paints as soon as its rows cover the view, so a line
// begun months ago was drawn too steep, or straight up, for one picture (a daily line's price 105.26, then 106.67).

const HOLIDAYS = HOLIDAY_ROWS.map((r) => r.date).sort()
const HALF_DAYS = EARLY_CLOSE_ROWS.map((r) => [r.date, r.close.split(':').reduce((h, m) => h * 60 + +m, 0)])
const closeOf = (day) => HALF_DAYS.find(([d]) => d === day)?.[1] ?? 960
const before = (days, day) => { let n = 0; while (n < days.length && days[n] < day) n += 1; return n }
/** Days since Monday 1970-01-05. */
const dayNumber = (day) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`) / 86400000 - 4
const tradingDaysBefore = (day) => {
  const n = dayNumber(day), w = ((n % 7) + 7) % 7
  return ((n - w) / 7) * 5 + Math.min(w, 5) - before(HOLIDAYS, day)
}
/** Does this ticker trade seven days a week (coins)? Read off its own candles of `count` days: seven of them make so many weeks. */
export const everyDay = (rows, count = 1) => {
  const a = rows[rows.length - 8]?.t, b = rows[rows.length - 1]?.t
  return typeof a === 'string' && typeof b === 'string' && dayNumber(b) - dayNumber(a) === 7 * count
}
/** The hours a chart draws, read off its own rows: [first minute, last minute], or null: round the clock (coins, overnight). */
const _hours = new WeakMap()
function hoursOf(rows) {
  let h = _hours.get(rows)
  if (h === undefined) {
    let lo = 570, hi = 960
    h = [lo, hi]
    for (const r of rows.slice(-400)) {
      const m = etMinuteOfDay(r.t)
      if (m < 240 || m >= 1200) { h = null; break }
      if (m < lo || m >= hi) { lo = 240; hi = 1200; h = [lo, hi] }
    }
    _hours.set(rows, h)
  }
  return h
}
/** The candles there could be up to time `t`: [the regular session's, the others']. Only a difference means something. */
function slots(t, min, [lo, hi]) {
  const day = etDateOf(t), first = Math.floor((570 - lo) / min)
  const inDay = (close, minute) => {
    const begun = Math.max(0, Math.min(Math.ceil(((lo === 570 ? close : hi) - lo) / min), Math.floor((minute - lo) / min) + 1))
    const regular = Math.max(0, Math.min(Math.ceil((close - lo) / min), begun) - first)
    return [regular, begun - regular]
  }
  const full = inDay(960, 1440), days = tradingDaysBefore(day), now = inDay(closeOf(day), etMinuteOfDay(t))
  return full.map((n, i) => HALF_DAYS.reduce((sum, [d, close]) => (d < day ? sum + inDay(close, 1440)[i] - n : sum), n * days) + now[i])
}
/** The number of a chart's candle at time `t`; only a difference between two means something. NaN: not to be counted.
 *  (Several days, weeks or months in one candle: the windows of utils/resampleBars.js.) */
function candleNumber(t, tf, rows) {
  const { unit, count, minutes: min } = parseTf(tf)
  if (typeof t === 'string') {
    const day = dayNumber(t)
    if (unit === 'weeks') return Math.floor((Math.floor(day / 7) + 1) / count)
    if (unit === 'months') return Math.floor((+t.slice(0, 4) * 12 + +t.slice(5, 7) - 1) / count)
    if (count > 1) return Math.floor((day + 4) / count)
    return everyDay(rows) ? dayNumber(t) : tradingDaysBefore(t)
  }
  const hours = hoursOf(rows)
  if (!hours) return Math.floor(t / 60 / min)
  return slots(t, min, hours).reduce((a, b) => a + b)
}

/** The chart that draws `rows`, in the server's words (api/services/candle_count.py): "5:ext 97 31" is five minutes in extended
 *  hours, 97% of the regular session's possible candles drawn and 31% of the others' (nobody trades every five minutes at 5 AM).
 *  Null: no such chart, or an intraday one without rows. */
export function chartOf(rows, tf) {
  const { intraday, size } = spanOf(tf)
  if (!(size > 0)) return null
  if (!intraday) return `${tf}:${/D$/.test(tf) && everyDay(rows, parseTf(tf).count) ? 'all' : 'rth'} 100 100`
  const hours = rows.length ? hoursOf(rows) : undefined
  if (!hours) return hours === null ? `${tf}:all 100 100` : null
  const recent = rows.slice(-1200), from = slots(recent[0].t, size, hours), drawn = [0, 0]
  let day, close
  for (let i = 1; i < recent.length; i++) {
    const t = recent[i].t, wall = toChartTime(t), d = Math.floor(wall / 86400), min = Math.floor((wall - d * 86400) / 60)
    if (d !== day) { day = d; close = closeOf(etDateOf(t)) }
    drawn[Math.floor((min - hours[0]) / size) >= Math.floor((570 - hours[0]) / size) && min < close ? 0 : 1] += 1
  }
  const share = slots(recent[recent.length - 1].t, size, hours).map((n, i) => {
    const could = n - from[i]
    return could > 0 ? Math.max(1, Math.min(100, Math.round((100 * drawn[i]) / could))) : 100
  })
  return `${tf}:${hours[0] === 570 ? 'rth' : 'ext'} ${share.join(' ')}`
}

/** The place of a time among `rows`: `indexOf`'s row, or how far left of the first one when it is older than all of them.
 *  A chart does not draw every candle there could be (five minutes nobody traded in, a weekend, a 2D of Saturday and Sunday):
 *  the rows loaded say how many it does. */
export function placeOf(t, rows, indexOf, tf) {
  const at = indexOf(t)
  if (at !== 0 || !(spanOf(tf).size > 0) || !(t < rows[0].t)) return at
  const number = (x) => candleNumber(x, tf, rows), first = number(rows[0].t)
  const could = number(rows[rows.length - 1].t) - first, drawn = could > 0 ? Math.min(1, (rows.length - 1) / could) : 1
  const back = Math.round((first - number(t)) * drawn)
  return back > 0 ? -back : 0
}

/** A stored (raw unix) point time → the time LWC's series is keyed by (strings pass through). */
export function pointChartTime(t) {
  return typeof t === 'number' && Number.isFinite(t) ? toChartTime(t) : t
}
