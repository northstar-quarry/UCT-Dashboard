// ── PAINT LOG (2026-11-19): every `updateChart` pass, its plan, in a 120-entry ring on
// `window.__uctPaints`, so a live measurement can count how many FULL repaints a ticker
// switch costs (a full pass re-sets every series). Read-only diagnostics; nothing reads it.
//
// ⭐ (2026-11-23) THE SAME RECORD FEEDS THE SWITCH-SPEED INSTRUMENT (lib/switchSpeed.js). A chart that is a
// member of a linked group paints under an IDENTITY (`PaintMemberContext`, provided by ChartWidget: the token
// its handoff registered with the group), and each of its passes is handed to ONE listener, which uses it to
// know when every chart of a group has drawn a new symbol. A chart with no identity (every other host) hands
// nothing; with no listener nothing is called. Read by no rendering decision.
import { createContext } from 'react'
import { COVER_ROWS } from '../../data/barStore/coverRows'
import { memberViewDate } from './viewDate'
import { normTf } from '../../data/barStore/types'
import { sessionRows } from './historyLookback'

/** The identity a chart paints under (an opaque token), or null: this chart is no group's member. */
export const PaintMemberContext = createContext(null)

// ⭐ (2026-11-27, owner: "it loads a small portion of the candles right away and then shortly after the rest") THE VIEW
// A MEMBER SHOWS. The chart painting under a member identity writes the logical width it shows (bars across the plot, the
// right margin included) on every visible-range change, and the member's switch reads it: a new symbol's first paint
// must already hold the bars that view will show (hooks/useSymbolHandoff `viewNeed`). Kept per identity, weakly.
const _views = new WeakMap()
// (2026-11-28) the members that wrote a view, held weakly, with the timeframe they draw and their board's visibility
// handle, so the widest SHOWN view of a timeframe can be read (pageViewNeed)
const _viewMembers = new Set()
const _viewMeta = new WeakMap()
/** A view's timeframe: a native code's one spelling, a custom code ('240') as it is, never its base's. */
const _tfOf = (tf) => (tf == null ? null : normTf(tf) ?? String(tf))
/** The chart painting under `member` shows `span` bars across (the right margin included); `tf`: the timeframe it draws,
 *  `shown()`: is its board on screen now (absent: shown). */
export function noteMemberView(member, span, { tf = null, shown = null } = {}) {
  if (member && typeof member === 'object' && Number.isFinite(span) && span > 0) {
    if (!_views.has(member) && typeof globalThis.WeakRef === 'function') _viewMembers.add(new globalThis.WeakRef(member))
    _views.set(member, span)
    _viewMeta.set(member, { tf: _tfOf(tf), shown })
  }
}
/**
 * ⭐ (2026-11-28, the zoomed-out tc flip profile: 3 of 13 presses refused 'view-short', the row ahead's hidden chart holding
 * 1,635-4,201 rows under an 8,799-bar zoomed-out view) THE ROWS THE WIDEST SHOWN VIEW OF TIMEFRAME `tf` NEEDS (viewNeed of
 * every member drawing `tf` whose board is on screen, at least COVER_ROWS): what the rows ahead at `tf` must hold for a
 * flip to show them as the front shows its own (prefetch createNeighborHold `deepen`). ⛔ (review of #3137) Never another
 * timeframe's view (a zoomed-out D chart says nothing about 5m rows) nor a hidden board's (a kept board nobody sees).
 */
/** (tests) forget the members that wrote a view */
export function __resetPageViewForTests() { _viewMembers.clear() }
export function pageViewNeed(tf) {
  let need = COVER_ROWS
  const want = _tfOf(tf)
  for (const ref of _viewMembers) {
    const m = ref.deref()
    if (!m) { _viewMembers.delete(ref); continue }
    const meta = _viewMeta.get(m)
    if (!meta || meta.tf == null || meta.tf !== want) continue
    if (typeof meta.shown === 'function') { let on = true; try { on = !!meta.shown() } catch { on = false } if (!on) continue }
    need = Math.max(need, viewNeed(m))
  }
  return need
}
/** The logical width the chart painting under `member` last showed, or null (none written yet). */
export function memberViewSpan(member) {
  return member && typeof member === 'object' ? (_views.get(member) ?? null) : null
}
// ⭐ (2026-12-26, R5) HOW FAR BACK OF ITS LEFT EDGE THE MEMBER'S CHART READS (chart/historyLookback historyLookbackOf, written by
// the SHOWN chart, StockChart): a number of rows, or absent / null for "unknown". Kept per identity, weakly, as the view is.
const _lookbacks = new WeakMap()
/** The chart painting under `member` reads `rows` back of its view's left edge (null: it cannot say). */
export function noteMemberLookback(member, rows) {
  if (!member || typeof member !== 'object') return
  if (Number.isFinite(rows) && rows >= 0) _lookbacks.set(member, rows); else _lookbacks.delete(member)
}
/** The rows the chart painting under `member` reads back of its left edge, or null (never written, or unknown). */
export function memberLookback(member) {
  return member && typeof member === 'object' ? (_lookbacks.get(member) ?? null) : null
}
/** The rows the default view assumes besides its visible bars: the longest average's lookback and a margin (COVER_ROWS
 *  is ~200 visible bars plus these). */
export const VIEW_LOOKBACK_ROWS = COVER_ROWS - 200
/**
 * ⭐⭐ (2026-11-27, owner: "I type a random stock and it loads a small portion of the candles right away and then shortly
 * after it loads the rest. That jumpiness is horrible.") THE ROWS A FIRST PAINT NEEDS: what the view this member shows
 * will draw (its logical width, the right margin included: memberViewSpan) plus the lookback the averages draw from, and
 * never fewer than COVER_ROWS (the default view). A view zoomed out to 425 bars needed ~825 rows, and the fixed 600
 * painted it short. Read by the switch (hooks/useSymbolHandoff) and the double buffer's flip (useDoubleBuffer).
 */
export function viewNeed(member, tf = null, nowMs = Date.now()) {
  const span = memberViewSpan(member)
  // (R5: the floor of a narrow intraday view whose chart's lookback is known, viewNeedOfSpan `relax`; never at a member date:
  // a dated intraday view reads a window sized on this number, coverRows windowReadRows)
  const base = viewNeedOfSpan(span, memberViewDate(member) ? null : { tf, lookback: memberLookback(member) })
  // ⛔⛔ (2026-11-28, cloud A/B 46156650194: a dated typed D flip painted the cover page, framed at its EARLIEST bars, and
  // jumped -3,208 bars to the date when the deep history landed) AT A DATE, A D/W/M VIEW DRAWS THE ROWS FROM THE NEWEST BACK
  // THROUGH THE DATE'S FRAME: the plain key is read at a date (only intraday reads a window there), so its first paint
  // needs every row from now back to the date, plus the frame's width and the lookback. Counted on the calendar (weekdays,
  // weeks, months): a little over the trading rows (holidays), so a series short of it waits for its deep join's
  // "nothing more is coming" rather than paint a frame the deep rows then move.
  const d = tf != null ? memberViewDate(member) : null
  const unit = DATE_UNIT_MS[String(tf)]
  if (!d || !unit || !(d.rightMs < nowMs)) return base
  const since = String(tf) === 'D' ? _weekdaysBetween(d.rightMs, nowMs) : Math.ceil((nowMs - d.rightMs) / unit)
  return Math.max(base, since + rowsLeftOfDate(span || d.width))   // (the span this view shows: a date set on another timeframe counts its width in that one's bars)
}
/** The rows a view `span` bars across (the right margin included) draws: its width plus the lookback the averages draw
 *  from, never fewer than COVER_ROWS (the default view); no width known: COVER_ROWS. ONE rule for the symbol switch
 *  (viewNeed) and a timeframe press onto D/W/M (useBarSnapshotBars, the view-short hold).
 *
 *  ⭐ (2026-12-26, the rig's R5: `hold prep:short:561/600`, ~100 switches of 200-1,200 ms, 60m panes 65 bars across) ...AND
 *  THE FLOOR IS LIFTED ONLY WHERE NOTHING DRAWN COULD MOVE. `relax` = `{ tf, lookback, session }`: on a native intraday timeframe
 *  (RELAX_TFS) whose chart says how far back of its left edge it reads (chart/historyLookback: `lookback`, a number no
 *  larger than VIEW_LOOKBACK_ROWS), the rows asked are the view's width plus VIEW_LOOKBACK_ROWS, the same 400 rows left of
 *  the edge the default 200-bar view is given, and at least NEWEST_SESSIONS whole sessions back of the newest row (the
 *  marks anchored there: the previous day's high / low / close, the pre-market levels). Never more than without it.
 *  ⛔ (review of #6576 R2, F-A) THE SESSIONS ARE THE TARGET'S, AND AN UNKNOWN TARGET'S ARE THE WIDEST: THE 24-HOUR DAY.
 *  `session` (historyLookback sessionRows kind) is the kind of the rows the view will draw: the chart's own view-short rules
 *  know their symbol (useBarSnapshotBars viewNeedRelaxOf: 'allDay' for a coin, else 'extended', the widest equity day);
 *  the switch (viewNeed) does not know its target (an equity -> BTC switch), so it leaves `session` out and counts
 *  'allDay'. A coin trades 24 hours: two coin days on 5m are 576 rows, and the previous day's lines (computePrevDayLevels,
 *  on by default on every intraday timeframe) read the whole day before the newest from the HELD rows. So:
 *    1m never relaxes (two days are 1,920 / 2,880 rows, over the floor; `Math.min` keeps the floor);
 *    5m asks max(width + 400, 576) at the switch (65 across: 576), and max(width + 400, 384) on an equity chart's own rule;
 *    15m / 30m / 60m ask their width plus 400 (two coin days are 192 / 96 / 48).
 *  A kind sessionRows does not know is the floor.
 *  Everything else (no `relax`, D/W/M, a custom code, no width, a lookback unknown or over 400) is the rule above,
 *  unchanged: the floor is the default view's for a chart that cannot say what it reads. */
export function viewNeedOfSpan(span, relax = null) {
  const base = Number.isFinite(span) && span > 0 ? Math.max(COVER_ROWS, Math.ceil(span) + VIEW_LOOKBACK_ROWS) : COVER_ROWS
  const lb = relax ? relax.lookback : null
  const tf = relax ? _tfOf(relax.tf) : null
  if (!(Number.isFinite(span) && span > 0) || !RELAX_TFS.has(tf) || !(Number.isFinite(lb) && lb >= 0 && lb <= VIEW_LOOKBACK_ROWS)) return base
  const day = sessionRows(tf, relax.session === undefined ? WIDEST_SESSION : relax.session)
  if (!(day > 0)) return base
  return Math.min(base, Math.max(Math.ceil(span) + VIEW_LOOKBACK_ROWS, NEWEST_SESSIONS * day))
}
/** (viewNeedOfSpan `relax`) the native intraday timeframes whose floor a known lookback may lift. */
const RELAX_TFS = new Set(['1', '5', '15', '30', '60'])
/** The session kind counted when the target's is not known (the switch): the widest, a coin's 24-hour day. */
const WIDEST_SESSION = 'allDay'
/** The whole sessions back of the newest row a first paint holds (the previous day's marks need it and today's). */
export const NEWEST_SESSIONS = 2
/** (re-review of #3081) THE ROWS A DATED FRAME DRAWS AT AND BEFORE ITS DATE (the date is the right edge): the frame's width and
 *  the indicators' lookback. One rule: viewNeed adds it to the bars since the date; useBarSnapshotBars counts the held rows
 *  at or before the date against it. */
export function rowsLeftOfDate(width) {
  return Math.ceil(Number.isFinite(width) && width > 0 ? width : 0) + VIEW_LOOKBACK_ROWS
}
const DATE_UNIT_MS = { D: 86400000, W: 7 * 86400000, M: 30.44 * 86400000 }
/** Weekdays after `fromMs` up to and including `toMs` (UTC calendar days). */
function _weekdaysBetween(fromMs, toMs) {
  const days = Math.floor(toMs / 86400000) - Math.floor(fromMs / 86400000)
  if (days <= 0) return 0
  const weeks = Math.floor(days / 7)
  let n = weeks * 5
  const startDow = new Date((Math.floor(fromMs / 86400000) + 1) * 86400000).getUTCDay()
  for (let i = 0; i < days - weeks * 7; i++) { const dow = (startDow + i) % 7; if (dow !== 0 && dow !== 6) n++ }
  return n
}

let _onPaint = null
/** The one listener of member charts' passes: `fn(member, sym, bars, mode, tf)`, or null for none. */
export function onChartPaint(fn) { _onPaint = typeof fn === 'function' ? fn : null }

const _PAINT_LOG_MAX = 120
// (2026-12-09) `hidden`: a pass on a layer nobody sees (the double buffer's shadow, a kept board). Logged with `hidden: true`,
// so a measurement of what the member SAW (the speed rig's "shown") can leave it out; never read by the app.
export function recordPaint(sym, tf, bars, mode, member = null, hidden = false) {
  if (member && _onPaint) {
    try { _onPaint(member, sym, bars, mode, tf) } catch { /* a measurement never costs a paint */ }
  }
  if (typeof window === 'undefined') return
  try {
    const log = window.__uctPaints || (window.__uctPaints = [])
    log.push(hidden ? { at: Math.round(performance.now()), sym, tf, bars, mode, hidden: true } : { at: Math.round(performance.now()), sym, tf, bars, mode })
    if (log.length > _PAINT_LOG_MAX) log.splice(0, log.length - _PAINT_LOG_MAX)
  } catch { /* diagnostics only */ }
}
