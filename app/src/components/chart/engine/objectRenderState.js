// app/src/components/chart/engine/objectRenderState.js
//
// ─── ⭐⭐ C3B — THE GENERIC RENDER STATE ─────────────────────────────────────
//
// The layer that lets the object model outlive both Pine and lightweight-charts.
//
//   PINE SOURCE → CANONICAL OBJECT PROGRAM → OBJECT STATE EVALUATOR
//                                                 ↓
//                                        GENERIC RENDER STATE     ← this file
//                                                 ↓
//                                           CHART ADAPTER
//
// ⛔ NOTHING HERE KNOWS WHAT A CANVAS IS, and nothing here knows what Pine is.
// It takes the live objects the evaluator produced and answers one question per
// object: *where, in chart coordinates, and in what colour*. The adapter turns
// that into pixels; the Builder will one day produce it without a Pine round
// trip. A render state that carried a canvas context would make the second of
// those impossible, which is why the layering is stated rather than implied.
//
// ⭐⭐ THE COORDINATE CONVERSION IS THE ONE REAL PIECE OF WORK. Pine addresses a
// bar by INDEX (`bar_index`) or by TIME (`time`); a chart addresses it by time.
// A bar index past the last bar is a real and common case — `line.new(bar_index
// + 20, …)` projects a level forward — so the conversion EXTRAPOLATES using the
// series' own median spacing rather than clamping. Clamping would silently drag
// every projection back onto the last bar, which looks like a working chart and
// is a different drawing.
//
// ⚠️ AND IT REPORTS WHAT IT COULD NOT PLACE. An object whose coordinate is `na`
// or non-finite is DROPPED and COUNTED, never rendered at zero. `dropped` is
// what stops "the object model works" from being said about a chart that
// quietly lost half its lines.

// ⭐ THE ONE AUTHORITY ON WHEN A DATE-KEYED DAILY BAR OPENED, and the New York
// calendar it is read in. The clock columns read the same two, so an `xloc.bar_time`
// coordinate built from `time` and the bar that `time` came from cannot disagree.
import { barDateKey, barOpenInstant, etClockAt, etWallInstant, keepsMidnightInstants } from '../indicators.js'
import { PERIOD_SECONDS, buildFutureWhitespace } from '../futureWhitespace.js'
import { isSessionDayISO } from '../../../utils/marketSession.js'
// ⭐ C37 — `chart.fg_color` / `chart.bg_color` are resolved HERE, against the
// chart the objects are about to be drawn on (`objectTheme.js`).
import { isThemeColour, resolveThemeColour } from './objectTheme.js'
// ⭐ C37 — the defaults that depend on the script's Pine version.
import { versionObjectDefaults, namedObjectDefaults } from './objectDefaults.js'
import { readableInk, labelLayers } from './objectTextContrast.js'
import { withTableLook } from './objectTableLook.js'
import { cellDrawing } from './tableCellDrawing.js'

/** Pine's own defaults, so an object drawn with two arguments still looks like
 *  the author's. ⛔ Every one of these is Pine's documented default, not a
 *  house preference — a UCT-flavoured default here is an imported indicator
 *  that comes back subtly wrong. */
//  ⭐⭐ B5 (2026-11-15) — every COLOUR here is `objectDefaults.js::NAMED_OBJECT_DEFAULTS` resolved at the
//  base version through the one palette; nothing below spells a hex. `objectDefaultsFor` resolves the
//  same names at the script's own version.
const BASE_NAMED = namedObjectDefaults(null)
export const OBJECT_DEFAULTS = Object.freeze({
  line: Object.freeze({
    xloc: 'bar_index', extend: 'none', style: 'solid', width: 1, ...BASE_NAMED.line,
  }),
  label: Object.freeze({
    xloc: 'bar_index', yloc: 'price', style: 'label_down',
    size: 'normal', textalign: 'center', text: '', ...BASE_NAMED.label,
  }),
  box: Object.freeze({
    xloc: 'bar_index', extend: 'none', border_width: 1,
    border_style: 'solid', ...BASE_NAMED.box,
  }),
  table: Object.freeze({
    position: 'top_right', bgcolor: 'transparent', frame_width: 0, border_width: 0,
  }),
  linefill: Object.freeze({ ...BASE_NAMED.linefill }),
  // ⭐⭐ ENGINE 102 — Pine's `polyline.new` defaults: straight, open, solid, 1 px, no fill
  polyline: Object.freeze({
    xloc: 'bar_index', curved: false, closed: false, line_style: 'solid', line_width: 1, ...BASE_NAMED.polyline,
  }),
})

const defaultsMemo = new Map()
/** A drawing that asked for the price chart (`force_overlay = true`) carries it; every other one carries nothing. */
/** ⭐⭐ (2026-12-12) `yloc.abovebar` / `belowbar` IS THE BAR'S HIGH OR LOW. ⚰️ Such a label carried no price, so the painter
 *  put it at 12% or 88% of the pane's height: a "breakout" above a candle stood at the top edge of the chart, every one of
 *  them in one row. `at` is the extreme of the bar the label is on (the newest bar's, for one placed past it), or null. */
function barExtremes(bars) {
  let byTime = null
  return (x, yloc) => {
    if (yloc !== 'abovebar' && yloc !== 'belowbar') return null
    if (!byTime) byTime = new Map((bars || []).map((b) => [b.t, b]))
    const last = bars && bars.length ? bars[bars.length - 1] : null
    const b = byTime.get(x) || (last && x > last.t ? last : null)
    const v = b ? num(yloc === 'abovebar' ? b.h : b.l) : null
    return v
  }
}
const onPrice = (p) => (p.force_overlay === true ? { overlay: true } : {})

/** ⭐ C37 — `OBJECT_DEFAULTS` with the witnessed defaults of `pineVersion` laid
 *  over it (`objectDefaults.js`), plus `cell` (a table cell's own). An unknown
 *  or absent version is the base, unchanged. */
export function objectDefaultsFor(pineVersion) {
  const over = versionObjectDefaults(pineVersion)
  // ⭐⭐ B5 — the NAMED defaults at this version first (`objectDefaults.js::namedObjectDefaults`), then
  // the witnessed per-version slots over them. An unknown or absent version is the base.
  const named = namedObjectDefaults(Number.isInteger(pineVersion) ? pineVersion : null)
  const memoKey = `${Number.isInteger(pineVersion) ? pineVersion : 'base'}`
  const hit = defaultsMemo.get(memoKey)
  if (hit) return hit
  const out = {}
  for (const family of ['line', 'label', 'box', 'table', 'linefill', 'polyline', 'cell']) {
    out[family] = Object.freeze({ ...(OBJECT_DEFAULTS[family] || {}), ...(named[family] || {}), ...(over[family] || {}) })
  }
  const frozen = Object.freeze(out)
  defaultsMemo.set(memoKey, frozen)
  return frozen
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * Bar index → the chart's own time axis, extrapolating past the last bar.
 *
 * ⭐ THE SPACING IS MEASURED FROM THE SERIES, not assumed. A daily chart's bars
 * are not 86400 apart across a weekend, so a fixed step would drift; the median
 * of the last differences is stable against holidays and half-days both.
 *
 * ⚰️⚰️ A BAR TIME IS NOT ALWAYS A NUMBER, AND THE FIRST LIVE RUN PROVED IT.
 * This product feeds INTRADAY bars as unix seconds and DAILY bars as ISO date
 * strings (`"2026-09-04"`) — the chart series carries whichever it was given. The
 * first version of this clock did `Number(bars[i].t)`, which is `NaN` for every
 * daily bar, so every object's x became `NaN`, survived a `=== null` check, and
 * reached `timeToCoordinate(NaN)` — which returned a FINITE coordinate about
 * 59,000 px to the left of the pane. The painter reported `drawn: 2` and the
 * raster was empty. Nothing above this line could see it: every unit test builds
 * its bars with numeric `t`.
 *
 * So the clock now keeps the series' OWN value for an in-range bar, and shapes an
 * extrapolated one to match. ⛔ Never normalise a bar time to a number here — the
 * chart is the authority on what a time looks like, and it wants the shape it was
 * handed.
 */
export function makeBarClock(bars, tf) {
  const n = Array.isArray(bars) ? bars.length : 0
  const raw = new Array(n)
  const epoch = new Array(n)
  let stringly = false
  for (let i = 0; i < n; i += 1) {
    const t = bars[i].t
    raw[i] = t
    if (typeof t === 'number') { epoch[i] = t; continue }
    stringly = true
    const ms = Date.parse(String(t).length <= 10 ? `${t}T00:00:00Z` : String(t))
    epoch[i] = Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN
  }
  // Each loaded date's session-opening instant → the date as the series keys it,
  // for `timeAtInstant`. Only a date-keyed series needs it.
  const openKey = new Map()
  if (stringly) {
    for (let i = 0; i < n; i += 1) {
      const at = barOpenInstant(raw[i], tf)
      if (at !== null) openKey.set(at, raw[i])
    }
  }
  const DAY = 86400
  let step = DAY
  if (n >= 3) {
    const d = []
    for (let i = Math.max(1, n - 40); i < n; i += 1) {
      const gap = epoch[i] - epoch[i - 1]
      if (gap > 0) d.push(gap)
    }
    if (d.length) { d.sort((a, b) => a - b); step = d[Math.floor(d.length / 2)] }
  }

  // ─── RC-C — THE FUTURE IS SESSIONS, NOT CALENDAR DAYS ────────────────────
  //
  // ⚰️⚰️ EXTENDING BY THE MEDIAN STEP WALKS ONTO SATURDAY. `bar_index + N` means
  // N future BARS, and a chart's future bars are trading sessions. On a weekday
  // series four gaps in five really are one calendar day, so the median is
  // 86,400 and `bar_index + 3` from a Friday lands on the Monday only by luck —
  // usually it lands on the weekend. Measured against TradingView 2026-09-23:
  // Fair Value Gaps put two box right edges on a Saturday and a Sunday, and
  // Inside Bar Range stopped two sessions short.
  //
  // ⛔ THE CADENCE IS DERIVED, NEVER ASSUMED. "Skip Saturday and Sunday" would
  // be another resemblance — wrong for crypto, wrong for a weekly series. What
  // the bars themselves say is WHICH WEEKDAYS CARRY SESSIONS, and that single
  // fact answers all three: five weekdays ⇒ skip the weekend; one weekday ⇒ a
  // weekly series steps seven days with no special case; all seven ⇒ a 24/7
  // market has nothing to skip and keeps the measured step.
  //
  // ⭐⭐ (2026-12-22) ...AND A DAILY SERIES SKIPS THE HOLIDAYS THE CHART'S AXIS SKIPS. A future Thanksgiving is a weekday
  // with no session; no property of the loaded bars reveals it, but the exchange calendar does, and the chart's future axis
  // already leaves it out (StockChart `buildFutureWhitespace`). This clock kept its own calendar (weekends only), so a
  // drawing at `bar_index + 6` from Monday 2026-12-21 stood in the axis's 5th slot. Both now ask ONE function,
  // `utils/marketSession.js::isSessionDayISO`, with the weekdays the bars trade. Only a ONE-DAY step: a weekly series keyed
  // on Fridays steps whole weeks, and the axis skips no Good Friday week there.
  const sessionDays = new Set()
  for (let i = Math.max(0, n - 60); i < n; i += 1) {
    if (Number.isFinite(epoch[i])) sessionDays.add(new Date(epoch[i] * 1000).getUTCDay())
  }
  // ⛔ WHOLE-DAY SERIES ONLY. Session-skipping is day arithmetic; applying it to
  // an hourly series would step every projection a day out.
  const sessionWise = step >= DAY && step % DAY === 0
    && sessionDays.size > 0 && sessionDays.size < 7

  /** `count` sessions from an epoch, either direction, a day at a time. */
  const advanceSessions = (fromEpoch, count) => {
    if (!Number.isFinite(fromEpoch) || !Number.isFinite(count)) return NaN
    const dir = count >= 0 ? 1 : -1
    let remaining = Math.abs(count)
    let e = fromEpoch
    // ⭐ At least one weekday carries a session, so the next one is never more
    // than seven day-steps away. The bound guards a corrupt set, not the walk.
    let guard = remaining * 7 + 14
    while (remaining > 0 && guard > 0) {
      e += dir * DAY
      guard -= 1
      const at = new Date(e * 1000)
      if (step === DAY ? isSessionDayISO(at.toISOString(), sessionDays) : sessionDays.has(at.getUTCDay())) remaining -= 1
    }
    return remaining === 0 ? e : NaN
  }
  /** An extrapolated point must be the SAME SHAPE as the series' own times, or
   *  the chart cannot place it — see the note above. */
  const shaped = (sec) => {
    if (!stringly) return sec
    if (!Number.isFinite(sec)) return null
    return new Date(sec * 1000).toISOString().slice(0, 10)
  }
  const asEpoch = (t) => {
    if (typeof t === 'number') return t
    const ms = Date.parse(String(t).length <= 10 ? `${t}T00:00:00Z` : String(t))
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN
  }
  // ⭐⭐ P2b — EACH LOADED BAR'S OPENING INSTANT (unix seconds), ascending, for
  // `timeAtInstant`: an instant INSIDE a loaded bar's span [its open, the next bar's
  // open) is that bar, as TradingView places an `xloc.bar_time` coordinate. A
  // date-keyed series opens where `barOpenInstant` says (the clock columns' rule); an
  // instant-keyed one at its own time. `null` where a bar's open is unknown.
  // ⭐⭐ (2026-12-12) …and so is a daily, weekly or monthly bar keyed by the MIDNIGHT UTC of its date (a cash index's,
  // `indicators.js::barDateKey`): its `time` is its session's open, and its slot on the chart is still the midnight
  const dated = !stringly && n > 0 && !keepsMidnightInstants(bars, tf) && raw.every((t) => barDateKey(t, tf) !== null)
  const opens = new Array(n)
  for (let i = 0; i < n; i += 1) {
    // (2026-12-18) a bar keyed by its date's midnight OPENS at its session's open too: with the midnight here, a label
    // at the bar's own `time` (the session open, hours after that midnight) was past its "open" and went to the next bar
    const o = stringly ? barOpenInstant(raw[i], tf)
      : dated ? barOpenInstant(new Date(epoch[i] * 1000).toISOString().slice(0, 10), tf) : epoch[i]
    opens[i] = Number.isFinite(o) ? o : null
  }
  /** ⭐⭐ (2026-12-18, capture vw-p2-bar-time-span-rddt-1d-2026-12-18) THE FIRST BAR THAT OPENS AT OR AFTER `sec`: where
   *  TradingView draws an `xloc.bar_time` instant. On that capture a label at a bar's open is on that bar (B0); one three
   *  hours into its session (B1) and one at its close (B2) are on the NEXT bar; one an hour before its open (B3) is on
   *  it; the last bar's `time_close` (B4) is on the first slot past the newest bar; and an instant three days and two
   *  hours on (B5) is on the first session that opens after it.
   *  ⚰️ Until then an instant was placed on the bar whose span [open, next open) held it (P2b, 2026-10-30, inferred from
   *  a capture whose x was a dense rank and could not tell the two apart): every such drawing sat one bar to the left
   *  (poor-man's volume profile: the right end of its lines and its 40 labels, TradingView 666, ours 665).
   *  The index of that loaded bar; `n` when `sec` is past the newest bar's open; -1 when it is before the first loaded
   *  bar (history this chart does not hold) or an open is unknown. */
  const barAtOrAfter = (sec) => {
    if (n === 0 || opens[0] === null || sec < opens[0]) return -1
    let lo = 0
    let hi = n - 1
    let at = n
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const o = opens[mid]
      if (o === null) return -1   // ⛔ an unknown open: no place is knowable
      if (o >= sec) { at = mid; hi = mid - 1 } else lo = mid + 1
    }
    return at
  }
  /** How many sessions past the newest bar an instant is looked for (the chart's own future slots are days, not years). */
  const FUTURE_SESSIONS = 40
  /** The first FUTURE session that opens at or after `sec`, in the series' own shape, or undefined when this series'
   *  future slots are not sessions the clock can name (an intraday series, a weekly or monthly one). */
  /** ⭐⭐ (2026-12-18, captures vw-p2-bar-time-span on RDDT and SPY 1W and 1M) ...AND A WEEKLY OR MONTHLY SERIES: the last
   *  bar's `time_close` (B4) and an instant three days and two hours on (B5) are both on the slot ONE past the newest bar.
   *  The chart's own future slots there are keyed as its bars are (`StockChart.jsx::buildFutureWhitespace`): the next
   *  Fridays (the last key plus 7 days each), and the 1st of each following month. The same keys are answered here, each
   *  opening where `barOpenInstant` says its period opens, so the painter finds the slot.
   *  ⚰️ Such a drawing was dropped and counted (a projection "written in the opening date's shape would miss the chart's
   *  own future slot": the key is now the chart's, not the opening date). */
  const FUTURE_PERIODS = Object.freeze({ W: 20, M: 14 })
  /** The chart's `j`-th future week / month key past the newest bar, in the series' own shape (and its ISO date). */
  const futurePeriodKey = (j) => {
    const last = new Date(epoch[n - 1] * 1000)
    if (Number.isNaN(last.getTime())) return null
    const at = tf === 'W'
      ? Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate() + 7 * j)
      : Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + j, 1)
    const iso = new Date(at).toISOString().slice(0, 10)
    return { iso, key: stringly ? iso : at / 1000 }
  }
  const futurePeriodAtOrAfter = (sec) => {
    for (let j = 1; j <= FUTURE_PERIODS[tf]; j += 1) {
      const k = futurePeriodKey(j)
      if (!k) return undefined
      const o = barOpenInstant(k.iso, tf)
      if (Number.isFinite(o) && o >= sec) return k.key
    }
    return undefined
  }
  const futureAtOrAfter = (sec) => {
    if ((stringly || dated) && (tf === 'W' || tf === 'M')) return futurePeriodAtOrAfter(sec)
    if (!(stringly || dated) || !sessionWise || tf === 'W' || tf === 'M') return undefined
    for (let j = 1; j <= FUTURE_SESSIONS; j += 1) {
      const key = shaped(advanceSessions(epoch[n - 1], j))
      const iso = typeof key === 'string' ? key : new Date(key * 1000).toISOString().slice(0, 10)
      const o = barOpenInstant(iso, tf)
      if (Number.isFinite(o) && o >= sec) return key
    }
    return undefined
  }
  /** ⭐⭐ (2026-12-23) AN INSTANT PAST THE NEWEST BAR THAT IS NOT ON THE BARS' OWN GRID: Pine's `timenow` is the moment of the
   *  calculation, 14:37:12 on a 5-minute chart, and the chart holds slots, not moments. It is placed by the rule above, the first
   *  bar that opens at or after it, on a chart whose bars to come are not here yet.
   *  ⭐ INTRADAY, THE BARS TO COME ARE THOSE OF THE SERIES' OWN SESSION (`vw-p2-bar-time-span-rddt-60`, 04:00 to 20:00, read
   *  Friday 08:00: `time_close` is 1 slot on, and three days and two hours on, Monday 10:00, is 18 slots on: 11 more bars on
   *  Friday, none at the weekend, Monday's 04:00 to 10:00). The session is read off the loaded bars: the New York minutes they
   *  open at, on the weekdays they trade, holidays left out as the chart's axis leaves them out. The answer is the chart's own
   *  slot that many on (`futureWhitespace.js`: evenly spaced, whatever the hour).
   *  ⛔ AN INSTANT ON THE GRID (`time + 5 * bar length`) is answered as it always was, untouched. Undefined: none within reach. */
  const FUTURE_SLOTS = 260
  let toCome = null
  /** The opens of the bars to come, oldest first (worked out once: every drawing at `timenow` asks). */
  const barsToCome = () => {
    if (toCome) return toCome
    toCome = []
    const last = epoch[n - 1]
    const minutes = new Set()
    const days = new Set()
    for (let i = Math.max(0, n - 5000); i < n; i += 1) {
      const p = etClockAt(epoch[i])
      if (p) { minutes.add(p.h * 60 + p.min); days.add(p.dow - 1) }
    }
    const at = etClockAt(last)
    const ordered = [...minutes].sort((x, y) => x - y)
    for (let d = 0; at && d <= FUTURE_SLOTS && toCome.length < FUTURE_SLOTS; d += 1) {
      const day = new Date(Date.UTC(at.y, at.m - 1, at.d + d))
      if (d > 0 && !isSessionDayISO(day.toISOString(), days)) continue
      const ymd = day.getUTCFullYear() * 10000 + (day.getUTCMonth() + 1) * 100 + day.getUTCDate()
      for (const minute of ordered) {
        const open = etWallInstant(ymd, minute)
        if (open !== null && open > last) toCome.push(open)
      }
    }
    return toCome
  }
  const offGridAfter = (sec) => {
    const last = epoch[n - 1]
    const slot = PERIOD_SECONDS[tf] || 300
    if ((sec - last) % slot === 0) return undefined
    const j = step >= DAY ? Math.ceil((sec - last) / step) : barsToCome().findIndex((open) => open >= sec) + 1
    return j >= 1 && j <= FUTURE_SLOTS ? last + j * slot : undefined
  }
  /** The same for a series keyed by date that trades every day (a coin): its next slot on the chart's axis. */
  const everyDayAfter = (sec) => {
    if (sessionWise || tf !== 'D' || barOpenInstant(new Date(sec * 1000).toISOString().slice(0, 10), tf) === sec) return undefined
    const hit = buildFutureWhitespace(raw[n - 1], tf, FUTURE_SESSIONS).find((s) => barOpenInstant(s.time, tf) >= sec)
    return hit ? hit.time : undefined
  }
  return {
    count: n,
    step,
    stringly,
    /** Two times, smaller first — comparing on the EPOCH, returning the ORIGINALS. */
    orderTimes(a, b) {
      const ea = asEpoch(a)
      const eb = asEpoch(b)
      if (!Number.isFinite(ea) || !Number.isFinite(eb)) return [a, b]
      return ea <= eb ? [a, b] : [b, a]
    },
    /** a bar INDEX → a time IN THE SERIES' OWN SHAPE, extrapolated on both sides */
    timeAt(i) {
      if (!Number.isFinite(i) || n === 0) return null
      const k = Math.round(i)
      // ⭐ IN RANGE, RETURN THE BAR'S OWN VALUE, UNTOUCHED. Re-deriving it from
      // an epoch would round-trip a date through arithmetic for no reason and is
      // one DST bug away from placing an object on the wrong day.
      if (k >= 0 && k < n) return raw[k]
      if (k >= n) {
        return shaped(sessionWise
          ? advanceSessions(epoch[n - 1], k - (n - 1))
          : epoch[n - 1] + (k - (n - 1)) * step)
      }
      return shaped(sessionWise ? advanceSessions(epoch[0], k) : epoch[0] + k * step)
    },
    /** How many slots past the newest bar a FUTURE time is (one `timeAtInstant` answered), or null: the keys this clock
     *  itself gives the chart's future slots (a week's Friday, a month's 1st, the next sessions, the next steps). */
    slotsPast(t) {
      if (n === 0 || t === null || t === undefined) return null
      const periods = (stringly || dated) && (tf === 'W' || tf === 'M')
      for (let j = 1; j <= (periods ? FUTURE_PERIODS[tf] : FUTURE_SESSIONS); j += 1) {
        const k = periods ? (futurePeriodKey(j) || {}).key : this.timeAt(n - 1 + j)
        if (String(k) === String(t)) return j
      }
      return null
    },
    /** an INSTANT (unix seconds) → a time IN THE SERIES' OWN SHAPE, or null */
    timeAtInstant(sec) {
      if (!Number.isFinite(sec)) return null
      // ⭐⭐ P2b — AN INSTANT INSIDE A LOADED BAR IS THAT BAR, on every series:
      // TradingView places an `xloc.bar_time` coordinate on the bar whose span
      // [open, next open) holds it. ⚰️ Only the EXACT opening instant was placed,
      // so `line.set_xloc(l, …, time_close, xloc.bar_time)` (16:00 on a daily
      // chart) was dropped by the render state while the program held the line —
      // a drawing reported clean and drawn as nothing (poor-man's volume profile).
      const k = barAtOrAfter(sec)
      if (k >= 0 && k < n) return raw[k]
      if (k === n) {
        const ahead = futureAtOrAfter(sec)
        if (ahead !== undefined) return ahead
        const off = stringly ? everyDayAfter(sec) : dated ? undefined : offGridAfter(sec)
        if (off !== undefined) return off
      }
      // ⭐ A SERIES KEYED BY INSTANTS IS ALREADY IN THIS UNIT: the instant IS the
      // time, in range or not, and the chart decides whether it holds a slot there.
      if (!stringly && !dated) return sec
      // ⭐⭐ A SERIES KEYED BY DATES places an instant on the date whose session
      // OPENED at it — `barOpenInstant`, the one rule the clock columns use, so
      // `label.new(time, …, xloc.bar_time)` lands on the bar whose `time` it read.
      // A loaded bar answers with its own key, untouched; a date past either end
      // (a projection such as `time + 30 * (time - time[1])`) answers in the same
      // `YYYY-MM-DD` shape, and the chart's own future slots decide the rest.
      const hit = openKey.get(sec)
      if (hit !== undefined) return hit
      // ⛔ A WEEKLY / MONTHLY series places ONLY on a loaded bar (2026-09-28). Its
      // bars now open at their period's first vendor session (`barOpenInstant`),
      // so a loaded week answers above; but the day the product KEYS a future
      // week by (its Friday, a month by its 1st) is a product convention, not the
      // opening date, and a projection written in the opening date's shape would
      // miss the chart's own future slot. Dropped and counted rather than guessed.
      if (tf === 'W' || tf === 'M') return null
      const p = etClockAt(sec)
      if (!p) return null
      const iso = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
      // ⛔ OUTSIDE THE LOADED BARS, NOT THE OPENING INSTANT OF ITS DATE ⇒ NO BAR.
      // A projection has no loaded span to fall inside, and the chart's future
      // slots are keyed by date: only a session open can name one. Dropped and
      // counted (and disclosed — `objectRenderNotice.js`).
      if (barOpenInstant(iso, tf) !== sec) return null
      return dated ? Date.UTC(p.y, p.m - 1, p.d) / 1000 : iso
    },
  }
}

/** One object property → a chart x-coordinate (a TIME), honouring `xloc`. */
function xOf(value, xloc, clock) {
  const v = num(value)
  if (v === null) return null
  // ⭐⭐ AN `xloc.bar_time` COORDINATE IS A PINE TIME, IN MILLISECONDS — the unit
  // Pine's `time` has had since v1, and drawings arrived in v4; the translator
  // hands object trees `time * 1000` for exactly that reason (`clockTransformFor`).
  // ⚰️ It was passed through raw, and the painter's contract is a time IN THE
  // SERIES' OWN SHAPE (`timeToX` → `timeToCoordinate`, which places only a time the
  // chart holds a slot for): unix seconds on an intraday chart, `YYYY-MM-DD` on a
  // daily one. A millisecond count is neither, so every bar_time object was
  // unplaceable on EVERY chart — on a daily chart a number cannot match a date at
  // all, and on an intraday one it is a thousand times past the last slot.
  if (xloc === 'bar_time') return clock.timeAtInstant(v / 1000)
  const t = clock.timeAt(v)
  // ⛔ `NaN` IS NOT A COORDINATE, AND `=== null` DOES NOT CATCH IT. That gap is
  // exactly how a whole indicator drew off-pane while every counter said it had
  // drawn — a non-finite time reached the chart and came back as a real number.
  if (t === null || t === undefined) return null
  if (typeof t === 'number' && !Number.isFinite(t)) return null
  return t
}

/** ⭐ UIE PHASE 3 (M3B) — an `xloc.bar_index` coordinate's BAR, kept beside its time so the
 *  painter can place an endpoint the chart holds no slot for (before the first loaded bar,
 *  or past the last) by bar spacing (`objectCanvas.js`). A `bar_time` one has no bar here. */
function barOf(value, xloc) {
  if (xloc === 'bar_time') return undefined
  const v = num(value)
  return v === null ? undefined : Math.round(v)
}

/** The colour slots of each family — the only props a theme reference can sit in. */
const THEME_SLOTS = Object.freeze({
  line: Object.freeze(['color']),
  label: Object.freeze(['color', 'textcolor']),
  box: Object.freeze(['border_color', 'bgcolor', 'text_color']),
  table: Object.freeze(['bgcolor', 'frame_color', 'border_color']),
  linefill: Object.freeze(['color']),
  polyline: Object.freeze(['line_color', 'fill_color']),
})
/** A table cell's colour slots (painted below, in the cell rows). */
const CELL_THEME_SLOTS = Object.freeze(['text_color', 'bgcolor'])

/** ⭐ ENGINE 54 — THE COLOUR SLOTS OF THE RENDER STATE, per family plus `cell`: the row keys
 *  that hold a colour (and only those). The run half's object rail compares these as colours
 *  and every other string exactly (`runHalfObjectRail.js`). Derived from the slots this module
 *  paints, never restated. */
export const RENDER_COLOUR_SLOTS = Object.freeze({ ...THEME_SLOTS, cell: CELL_THEME_SLOTS })

/**
 * @param {Array}  live   `evaluateObjects(...).live`
 * @param {object} opts
 * @param {Array}  opts.bars  the series the program was evaluated over
 * @param {string} [opts.tf]  the chart's timeframe code. A DATE-keyed series needs
 *                  it to know when each date's bar opened (`barOpenInstant`);
 *                  absent, an `xloc.bar_time` object on one is dropped, never guessed.
 * @param {{fg: string|null, bg: string|null}} [opts.theme]  the chart's own
 *                  colours (`objectTheme.js::chartThemeOf`). A colour the script
 *                  wrote as `chart.fg_color` / `chart.bg_color` becomes that
 *                  chart's colour here; with no theme — or one that cannot answer
 *                  (a gradient background) — the slot has no colour of its own and
 *                  takes its default, exactly as an uncarried colour does.
 * @param {number} [opts.pineVersion]  the script's Pine version, where the
 *                  program states one (`objectDefaultsFor`): the default colours
 *                  TradingView draws for an object the script left uncoloured.
 * @param {boolean} [opts.readableText]  ⭐ (2026-12-12) a JavaScript indicator's drawings: text that named no
 *                  colour takes an ink that reads on what is under it (`objectTextContrast.js`), never Pine's
 *                  default. ⛔ Never set for a Pine script, whose unset text is TradingView's.
 * @param {boolean} [opts.tablePanel]  ⭐ (2026-12-12) a table of UCT's own lanes sits on a panel (`objectTableLook.js`)
 * @returns {{lines, labels, boxes, tables, fills, dropped, counts}}
 */
export function toRenderState(live, opts = {}) {
  const clock = makeBarClock(opts.bars || [], opts.tf)
  const theme = opts.theme || null
  /** A colour as it is drawn on THIS chart: a theme reference resolved, or the
   *  fallback where the chart cannot answer it; anything else untouched. */
  const paint = (c, fallback) => {
    if (!isThemeColour(c)) return c
    const drawn = resolveThemeColour(c, theme)
    return drawn === undefined ? fallback : drawn
  }
  const lines = []
  const labels = []
  const boxes = []
  const tables = []
  const fills = []
  const polylines = []
  const dropped = { line: 0, label: 0, box: 0, table: 0, linefill: 0, polyline: 0 }
  // ⭐⭐ P2b — THE DROPS THAT ARE OURS, NOT THE SCRIPT'S. `dropped` also counts an
  // object whose coordinate is `na` — TradingView holds those and draws nothing
  // either (zero-lag's warming boxes, multi-tf S&D's 504 `box.new(na, …)`). What
  // TradingView DOES draw and this chart does not is a finite coordinate no bar
  // here can place, or a text the run withheld: those, and only those, are counted
  // here, and they are what the member's drawing note discloses
  // (`objectRenderNotice.js`).
  const unplaced = { line: 0, label: 0, box: 0, cell: 0, linefill: 0, polyline: 0 }
  const unplacedIds = new Set()
  /** A finite coordinate the clock could not place (an `na` one is the script's). */
  const lost = (value, x) => x === null && num(value) !== null
  const byId = new Map()
  const extremeAt = barExtremes(opts.bars)

  const defaults = objectDefaultsFor(opts.pineVersion)
  const auto = opts.readableText === true
  for (const o of live || []) {
    const base = defaults[o.family] || {}
    const p = { ...base, ...o.props }
    for (const k of THEME_SLOTS[o.family] || []) p[k] = paint(p[k], base[k])
    if (o.family === 'line') {
      const x1 = xOf(p.x1, p.xloc, clock)
      const x2 = xOf(p.x2, p.xloc, clock)
      const y1 = num(p.y1)
      const y2 = num(p.y2)
      if (x1 === null || x2 === null || y1 === null || y2 === null) {
        dropped.line += 1
        if (y1 !== null && y2 !== null && (lost(p.x1, x1) || lost(p.x2, x2))
            && num(p.x1) !== null && num(p.x2) !== null) { unplaced.line += 1; unplacedIds.add(o.id) }
        continue
      }
      const row = {
        id: o.id, x1, y1, x2, y2, extend: p.extend, color: p.color, style: p.style, width: p.width,
        bx1: barOf(p.x1, p.xloc), bx2: barOf(p.x2, p.xloc), ...onPrice(p),
      }
      lines.push(row)
      byId.set(o.id, row)
    } else if (o.family === 'label') {
      const x = xOf(p.x, p.xloc, clock)
      const y = num(p.y)
      if (x === null) { dropped.label += 1; if (lost(p.x, x)) unplaced.label += 1; continue }
      // ⛔ A WITHHELD TEXT (`null`, the object runtime's answer when no capture
      // pins what the vendor draws — `pineTextFormat.js`) IS NOT DRAWN, and nor
      // is the label it belongs to: an empty bubble where the vendor shows a
      // number is a wrong picture, not a partial one.
      if (p.text === null) { dropped.label += 1; unplaced.label += 1; continue }
      labels.push({
        id: o.id,
        x,
        bx: barOf(p.x, p.xloc),
        // ⭐ `yloc.abovebar`/`belowbar` ANCHOR TO THE BAR, not to a price, and
        // the adapter needs to know which — so `y` may legitimately be null.
        y: p.yloc === 'price' ? y : null,
        yloc: p.yloc,
        ...(p.yloc === 'price' ? {} : { at: extremeAt(x, p.yloc) }),
        text: p.text === undefined || p.text === null ? '' : String(p.text),
        style: p.style,
        color: p.color,
        textcolor: auto && !o.props.textcolor ? readableInk(labelLayers(p.style, p.color), theme) : p.textcolor,
        size: p.size,
        ...(typeof p.text_font_family === 'string' && p.text_font_family !== 'default' ? { text_font_family: p.text_font_family } : {}),
        textalign: p.textalign,
        ...(p.tooltip ? { tooltip: String(p.tooltip) } : {}),
        // ⭐ P2 — `text_formatting` (`bold` / `italic` / `bold_italic`), as a cell's.
        ...(typeof p.text_formatting === 'string' && p.text_formatting !== 'none'
          ? { text_formatting: p.text_formatting } : {}),
        ...(p.pill === true ? { pill: true } : {}),
        ...(p.figure && typeof p.figure === 'object' ? { figure: p.figure } : {}),   // (2027-01-01) `bar.shape`
        // ⭐ (2026-12-19, DRW-07) a nudge in screen pixels from its point (a JavaScript program's `offsetX` / `offsetY`)
        ...(Number.isFinite(p.offset_x) && p.offset_x !== 0 ? { offset_x: p.offset_x } : {}),
        ...(Number.isFinite(p.offset_y) && p.offset_y !== 0 ? { offset_y: p.offset_y } : {}),
        ...onPrice(p),
      })
    } else if (o.family === 'box') {
      const left = xOf(p.left, p.xloc, clock)
      const right = xOf(p.right, p.xloc, clock)
      const top = num(p.top)
      const bottom = num(p.bottom)
      if (left === null || right === null || top === null || bottom === null) {
        dropped.box += 1
        if (top !== null && bottom !== null && (lost(p.left, left) || lost(p.right, right))
            && num(p.left) !== null && num(p.right) !== null) unplaced.box += 1
        continue
      }
      if (p.text === null) { dropped.box += 1; unplaced.box += 1; continue }   // a withheld text — see the label arm
      // ⛔⛔ `Math.min` ON A TIME IS ARITHMETIC, AND A DAILY TIME IS A STRING.
      // ⚰️ `Math.min("2026-09-04", "2026-08-01")` is `NaN`, so every box on a
      // daily chart came out with `left = right = NaN` and painted 59,000 px off
      // the pane — the same class of bug as the clock above, one line further on,
      // and invisible for the same reason: every unit fixture uses numeric times.
      // Ordering is decided on the CLOCK's epoch and the values are passed
      // through untouched.
      const [lo, hi] = clock.orderTimes(left, right)
      const swapped = lo !== left
      const bl = barOf(p.left, p.xloc)
      const br = barOf(p.right, p.xloc)
      boxes.push({
        id: o.id,
        ...onPrice(p),
        left: lo,
        right: hi,
        bleft: swapped ? br : bl,
        bright: swapped ? bl : br,
        // ⭐ TOP IS THE HIGHER PRICE. Pine lets an author pass them either way
        // round and draws the same box; normalising here means the adapter never
        // has to, and a zero-height box stays zero-height rather than inverting.
        top: Math.max(top, bottom),
        bottom: Math.min(top, bottom),
        extend: p.extend,
        ...(p.bar_wide === true ? { bar_wide: true } : {}),
        border_color: p.border_color,
        border_width: p.border_width,
        border_style: p.border_style,
        bgcolor: p.bgcolor,
        // ⭐ UIE PHASE 2 (M5) — and where in the box the author put it
        ...(p.text ? { text: String(p.text),
          text_color: auto && !o.props.text_color ? readableInk([p.bgcolor], theme) : p.text_color, text_size: p.text_size,
          text_halign: p.text_halign, text_valign: p.text_valign, ...(p.text_wrap === 'auto' ? { text_wrap: 'auto' } : {}),
          ...(typeof p.text_formatting === 'string' && p.text_formatting !== 'none'
            ? { text_formatting: p.text_formatting } : {}),
          ...(typeof p.text_font_family === 'string' && p.text_font_family !== 'default' ? { text_font_family: p.text_font_family } : {}) } : {}),
      })
    } else if (o.family === 'table') {
      const shown = [...(o.cells || [])].filter((c) => {
          if (c.props.text !== null) return true
          dropped.cell = (dropped.cell || 0) + 1
          unplaced.cell += 1
          return false
        }).sort((x, y) => (x.row - y.row) || (x.col - y.col))
      const table = {
        id: o.id,
        position: p.position,
        bgcolor: p.bgcolor,
        frame_color: p.frame_color,
        frame_width: p.frame_width,
        border_color: p.border_color,
        border_width: p.border_width,
        // ⭐ ROW-MAJOR, ALWAYS. The runtime already emits cells sorted, but the
        // render state is the contract an ADAPTER reads and a Builder may one
        // day produce — so it fixes the order itself rather than inheriting one
        // producer's habit. A table whose row order depends on which cell the
        // author happened to write first is not a table.
        // ⛔ A cell whose text is withheld (`null`) is not drawn — the cell IS its
        // text. Counted under `dropped.cell`, present only when it happened.
        cells: shown.map((c) => ({
          col: c.col,
          row: c.row,
          text: c.props.text === undefined || c.props.text === null ? '' : String(c.props.text),
          text_color: paint(c.props.text_color, undefined)
            ?? (auto ? readableInk([p.bgcolor, paint(c.props.bgcolor, undefined)], theme) : defaults.cell.text_color),
          text_size: c.props.text_size,
          text_halign: c.props.text_halign,
          text_valign: c.props.text_valign,
          bgcolor: paint(c.props.bgcolor, undefined),
          // ⭐ `'bold'` | `'italic'` | `'bold_italic'` | `'none'` | undefined —
          // the translator's canonical spelling, passed through untouched. ⛔ IT
          // IS NOT RE-DERIVED HERE. This layer is the CONTRACT an adapter reads;
          // if it re-read the flags it would be a second authority over one
          // value, and the two would disagree the first time the canonical
          // ordering changed.
          text_formatting: c.props.text_formatting,
          ...(typeof c.props.text_font_family === 'string' && c.props.text_font_family !== 'default' ? { text_font_family: c.props.text_font_family } : {}),
          // ⭐ ENGINE 152 — per cent of the pane (`pineTable.js`); 0, the default, is the cell's own size
          ...(c.props.width > 0 ? { width: c.props.width } : {}),
          ...(c.props.height > 0 ? { height: c.props.height } : {}),
          // ⭐ `table.merge_cells` — present only on a merged top-left cell.
          ...(c.props.colspan > 1 ? { colspan: c.props.colspan } : {}),
          ...(c.props.rowspan > 1 ? { rowspan: c.props.rowspan } : {}),
          // ⭐ (2026-12-30) a small chart or a gauge in the cell (`tableCellDrawing.js` draws it): a JavaScript table's only
          ...cellDrawing(c.props, paint),
        })),
      }
      if (opts.tableName) table.name = opts.tableName      // said in the table when it cannot stay in its indicator's pane
      tables.push(opts.tablePanel === true ? withTableLook(table, shown.map((c) => c.props), theme, opts.tablePosition, o.props || {})
        : opts.tablePosition ? { ...table, position: opts.tablePosition } : table)
    } else if (o.family === 'linefill') {
      // ⛔ A FILL WITHOUT BOTH ITS LINES IS NOT A FILL. If either reference has
      // been deleted or was dropped for a bad coordinate, this is dropped too —
      // a one-edged band is a shape the author never drew.
      const a = p.line1 && p.line1.__ref ? byId.get(p.line1.__ref) : null
      const b = p.line2 && p.line2.__ref ? byId.get(p.line2.__ref) : null
      if (!a || !b) {
        dropped.linefill += 1
        const refs = [p.line1, p.line2].map((r) => (r && r.__ref) || null)
        if (refs.some((id) => id !== null && unplacedIds.has(id))) unplaced.linefill += 1
        continue
      }
      // (2026-12-16) `wedge` (the JavaScript lane's own, never a Pine script's): shaded only as far as the two lines' crossing
      fills.push({ id: o.id, a: a.id, b: b.id, color: p.color, ...(p.wedge === true ? { wedge: true } : {}) })
    } else if (o.family === 'polyline') {
      // ⭐⭐ ENGINE 102 — a polyline is its points, in the order the script gave them. ⛔ ONE POINT
      // THIS CHART CANNOT PLACE DROPS THE WHOLE SHAPE: a path that skips a vertex (or a fill that
      // closes across the gap) is a shape the author never drew. An `na` point is the script's.
      const pts = Array.isArray(p.points) ? p.points : []
      const placed = pts.map((q) => ({ x: xOf(q.x, p.xloc, clock), y: num(q.y), bx: barOf(q.x, p.xloc) }))
      if (pts.length < 2 || placed.some((q) => q.x === null || q.y === null)) {
        dropped.polyline += 1
        if (pts.length >= 2 && pts.every((q, i) => num(q.y) !== null && num(q.x) !== null)
            && placed.some((q, i) => lost(pts[i].x, q.x))) unplaced.polyline += 1
        continue
      }
      polylines.push({
        id: o.id, ...onPrice(p), points: placed, curved: p.curved === true, closed: p.closed === true,
        line_color: p.line_color, fill_color: p.fill_color, line_style: p.line_style, line_width: p.line_width,
      })
    }
  }

  // ⭐ UIE PHASE 3 (M3B) — the bars this state was built on, by their first and last two
  // times: what the painter measures bar spacing from to place an off-axis endpoint
  const bars = opts.bars || []
  const nb = bars.length
  const frame = nb >= 2 ? { n: nb, first: bars[0].t, second: bars[1].t, prev: bars[nb - 2].t, last: bars[nb - 1].t }
    : null
  return {
    // drawn as TradingView draws a Pine script's (`pineDrawings.js`)
    ...(opts.pineLook === true ? { pine: true } : {}),
    ...(opts.behind === true ? { behind: true } : {}),
    lines,
    labels,
    boxes,
    tables,
    fills,
    polylines,
    frame,
    dropped,
    unplaced,
    counts: {
      line: lines.length,
      label: labels.length,
      box: boxes.length,
      table: tables.length,
      linefill: fills.length,
      polyline: polylines.length,
    },
  }
}
