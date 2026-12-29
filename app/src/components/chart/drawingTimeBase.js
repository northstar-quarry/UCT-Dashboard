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

/** Bars of one kind of chart against each other: minutes, or trading days. */
const SPAN = { 1: 1, 5: 5, 15: 15, 30: 30, 60: 60, D: 1, W: 5, M: 21 }
const sameKind = (a, b) => !!SPAN[a] && !!SPAN[b] && /[DWM]/.test(a) === /[DWM]/.test(b)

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
  const from = p.futureTf
  return at + (from && from !== tf && sameKind(from, tf) ? Math.round((n * SPAN[from]) / SPAN[tf]) : n)
}

// ─── A POINT OLDER THAN EVERY ROW LOADED ────────────────────────────────────
//
// ⭐ (2026-12-29) It stands as many candles left of the first row as the chart will draw when the older rows join, so the
// line does not move then. ⚰️ It was put ON the first row: a switch paints as soon as its rows cover the view, so a line
// begun months ago was drawn too steep, or straight up, for one picture (a daily line's price 105.26, then 106.67).

const HOLIDAYS = HOLIDAY_ROWS.map((r) => r.date).sort()
const HALF_DAYS = EARLY_CLOSE_ROWS.map((r) => [r.date, r.close.split(':').reduce((h, m) => h * 60 + +m, 0)])
const before = (days, day) => { let n = 0; while (n < days.length && days[n] < day) n += 1; return n }
/** Days since Monday 1970-01-05. */
const dayNumber = (day) => Date.parse(`${day.slice(0, 10)}T00:00:00Z`) / 86400000 - 4
const tradingDaysBefore = (day) => {
  const n = dayNumber(day), w = ((n % 7) + 7) % 7
  return ((n - w) / 7) * 5 + Math.min(w, 5) - before(HOLIDAYS, day)
}
/** Does this ticker trade seven days a week (coins)? Read off its own daily candles: seven of them make a week. */
export const everyDay = (rows) => {
  const a = rows[rows.length - 8]?.t, b = rows[rows.length - 1]?.t
  return typeof a === 'string' && typeof b === 'string' && dayNumber(b) - dayNumber(a) === 7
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
/** The number of a chart's candle at time `t`; only a difference between two means something. NaN: not to be counted. */
function candleNumber(t, tf, rows) {
  if (typeof t === 'string') {
    if (tf === 'W') return Math.floor(dayNumber(t) / 7)
    if (tf === 'M') return +t.slice(0, 4) * 12 + +t.slice(5, 7)
    return everyDay(rows) ? dayNumber(t) : tradingDaysBefore(t)
  }
  const min = SPAN[tf], hours = hoursOf(rows)
  if (!hours) return Math.floor(t / 60 / min)
  const [lo, hi] = hours, day = etDateOf(t), rth = lo === 570, a = Math.ceil((hi - lo) / min)
  let n = tradingDaysBefore(day) * a
  if (rth) for (const [d, close] of HALF_DAYS) if (d < day) n -= a - Math.ceil((close - lo) / min)
  return n + Math.min(a - 1, Math.max(-1, Math.floor((etMinuteOfDay(t) - lo) / min)))
}

/** The chart that draws `rows`, in the server's words ("5:rth", api/services/candle_count.py), or null: no such chart. */
export function clockOf(rows, tf) {
  if (!SPAN[tf]) return null
  if (/[DWM]/.test(tf)) return `${tf}:${tf === 'D' && everyDay(rows) ? 'all' : 'rth'}`
  const hours = rows.length ? hoursOf(rows) : 0
  return hours === 0 ? null : `${tf}:${!hours ? 'all' : hours[0] === 570 ? 'rth' : 'ext'}`
}

/** The place of a time among `rows`: `indexOf`'s row, or how far left of the first one when it is older than all of them. */
export function placeOf(t, rows, indexOf, tf) {
  const at = indexOf(t)
  if (at !== 0 || !SPAN[tf] || !(t < rows[0].t)) return at
  const back = candleNumber(rows[0].t, tf, rows) - candleNumber(t, tf, rows)
  return back > 0 ? -back : 0
}

/** A stored (raw unix) point time → the time LWC's series is keyed by (strings pass through). */
export function pointChartTime(t) {
  return typeof t === 'number' && Number.isFinite(t) ? toChartTime(t) : t
}
