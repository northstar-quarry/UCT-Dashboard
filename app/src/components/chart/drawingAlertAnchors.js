/* The geometry of a drawing-derived alert — ONE authority, two callers.
 *
 * ⛔ WHY THIS IS A MODULE AND NOT A FEW LINES INSIDE `handleSetDrawingAlert`.
 * A BOUND alert has to recompute exactly this when the line MOVES. If the resync
 * path re-derived it, the app would carry two answers to "where is this line, in
 * true UTC?" — and they would disagree the first time either side was touched,
 * silently, because a wrong anchor does not throw: it fires the alert at the
 * wrong price on the wrong day. Derive, never restate.
 *
 * ⛔ THE CONVERSION IS THE WHOLE POINT, and it is not cosmetic. A drawing point's
 * `time` is in the chart's DISPLAY epoch, NOT true UTC:
 *   • intraday = UTC-floored + the fake-ET axis shift
 *   • D/W/M    = a "YYYY-MM-DD" ET date STRING
 * The server-side checker compares against true-UTC `time.time()`, so an
 * unconverted anchor evaluates hours off (intraday) or never at all (daily —
 * `Math.round(string)` is NaN, and the alert is silently never created).
 */

import { fibLevelPrice, isFib as isFibType } from './drawingFib'
import { isTradingDay } from '../../lib/marketClock/sessionCalendar'
import { chartOf, everyDay, futureSlot, placeOf, pointUnixTime, spanOf } from './drawingTimeBase'
import { NATIVE_TFS, parseTf } from './timeframes'

// Bar spacing for a timeframe, in seconds. Matches how the chart lays out its
// uniform logical axis, so a point placed PAST the last candle resolves to a real
// future time consistent with the visual line — not a fragile median.
// ⚰️ (2026-12-29) A custom timeframe (2h, 4h, 45m, 2D, 2W, 3M) had no entry here and was a day: ten 4h bars were ten days.
const UNIT_SECONDS = { days: 86400, weeks: 604800, months: 2592000 }
export const barSeconds = (tf) => {
  const { unit, count, minutes } = parseTf(tf)
  return (minutes != null ? minutes * 60 : count * UNIT_SECONDS[unit]) || 86400
}

/** Which alert shape a drawing type produces — or null if it cannot carry one.
 *  A flat line has a single fixed level; a sloped one needs two anchors.
 *
 *  ⭐ A FIB IS `'line'`, AND THAT IS THE WHOLE INTEGRATION. A Fibonacci level is a
 *  horizontal price level — the server already knows how to evaluate one, so
 *  there is no new alert semantics to invent, no second engine, and no schema
 *  change. What a Fib adds is only WHICH level, and that rides in the bound id. */
export function alertKindFor(type) {
  if (type === 'horizontal' || type === 'hray') return 'line'
  if (type === 'trendline' || type === 'ray' || type === 'extended') return 'trendline'
  if (type === 'fib' || type === 'fibext') return 'line'
  // FT-032: a long/short POSITION is three horizontal levels (entry, stop,
  // target), so each of its alerts is an ordinary `line` alert. Like a Fib, what
  // it adds is only WHICH level, and that rides in the bound id as the point
  // index (see POSITION_LEVELS).
  if (type === 'position') return 'line'
  return null
}

/** FT-032: the three levels of a position drawing, keyed by POINT INDEX.
 *  The stored points are `[entry, stop, target]` (see `renderPosition`), and the
 *  index is what rides in the bound id (`<drawingId>#1` is the stop), so it
 *  survives a reload, a drag and a resync exactly as a Fib level does. */
export const POSITION_LEVELS = Object.freeze([
  Object.freeze({ level: 0, key: 'entry', label: 'Entry' }),
  Object.freeze({ level: 1, key: 'stop', label: 'Stop' }),
  Object.freeze({ level: 2, key: 'target', label: 'Target' }),
])

const isPositionLevel = (lv) => lv === 0 || lv === 1 || lv === 2

/** `'long'` when target > entry > stop, `'short'` when target < entry < stop,
 *  else `null`. The same rule the Position Calculator uses. */
export function positionSide(drawing) {
  const pts = drawing?.points || []
  const e = pts[0]?.price, s = pts[1]?.price, t = pts[2]?.price
  if (![e, s, t].every(Number.isFinite)) return null
  if (t > e && e > s) return 'long'
  if (t < e && e < s) return 'short'
  return null
}

/**
 * FT-032: which way price must cross a position level for its alert to mean
 * what a trader means by it.
 *   stop   = the loss side   (long: below, short: above)
 *   target = the profit side (long: above, short: below)
 *   entry  = toward the level from wherever price is now; with no last price, a
 *            long enters on strength (above) and a short on weakness (below).
 * Returns `null` for an invalid (neither long nor short) position.
 */
export function positionLevelDirection(drawing, level, lastPrice = null) {
  const side = positionSide(drawing)
  if (level === null || level === undefined) return null
  const lv = Number(level)
  if (!side || !isPositionLevel(lv)) return null
  const up = side === 'long'
  if (lv === 1) return up ? 'below' : 'above'
  if (lv === 2) return up ? 'above' : 'below'
  const entry = drawing.points[0].price
  if (Number.isFinite(lastPrice) && lastPrice !== entry) return lastPrice > entry ? 'below' : 'above'
  return up ? 'above' : 'below'
}

/**
 * The id that binds an alert to a DRAWING, and — for a Fib — to one of its
 * levels.
 *
 * ⛔ THE LEVEL IS PART OF THE ALERT'S IDENTITY, so it has to live somewhere that
 * survives a reload, a resync and a delete. `drawing_id` is a plain TEXT column
 * the server treats as an opaque key for exactly those three operations
 * (`resync_bound_alerts`, `delete_bound_alerts`, and the row it stamps at
 * creation), so encoding the level in it needs no migration, no new column and
 * no API change — and a Fib with alerts on 0.5 and 0.618 is two ordinary bound
 * alerts that happen to share a prefix.
 *
 * ⭐ AND THE SUFFIX IS THE CANONICAL LEVEL KEY, not a float. `#0.618` is stable
 * across zoom, timeframe, an anchor drag and a recolour, because none of those
 * change which level was chosen — which is precisely the identity requirement.
 */
export const boundIdFor = (drawingId, level) =>
  (level === null || level === undefined ? String(drawingId) : `${drawingId}#${level}`)

/** Split a bound id back into its drawing and (optional) level. */
export function parseBoundId(id) {
  const s = String(id || '')
  const i = s.lastIndexOf('#')
  if (i < 0) return { drawingId: s, level: null }
  const lv = Number(s.slice(i + 1))
  if (!Number.isFinite(lv)) return { drawingId: s, level: null }
  return { drawingId: s.slice(0, i), level: lv }
}

/** Display-epoch time → true UTC seconds. `NaN` when unparseable.
 *  `etOffset` is the inverse of the intraday display shift: pass
 *  `barTime.fromChartTime` (per-instant ET offset). A bare number is the
 *  legacy constant shift and is wrong across a DST change — kept only so a
 *  caller passing 0 (D/W/M, tests) still works. */
export function toUtcSec(t, etOffset) {
  if (typeof t === 'number' && Number.isFinite(t)) {
    return typeof etOffset === 'function' ? etOffset(t) : t - (Number(etOffset) || 0)   // reverse the intraday ET shift
  }
  if (typeof t === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t)
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], 16, 0, 0) / 1000      // D/W/M date → ~noon ET (16:00 UTC)
  }
  return NaN
}

// ─── WHEN AN END PAST THE LAST CANDLE COMES (2026-12-29) ────────────────────
// It is N bars after the candle stored with it (drawingTimeBase.futureSlot). ⚰️ It was N bars after the NEWEST candle,
// so the alert's line was another one with every candle.

const DAY_MS = 86400000
const isDay = (t) => typeof t === 'string'
const dayMs = (t) => Date.parse(`${t.slice(0, 10)}T00:00:00Z`)

/** `n` bars of `tf` after the candle at `t`: a unix time (intraday), or true UTC seconds of a day (D/W/M). NaN: unreadable. */
function barsAfter(t, n, tf, bars, etOffset) {
  if (tf !== 'D' || !isDay(t) || everyDay(bars)) return (isDay(t) ? toUtcSec(t, etOffset) : t) + n * barSeconds(tf)
  let at = dayMs(t)
  for (let i = 0; i < n && Number.isFinite(at);) {          // (a daily candle comes on a trading day)
    at += DAY_MS
    if (isTradingDay(new Date(at).toISOString().slice(0, 10))) i += 1
  }
  return at / 1000 + 16 * 3600                                // (as toUtcSec)
}

/** The time of a point past the last candle, true UTC seconds, on a `tf` chart that holds `bars`. */
function futureTime(p, drawing, { bars, tf, etOffset }) {
  const last = bars[bars.length - 1]?.t, own = p.futureTf || tf
  const at = p.time == null ? last : typeof p.time === 'number' ? pointUnixTime(p.time, drawing) : p.time
  if (at == null) return NaN
  if (p.futureTf && p.futureTf === tf && bars.length && bars[0].t <= at) {
    // the candle it was drawn on has come by now: that candle's own time (a night or a missing candle lies between)
    let i = bars.length - 1
    while (i > 0 && bars[i].t > at) i -= 1
    const real = bars[futureSlot({ ...p, time: at }, bars, () => i, tf)]?.t
    if (real != null) return toUtcSec(real, 0)
  }
  return barsAfter(at, p.futureBars, own, bars, etOffset)
}

/** The charts that show a point: days on days, minutes on minutes. */
const showsIt = (t, tf) => isDay(t) !== spanOf(tf).intraday

/**
 * May the server keep the times it holds for a line that ends past the last candle, though this chart gives others?
 *   a point that names its timeframe: yes, until the candle it was drawn on has come, and that chart knows its time
 *   an older point: only when its time is N bars after ITS candle on some chart (any: one that does not show the line can be
 *   the one that saw it move); ⚰️ else it was counted from the newest
 */
export function futureTimesStand(alert, drawing, { bars = [], tf = 'D', etOffset = 0 } = {}) {
  return [1, 2].every((n) => {
    const p = drawing.points?.[n - 1], held = Math.round(alert[`anchor_t${n}`])
    if (!(p?.futureBars > 0) || p.time == null) return true
    const at = typeof p.time === 'number' ? pointUnixTime(p.time, drawing) : p.time
    const counted = (k) => Math.round(barsAfter(at, p.futureBars, k, bars, etOffset))
    if (!p.futureTf) return !showsIt(at, tf) || [tf, ...NATIVE_TFS].some((k) => counted(k) === held)
    return p.futureTf !== tf || held !== counted(tf) || held === Math.round(futureTime(p, drawing, { bars, tf, etOffset }))
  })
}

/**
 * WHERE THE LINE STANDS on this chart, for the server (api/services/candle_count.py): the newest candle, the line's price
 * there and what it gains per candle, as the drawing layer places it (`futureSlot`, `placeOf`). The server counts on from
 * that candle: a night, a weekend and a holiday have none. Nothing when this chart is of another kind than the line, or
 * has no candles yet.
 */
function markOf(a, b, drawing, { bars, tf }) {
  const day = isDay(a.time), chart = chartOf(bars, tf)
  if (!bars.length || !chart || day !== isDay(b.time) || day === spanOf(tf).intraday) return {}
  const indexOf = (t) => {
    let lo = 0, hi = bars.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bars[mid].t <= t) lo = mid; else hi = mid - 1 }
    return lo
  }
  const place = (t) => placeOf(day ? t : pointUnixTime(t, drawing), bars, indexOf, tf)
  const at = (p) => futureSlot(p, bars, place, tf) ?? place(p.time)
  const last = bars.length - 1, gain = (b.price - a.price) / (at(b) - at(a))
  if (!Number.isFinite(gain)) return {}
  const say = (n) => String(+n.toPrecision(12))
  return { candle_mark: `${chart} ${Math.round(toUtcSec(bars[last].t, 0))} ${say(a.price + gain * (last - at(a)))} ${say(gain)}` }
}

/**
 * The alert body a drawing describes, or `null` when it cannot describe one.
 *
 * Returns only the GEOMETRY — `{ alert_type, target_price, anchor_*, candle_mark }`. The
 * caller owns `sym`, `direction` and whether the alert is bound, because those
 * are decisions rather than measurements.
 */
export function anchorsForDrawing(drawing, { bars = [], tf = 'D', etOffset = 0, level = null } = {}) {
  const kind = alertKindFor(drawing?.type)
  if (!kind) return null
  const pts = drawing.points || []

  // ⛔ A FIB'S PRICE IS DERIVED FROM ITS GEOMETRY, NEVER STORED. That is what
  // makes the alert follow the drawing: move an anchor and 0.618 is somewhere
  // else, the signature changes, and the existing resync pushes the new price.
  // A stored absolute would be right once and wrong forever after.
  if (isFibType(drawing?.type)) {
    if (level === null || level === undefined) return null
    const price = fibLevelPrice(drawing.type, Number(level), pts[0]?.price, pts[1]?.price)
    if (!Number.isFinite(price)) return null
    return { alert_type: 'line', target_price: price }
  }

  // FT-032: a position level is one of its three stored points, chosen by
  // index. Derived from the drawing, never stored, so dragging the stop moves
  // the stop alert through the same resync a Fib level uses.
  if (drawing?.type === 'position') {
    if (level === null || level === undefined) return null
    const lv = Number(level)
    if (!isPositionLevel(lv)) return null
    const price = pts[lv]?.price
    if (!Number.isFinite(price)) return null
    return { alert_type: 'line', target_price: price }
  }

  if (kind === 'line') {
    const price = pts[0]?.price
    if (!Number.isFinite(price)) return null
    return { alert_type: 'line', target_price: price }
  }

  const a = pts[0], b = pts[1]
  if (!Number.isFinite(a?.price) || !Number.isFinite(b?.price)) return null

  const anchorUtc = (p) => {
    // ⛔ `bars` are the RAW series: an intraday `t` is already true unix seconds.
    // Inverting it too put every past-the-last-candle anchor 4-5h late.
    if (p.futureBars > 0) return futureTime(p, drawing, { bars, tf, etOffset })
    // ONE time base (drawingTimeBase.js): a numeric point is raw unix; only a legacy
    // Agent chart-time anchor is converted. (Inverting EVERY point put a hand-drawn
    // trendline's anchors 4-5h late against its future point.)
    if (typeof p?.time === 'number') return Number.isFinite(p.time) ? pointUnixTime(p.time, drawing) : NaN
    return toUtcSec(p?.time, etOffset)
  }
  const t1 = anchorUtc(a), t2 = anchorUtc(b)
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null

  return {
    alert_type: 'trendline',
    // Display fallback (latest anchor); the server falls back to it if t1 === t2.
    target_price: b.price,
    anchor_t1: Math.round(t1), anchor_p1: a.price,
    anchor_t2: Math.round(t2), anchor_p2: b.price,
    ...markOf(a, b, drawing, { bars, tf }),
  }
}

/** A stable fingerprint of an alert body's geometry — the resync trigger.
 *  Two bodies with the same signature describe the same line, so a re-render,
 *  a colour change or a lock toggle must NOT cost a network round trip. */
export function geometrySignature(body) {
  if (!body) return ''
  // ⛔ ROUNDED, because one side of the comparison has been through SQLite REAL.
  // `114.26` can come back as `114.25999999999999`, and an unrounded signature
  // would read that as "the line moved" on every single poll — a PATCH storm off
  // a chart nobody touched. (`candle_mark` is no part of it: it moves with every candle, the line does not.)
  const n = (v) => (v == null || !Number.isFinite(+v) ? '' : String(Math.round(+v * 1e6) / 1e6))
  return [body.alert_type, n(body.target_price), n(body.anchor_t1), n(body.anchor_p1),
    n(body.anchor_t2), n(body.anchor_p2)].join('|')
}
