// ── BARSTORE CHART BARS (P3-S1, BARSTORE-SPEC.md "P3 slices") ─────────────────────
// The BarStore-backed twin of chart/useLegacyChartBars.js. StockChart picks ONE of the two at
// module load (chart/barStoreSwitch.js `BARSTORE`), so the hook order never changes; both take
// the SAME parameter object and return the SAME 24 bindings.
//
// ⭐ ONE SOURCE. Every bar comes from ONE snapshot (`useBarSnapshot(keyOf({sym, tf, session}))`):
// hydrate (mem → IDB), the network loop (≤ 1 request per key, the lane gate), the live feed and
// persistence are the store's (data/barStore). This hook never reads a cache, never builds a
// URL and never merges two bar sets — it only SELECTS what a snapshot may put on screen:
//
//   status        intraday frame                         live writers
//   empty         nothing (the skeleton)                 —
//   provisional   CONTEXT: the held history minus its    FROZEN (developing channel → null)
//                 last (cached-while-forming) candle
//   context       the snapshot (legacyBars)              live
//   current       the snapshot                           live
//   updating      the snapshot (badge: UPDATING)         live (frozen if the tail is > 8 h old)
//   unavailable   nothing; `data.no_data` (honest note)  —
//
//   D, local copy only (no server answer yet): painted only when the ONE daily paint authority
//   (`marketSession.dailyCachePaintVerdict`, savedAt = the record persist hydrated) says 'ok' —
//   the rule the legacy selector applied to its IDB / mem layers.
//   W / M, the same, where the device serves them (a 2W / 3M on a timeframe press): deviceStore/fresh.savedWmBehind.
//
// The full legacy-selector → rule map (and what is intentionally dropped) is in the P3-S1 PR
// body and docs/architecture/barstore.md §P3-S1.
import { useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo, useSyncExternalStore } from 'react'
import { useBarSnapshot, sameNonBarFields } from '../../data/barStore/useBarSnapshot'
import { barsContentEqual } from './doubleBuffer'
import { rowsLeftOfDate, viewNeedOfSpan } from './paintLog'
import { liveOnCopy } from './liveOnCopy'
import { liveSoonOn } from '../../data/barStore/liveSoonSwitch'
import { windowReadRows, windowDrawnRows, WINDOW_ROWS_STEP } from '../../data/barStore/coverRows'
import { drawnWithLookback, NO_TRIM } from '../../data/barStore/windowLookback'
import { windowHeldPastEnd } from '../../data/barStore/historyFeed'
import { listingStartOf } from './engine/listingSeed'
import { forwardWhileShown, useLayerBoard, boardHiddenNow, whileBoardShown } from './boardVisibility'
import { useLatestCallback } from './latestCallback'
import { getBarStore } from '../../data/barStore/index'
import { ERROR_RETRY_MS, ERROR_RETRY_MAX_MS } from '../../data/barStore/network'
import { legacyBars, legacyDevelopingOf, newestBarIsFormingOf, newestBarUnconfirmedOf } from '../../data/barStore/adapter'
import { prefetch as storePrefetch, viewKeyFor, LAKE_JOIN_WAIT_MS, heldRows, deviceVerdict, deviceTrailOf, deviceRefusalOf, TURN_DRAWN_MS, devWrittenStale, edgeSettled, lakeForView, deviceWarm, tailWarmed, quietDailyPaints, vouchedBy, dayAnswerBehind, askForDisplay } from '../../data/barStore/prefetch'
import { QUIET_GAPS } from '../../data/barStore/quietDaily'
import { fullBarsFor } from '../../utils/barsBackfill'
import { pressLeftWorkOn, pressQuietDaily, pressDayReturnOn } from './pressSwitch'
import { stayOn } from '../../lib/leftWork'
import { deviceStoreKillSeen } from '../../lib/chartSpeed'
import { serverNow } from '../../lib/serverClock'
import { keyOf, parseKey, STATUS, isDateTf, dateLabelToUnix, PERIOD_SEC } from '../../data/barStore/types'
import { deviceDayProvenOf } from '../../data/barStore/status'
import { isNativeTf, fetchTf, resampleSpec, baseBarsFor } from './timeframes'
import { savedWmBehind, inRegularSession } from '../../data/deviceStore/fresh'
import { resolveDailyTodaySeed, useCompareBars } from './useLegacyChartBars'
import { resample, resampleForSpec } from '../../utils/resampleBars'
import { deriveCustomTf, deriveWmFromDaily } from './customTfRows'
import { dailyCachePaintVerdict, isDailyTodayBarStaleForPaint, expectedFormingBar, expectedLatestCompletedBar, classifyIntradayTail } from '../../utils/marketSession'
import { sessionFor } from '../../utils/symbolSession'
import { isRthBar, rthRowCount } from './barTime'
import { createTailPollState, TAIL_CATCHUP_MAX_TRIES } from '../../utils/intradayTailPoll'
import { timingMark } from '../../utils/intradayTiming'
import { PREFETCH_WINDOWS, prefetchTargetBars } from '../../utils/historyPrepend'
import { HANDOFF_HANG_MS } from '../../hooks/handoffBudget'
import { forcedCommitUntil } from '../../hooks/forcedCommit'
import { deviceDiagOn, noteDeviceSwitch } from '../../data/deviceStore/diag'

/** How long a member rests on a symbol (after the background warm starts) before its other intraday
 *  timeframes' lake depth loads: a scan past a row never pays for it. */
export const LAKE_WARM_DWELL_MS = 2500

const INTRADAY = new Set(['1', '5', '15', '30', '60'])
const PRIOR_SESSION_S = 8 * 3600
const PAINTS = new Set([STATUS.CONTEXT, STATUS.CURRENT, STATUS.UPDATING])
// (2026-11-28) how the timeframe presses' right edges were settled, for the speed rig (`window.__uctTfEdge`): counted once
// per press (per key a timeframe switch lands on): `current` (no hold: the copy was current), `closed` / `live` (released by
// proof, prefetch edgeSettled), `vouched` (a witness's word, prefetch vouchedBy), `asked` (held for the answer)
const _tfEdge = { current: 0, closed: 0, live: 0, vouched: 0, asked: 0 }
if (typeof window !== 'undefined') window.__uctTfEdge = _tfEdge
function _noteTfEdge(seen, key, wait, proof) {
  if (!key) { seen.current = null; return }
  if (seen.current === key) return
  seen.current = key
  if (!wait) _tfEdge.current += 1
  else if (proof === 'closed') _tfEdge.closed += 1
  else if (proof === 'live') _tfEdge.live += 1
  else if (proof) _tfEdge.vouched += 1
  else _tfEdge.asked += 1
}
// (2026-12-02) the timeframe presses whose hold RAN TO ITS BOUND (TF_SWITCH_EMPTY_HOLD_MS), for the speed rig and a member's
// console (`window.__uctTfHold`): the bound is a last-resort guard, so every time it fires is counted with what it held
// for. `last`: the newest 16, `key|why|ms` (why: `empty` | `rows<n>`, `+behind`, `+short`, `+answered` | `+unanswered`).
const _tfHold = { bound: 0, last: [] }
if (typeof window !== 'undefined') window.__uctTfHold = _tfHold
/** A press's hold reached its bound: counted (`tfHoldStats`). Never throws. */
function _noteTfHoldBound(key, why, ms) {
  try {
    _tfHold.bound += 1
    _tfHold.last.push(`${key}|${why}|${Math.round(ms)}`)
    if (_tfHold.last.length > 16) _tfHold.last.shift()
  } catch { /* a count only */ }
}
/** How often a timeframe press's hold ran to its bound on this page, and the newest of them (diagnostics, rails). */
export function tfHoldStats() { return { bound: _tfHold.bound, last: _tfHold.last.slice() } }
// ⭐ (2026-12-11, the market-hours sweep: 10 grid timeframe presses late at 124-290 ms, and not one of them left a record of
// why) A TIMEFRAME PRESS'S OWN DEVICE-DIAG RECORD (deviceStore/diag.js), the symbol switch's (useSymbolHandoff
// noteDeviceSwitch) fields where they mean the same thing: `route` 'tf-press'; `pre` the device rule's verdict on the key
// while no server answer held it (prefetch.deviceVerdict, peekOnly: this reads, it never re-reads); `hold` the rules of this
// hook that kept the press's rows off the screen in its LAST held render, space-separated: first why no rows were chosen
// ('device-refused' | 'daily-refused' | 'nothing'), then each hold ('edge' | 'lake' | 'empty:<why>' | 'session' | 'gapped' |
// 'draws-none' | 'forced'); null when it painted in its own render;
// `painted` what the first frame was built from ('device' | 'server' | another store source; 'none' when left unpainted);
// `shown` performance.now() of that first frame's commit; `join` prefetch.deviceTrailOf then. FOR A TESTER ONLY
// (deviceDiagOn, read once per page): a member's page never builds one. Decides nothing.
let _pressDiagOn = null
const _pressDiag = () => {
  if (_pressDiagOn == null) { try { _pressDiagOn = deviceDiagOn() } catch { _pressDiagOn = false } }
  return _pressDiagOn
}
/** Tests: read the debug key again on the next press. */
export function __resetTfPressDiagForTests() { _pressDiagOn = null }
/** The press's device-rule verdict now (peekOnly), or null. Never throws. */
function _pressVerdict(sym, tf, opts) {
  try { return deviceVerdict(sym, tf, { ...opts, peekOnly: true }) } catch { return null }
}
/** What the store's entry would paint from: the device rule's `held` naming (a device copy an answer joined is 'server'). */
function _pressSource(snap) {
  if (!snap) return 'none'
  return snap.source === 'device' ? (snap.restSeen ? 'server' : 'device') : String(snap.source || 'unknown')
}
/**
 * ⭐ (2026-12-02) IS A HELD D / W / M SERIES THE SYMBOL'S WHOLE HISTORY, PROVED WITHOUT ASKING? True only when the server
 * says the deep daily history itself starts on the first trade date (`history_from_first_trade`, api/services/
 * ticker_ipo.py: the deep read exhausted, its earliest bar that very day) AND the series' FIRST bar holds that day
 * (engine/listingSeed `listingStartOf`: the day itself on D, its week on W, its month on M). Nothing older exists to join,
 * however few rows follow, so a press onto a young listing needs no "nothing more is coming" to paint.
 * ⛔ `first_trade_final` IS NOT THAT PROOF (review of #3665): it is true on every resolved decision, the fallback to the
 * vendor's raw `list_date` included (a reused ticker or a relisting whose history is OLDER than it). A page of such a
 * symbol that happened to start in the listing period would have been painted short as "whole".
 * Anything else (no listing read, no such fact, a first bar outside that period, numeric keys) is false: the deep
 * history decides, as before. Pure. Never throws.
 */
export function wholeFromListing(rows, tf, ipo) {
  try {
    if (!ipo || ipo.history_from_first_trade !== true) return false
    const day = typeof ipo.first_trade_date === 'string' ? ipo.first_trade_date.trim() : ''
    return !!day && listingStartOf({ bars: rows, tf: String(tf), listDate: day })
  } catch { return false }
}
/** (lead's rule on #3381) How long a first paint short of its view must stay DUE before "Loading full history…" shows: a
 *  normal lake / deep join lands well inside it, so the note never flashes on a common path. */
export const FIRST_NOTE_DELAY_MS = 800
/** (#3034) How long a chart shows a cut short D/W/M key as loading before it says the full history could not be loaded. */
export const CUT_SHORT_GIVE_UP_MS = 15000
/** How long a chart must rest on (symbol, timeframe) before its older history starts loading. */
export const DEEP_ARM_MS = 250
/** (2026-12-10) How long a chart must rest on a DAILY chart before its W and M are read from the device (below). */
export const WM_IDLE_READ_MS = 150
/** How often one older-history window is asked again after an error / a `filling` answer. */
export const DEEP_RETRIES = 3

/** The store key a chart reads, or null when it reads none (override, economic, no symbol).
 *  The key itself is the facade's ONE view-key function (prefetch.viewKeyFor), so a handoff
 *  prepare for this pane (same showExtended) names exactly this key. */
export function chartKeyFor({ sym, resolvedTf, showExtended, replayCutoff, hasOverride, viewWindow = null }) {
  if (!sym || !resolvedTf || hasOverride) return null
  const custom = !isNativeTf(resolvedTf)
  // Replay, INTRADAY: the window ENDING at the cutoff (`to=` its ET date; noon UTC is that ET date) —
  // an intraday set ending today holds only recent sessions, so an old cutoff needs its own window.
  // ⭐ D/W/M READ THE PLAIN KEY (2026-11-20). Its full-depth set already holds every bar up to any
  // cutoff, and StockChart cuts every bar after `replayCutoff`. The windowed key was a SECOND copy
  // of the same bars that no list warm held: each Breadth drill flip in replay waited on its own
  // 12,500-bar `to=` request (~1 s on production), and a Grid of them asked ~15 at once, which
  // stalled the web server for 6-12 s (measured on production). Replay now scans exactly like
  // the plain view.
  const to = (replayCutoff && !custom && !isDateTf(resolvedTf))
    ? dateLabelToUnix(String(replayCutoff).slice(0, 10)) + 43200 : null
  // ⭐ (owner, 2026-11-27: the date the member went to) an INTRADAY chart anchored at a past date reads the window ending
  // there (`viewWindow`: viewWindowOfDate / chart/viewDate.js viewWindowFor, the switch's range-at-date request), as a
  // replay does: the newest-N rows of the plain key reach ~3 years back. A replay's own window wins; D/W/M keep the
  // plain key (their full depth holds every bar back to the listing).
  const vw = !Number.isFinite(to) && viewWindow && Number.isFinite(viewWindow.to) && !custom && !isDateTf(resolvedTf) ? { to: viewWindow.to } : null
  return viewKeyFor(sym, resolvedTf, { showExtended: !!showExtended, window: Number.isFinite(to) ? { to } : vw })
}

/** (2026-12-15, the date jump's hold) Are `prev` and `key` one series at two dates: the same key but for its `@to=` window
 *  (a window and the present, or two windows)? */
export function sameSeriesOtherDate(prev, key) {
  if (typeof prev !== 'string' || typeof key !== 'string' || prev === key) return false
  const base = (k) => { const at = k.indexOf('@to='); return at > 0 ? k.slice(0, at) : k }
  return base(prev) === base(key) && (prev.includes('@to=') || key.includes('@to='))
}

// (the window an intraday chart reads at a past date: chart/viewWindow.js, one rule for every reader)
export { viewWindowOfDate } from './viewWindow'

/**
 * THE developing bar a view paints (P3-S2): snapshot.developing in the legacy shape `{t,o,h,l,c,v}`
 * plus its `devRev`, or null (no server answer yet, but for the stream's own candle: ./liveOnCopy /
 * nothing forming / the view is frozen).
 * A CUSTOM timeframe gets its own forming bucket: the native developing bar folded with the
 * native rows of the same custom bucket (`resampleForSpec`, the base path's own resampler; its
 * bucket key is ≤ every member's `t`, so the members are the base's tail from that key on).
 * @param {object|null} s      the snapshot carrying the developing bar
 * @param {object|null} base   the base snapshot of the same key (its rows: the legacyBars memo)
 * @param {{frozen?: boolean, spec?: object|null}} [view]
 */
export function viewDevelopingOf(s, base, view = {}) {
  if (!(s?.restSeen || liveOnCopy(s)) || view?.frozen) return null
  const d = legacyDevelopingOf(s)
  if (!d) return null
  if (!view?.spec) return { ...d, devRev: s.devRev }
  const k = resampleForSpec([d], view.spec)?.[0]?.t
  if (k == null) return null
  const rows = base ? legacyBars(base) : []
  const before = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a < b : String(a) < String(b))
  let i = rows.length
  while (i > 0 && !before(rows[i - 1].t, k)) i--
  const members = rows.slice(i).filter((r) => before(r.t, d.t))
  const out = resampleForSpec([...members, d], view.spec)
  const last = out?.length ? out[out.length - 1] : null
  return last ? { t: last.t, o: last.o, h: last.h, l: last.l, c: last.c, v: last.v, devRev: s.devRev } : null
}

/**
 * ⛔ (review of #3744: a STALE CANDLE from #3753) DOES THE CHART DRAW THE STORE'S BASE `nb` WHEN IT RENDERED `base`? The
 * same snapshot, or one equal to it in everything a chart draws: the bars by value (barsContentEqual, the flip's own
 * proof, memoised per pair) and every other compared field (useBarSnapshot sameNonBarFields, the deferred catch-up's own
 * proof). A flip that proved both defers its catch-up (boardVisibility forwardWhileCurrent `sameAsShown`), so the chart
 * keeps rendering `base` while the store's base is `nb`, a new revision of the same data (a tail answer restating the
 * rows, a seriesRev / historyRev / restFrom change). The developing channel took only a flush of the base it rendered
 * (`baseRev`), so every tick from the press until the catch-up ran (after the paint and input quiet, up to
 * HIDDEN_GATE_MAX_MS) was dropped: the newest candle stood still. A base that draws the same is the same base to it.
 */
const _drawnBaseMemo = new WeakMap()   // base -> { nb, same }
export function drawsSameBase(base, nb) {
  if (!base || !nb) return false
  if (base === nb) return true
  if (base.key !== nb.key) return false
  const m = _drawnBaseMemo.get(base)
  if (m && m.nb === nb) return m.same
  const same = sameNonBarFields(base, nb) && barsContentEqual(legacyBars(base), legacyBars(nb))
  _drawnBaseMemo.set(base, { nb, same })
  return same
}

/** Does the developing channel take the flush `s` for the chart that rendered `base` (of `key`)? The base it rendered;
 *  or the store's current base, when `s` belongs to it and it draws the same (drawsSameBase). Anything else is left to
 *  the render that brings its base. */
export function devFlushTakes(base, s, key, store) {
  if (!base || !s || base.key !== key || s.key !== key || !(s.restSeen || liveOnCopy(s))) return false
  if (s.baseRev === base.baseRev) return true
  const nb = store?.getBaseSnapshot?.(key)
  return !!nb && nb.baseRev === s.baseRev && drawsSameBase(base, nb)
}

/**
 * ⭐ (2026-12-31, two charts in the session: 21 of 288 switched by click or arrow key and 12 of 48 by timeframe button came up with an
 * older price in their newest candle while the page held the live one, right again 50 to 110 ms later) ...OR A SWAP HAS PROVED WHAT THE
 * CHART DRAWS. The server's answer lands after the hidden chart's last draw, so the store's base is another one, with another newest bar:
 * `devFlushTakes` says no, and the re-render that brings the bar runs after the paint (boardVisibility `deferCatchUp`). But the swap has
 * just compared the drawn rows with that very base (useDoubleBuffer `showsCurrent`): they are the store's but for the newest bar, or
 * further back than the picture reads. So the store's forming candle belongs on them.
 * `swap`: { base, nb }, what the chart rendered and the store's base at the swap. ⛔ Only over the bar it is: a candle that opened since
 * the draw comes with the re-render, which moves the view with it.
 */
export function swapFlushTakes(swap, base, s, key, store) {
  if (!swap || swap.base !== base || s.key !== key || !(s.restSeen || liveOnCopy(s))) return false
  if (s.baseRev !== swap.nb.baseRev || store.getBaseSnapshot(key) !== swap.nb) return false
  const d = legacyDevelopingOf(s)
  return !!d && legacyBars(base)?.at(-1)?.t === d.t
}

/** Daily value sanity of a LOCAL copy's last bar (the legacy `_idbDailyLastInsane`). */
function lastDailyBarInsane(arr) {
  const b = arr?.length ? arr[arr.length - 1] : null
  if (!b) return false
  const o = +b.o, h = +b.h, l = +b.l, c = +b.c
  if (![o, h, l, c].every(Number.isFinite) || o <= 0 || h <= 0 || l <= 0 || c <= 0) return true
  if (h < Math.max(o, c) - 1e-9 || l > Math.min(o, c) + 1e-9) return true
  return Math.abs(o - c) / c > 0.5
}

/** (2026-11-28) How long a timeframe press keeps the frame on screen while the new key holds no rows at all: the symbol
 *  hand-off's own budget (HANDOFF_HANG_MS, hooks/handoffBudget.js), one number for both. */
export const TF_SWITCH_EMPTY_HOLD_MS = HANDOFF_HANG_MS

/**
 * ⛔ (2026-11-30, production rig 46447376873: BCSF D -> 1m painted a kept copy whose tail was 10:20 under a 10:22 forming
 * bucket, then jumped) DOES A PRESS HOLD THE SHOWN FRAME INSTEAD OF PAINTING THIS KEY'S COPY? `answered` alone said "this
 * network life answered" with no time: a key kept alive by a dwell or a linked chart, answered minutes ago and fed by
 * nothing since, read answered and its stale tail painted. Now:
 *   - not answered in this life: the unanswered rules (`unanswered()`: behind the forming bucket, unproven off hours, a
 *     stale forming bar) decide, as before;
 *   - answered, out of session (no forming bucket): settled by that answer, as before;
 *   - answered at or after the start of the bucket BEFORE the forming one (`answeredAt`, the network's last successful
 *     tail answer): fresh, paints at once (a quiet name's tail is the server's truth);
 *   - answered earlier: a KEPT copy. It paints only when its tail reaches the forming bucket minus one; otherwise the
 *     press holds the previous frame for this life's next answer (TF_SWITCH_EMPTY_HOLD_MS bounds it).
 * Pure.
 */
export function keptCopyHeldOnPress({ tail, forming, step, answered, answeredAt, unanswered }) {
  if (!answered) return !!unanswered()
  if (forming == null) return false
  if (Number.isFinite(answeredAt) && Number.isFinite(step) && answeredAt >= (forming - step) * 1000) return false
  return typeof tail === 'number' && Number.isFinite(step) && tail < forming - step
}
/** (review of #3187) The longest the frame on screen is kept on an Extended / Regular hours press whose held rows stop
 *  short of the new session's frontier, waiting for the key's answer in that session (the timeframe press's bound). */
export const SESSION_SWITCH_HOLD_MS = TF_SWITCH_EMPTY_HOLD_MS

/** ⛔ (2026-11-30, the lead: a chart with holes is a wrong chart) Are the rows a press would paint past its bound WHOLE
 *  across the view: no closed session missing at the tail (`classifyIntradayTail` 'gapped'; a tail only behind the clock in
 *  today's session is fine: the forming bar fills in), and within the last `need` rows no regular-session bucket missing
 *  between two rows of one session, unless the server's seals prove that span (a sealed span counts absences as final).
 *  `rows`: legacy rows ({t}) ascending; `snap`: the key's snapshot (its `sealedSpans`). Never throws. */
export function heldRowsWhole(rows, tf, need, snap = null) {
  try {
    if (!Array.isArray(rows) || !rows.length) return false
    const step = PERIOD_SEC[String(tf)]
    if (!Number.isFinite(step)) return true
    const tail = rows[rows.length - 1].t
    if (classifyIntradayTail(tail, String(tf), serverNow()) === 'gapped') return false
    const n = Math.min(rows.length, Math.max(Number(need) || 0, 120))
    const from = rows[rows.length - n].t
    const spans = Array.isArray(snap?.sealedSpans) ? snap.sealedSpans : []
    if (spans.some(([a, c]) => a <= from && c >= tail)) return true
    for (let i = rows.length - n + 1; i < rows.length; i++) {
      const a = rows[i - 1].t, b = rows[i].t
      // one regular session (same day, both in it) with a bucket missing between them
      if (b - a > step && b - a < 8 * 3600 && isRthBar(a) && isRthBar(b)) return false
    }
    return true
  } catch { return false }
}

/** (review of #3081) A dated D/W/M key holds fewer rows at or before the date (`dateUnix`: its day, unix seconds) than the
 *  dated frame draws there (paintLog rowsLeftOfDate: the frame's width and the lookback; the date is the right edge) while
 *  its deep history is still due (store.deepPending): short of the date, more coming. Never throws. */
/** The logical width the chart shows NOW (bars across, the right margin included: what a timeframe press keeps as the new
 *  timeframe's zoom, StockChart `pendingTfReframeRef`), or null (no chart, no view yet). Never throws. */
// ⛔ (2026-12-05) THE WIDTH SURVIVES A BLACK FRAME. A chart with every series empty has no logical range (LWC answers
// null). Since #7318082f1f a switch's black frame empties the engine's moving-average series too, so the range was null
// at the very render that decides "short of its view": the width read as unknown, a short first paint read as whole,
// nobody asked its deep history and no loading note showed (StockChart.tfViewShort R7 / R8, red on master since). The
// member's zoom is the chart's own (its bar spacing) and outlives its rows: with no range, the width is the time
// scale's pixels over its bar spacing, the same bars the range will span once rows are set again.
function _shownWidthOf(chartRef) {
  try {
    const ts = chartRef?.current?.timeScale?.()
    const r = ts?.getVisibleLogicalRange?.()
    let w = r ? r.to - r.from : NaN
    if (!r) {
      const px = ts?.width?.()
      const spacing = ts?.options?.()?.barSpacing
      if (Number.isFinite(px) && px > 0 && Number.isFinite(spacing) && spacing > 0) w = px / spacing
    }
    return Number.isFinite(w) && w > 0 ? w : null
  } catch { return null }
}

function _datedShort(store, key, dateUnix, width) {
  if (!Number.isFinite(dateUnix)) return false
  try {
    const bars = store.peek?.(key)?.bars
    if (!bars?.length) return false
    const end = dateUnix + 43200
    let lo = 0, hi = bars.length                                  // rows at or before the date: the first index after it
    while (lo < hi) { const mid = (lo + hi) >> 1; if (bars[mid].t <= end) lo = mid + 1; else hi = mid }
    if (lo >= rowsLeftOfDate(width)) return false
    return !!store.deepPending?.(key)
  } catch { return false }
}

/** Is the BOARD this layer handle sits on not shown (a kept board, or the workspace away behind another page)? A hidden
 *  slot of a shown board (a double buffer's shadow: its own state hidden, its board visible) answers false. */
function _boardOffNow(vis) {
  if (!vis) return false
  let root = vis
  for (let v = vis; v; v = v.parent) { if (v.away === true) return true; root = v }
  return root.state !== 'visible'
}

/** (review of #6571 R2-1) a study whose lookback rose on a trimmed window: the read it needs waits this long for the lookback
 *  to settle (a dragged period control asks once). The whole answer, when kept, lands at once (`_studyHold`). */
export const STUDY_REREAD_QUIET_MS = 250

export function useBarSnapshotBars({
  sym, resolvedTf, _barsTf, _econId, showExtended, showOvernight = false, isIntraday, breadthSeries, replayCutoff, viewWindow = null,
  // (2026-12-05) a currency pair (ChartPane): warmed on every timeframe a member flips to, like a stock
  roundTheClock = false,
  // (review of #3081) the date box's anchor ('YYYY-MM-DD'): a D/W/M chart at a date is never painted short of it
  anchorDate = null, anchorWidth = null,
  // (2026-12-26, review of #6571 F1) the rows left of the view its drawing reads (historyLookbackOf through windowLookback trimLookback)
  _windowLookback = NO_TRIM,
  compareSymbol, backgroundWarm, deepWarm, barsOverride, barsOverridePending, _liveSane,
  // (`_intradayDeepArmed` / `_setIntradayDeepArmed` are the legacy source's; this one arms by deadline, below)
  _gridQ, instFetcher, _pinnedFull, _overlayActive, barCount,
  axisWidthRatchetRef, barsMutateRef, _timingIdRef, activeTfRef,
  _onScreenSrcRef, _shownTfRef = null, _chartRef = null, tfSwitchHoldRef, _developingBarISO, _effLivePrice,
  // (2026-12-02) the symbol's listing read as the chart holds it (`{ list_date, first_trade_date, first_trade_final }`, the
  // shell's metadata feed), or null: a series that starts at the listing is whole however short (`wholeFromListing`)
  _listingInfo = null,
  _intradayDeepBackfillEnabled, _intradaySmoothSwitchEnabled,
  // P3-S1 review fix 1 — the developing bar's OWN channel (StockChart's refs; the legacy hook
  // ignores them): `_storeDevRef` holds the newest developing bar (legacy shape), and
  // `_storeDevPaintRef.current()` paints it with series.update() (Writer D's re-top).
  _storeDevRef, _storeDevPaintRef,
}) {
  const store = getBarStore()
  const _symU = sym ? sym.toUpperCase() : ''
  const _isCustomTf = !!sym && !isNativeTf(resolvedTf)
  const _customBaseTf = _isCustomTf ? fetchTf(resolvedTf) : null
  // (the view's session start anchors the buckets: 04:00 ET extended, 09:30 regular; the base key is the view's session)
  const _customSpec = useMemo(() => (_isCustomTf ? resampleSpec(resolvedTf, { extended: !!showExtended }) : null), [_isCustomTf, resolvedTf, showExtended])
  const _customBaseIntraday = INTRADAY.has(String(_customBaseTf))
  const _intradayLike = isIntraday || (_isCustomTf && _customBaseIntraday)
  const _overrideArr = Array.isArray(barsOverride) && barsOverride.length > 0
  const _hasOverride = _overrideArr || barsOverridePending || _econId
  const _session = showExtended ? 'eth' : 'rth'

  // ── THE ONE SUBSCRIPTION ──────────────────────────────────────────────────────
  const key = chartKeyFor({ sym, resolvedTf, showExtended, replayCutoff, hasOverride: _hasOverride, viewWindow })
  // The first request's depth is the depth wanted when the key was first read; a deeper ask
  // later (a daily pan, Origin) is an `ensure` below — never a re-subscription, which would
  // restart the key's whole life cycle.
  // ⭐⭐ (2026-12-10, the ticker sweep: a date gone to on a zoomed-out intraday chart showed 494 to 1,152 candles in a view
  // 2,100 to 7,000 bars wide, for good) ...AND A WINDOW IS ASKED FOR THE ROWS ITS VIEW DRAWS. It is read once and never
  // scrolls back, so the first-paint count was all it ever held. (Not `barCount`: after Origin that is 32,000.)
  const _windowDepth = viewWindow && isIntraday && !replayCutoff && anchorWidth > 0 ? windowReadRows(rowsLeftOfDate(anchorWidth), !!showExtended) : 0
  const _wantDepth = _isCustomTf ? (_customBaseIntraday ? 5000 : 6000) : barCount
  // ⛔ (a window, `_windowDepth`) ...NEVER MORE THAN AN ANSWERED WINDOW HOLDS: those rows are painted now, and a deeper read
  // of them would fill in after the paint. (The date box's read-ahead and the switch's prepare ask the view's own count.)
  // ...in whole steps, as every window's read (coverRows windowReadRows): under one step, the first-paint count.
  // ⚡ (2026-12-26, R4) ...and the drawn rows that view needs (coverRows windowDrawnRows): the read lands only those
  // (network `_trimWindow`). Per key, as the depth is: a new value would subscribe the key again.
  // ⛔⛔ (review of #6571, F1) ...RAISED BY THE CHART'S OWN STUDIES' LOOKBACK (`_windowLookback`: windowLookback
  // trimLookback of chart/historyLookback historyLookbackOf; none named: NO_TRIM, the read lands whole). `_drawnNow` is this render's; the subscription keeps
  // the key's first (a study edited later never subscribes the key again: R2's nit), and a rise is `_studyHold`'s (below).
  const _lookback = Number.isFinite(_windowLookback) ? _windowLookback : NO_TRIM
  const _drawnNow = _windowDepth && !_isCustomTf ? drawnWithLookback(windowDrawnRows(rowsLeftOfDate(anchorWidth), !!showExtended), _lookback) : 0
  const _subDrawn = useMemo(() => _drawnNow, [key])  // eslint-disable-line react-hooks/exhaustive-deps
  const _subDepth = useMemo(() => {
    if (!_windowDepth || _isCustomTf) return _wantDepth
    let held = null
    try { held = store.peek?.(key) ?? null } catch { held = null }
    // (2026-12-26) rows that already hold the drawn rows this view needs (a read landed as them: network `_trimWindow`) stand
    // for this read: its own depth, never a shallower one whose read would then land fewer drawn rows than the view draws
    if (held?.restSeen && _subDrawn > 0 && Array.isArray(held.bars) && rthRowCount(held.bars, null, _subDrawn) >= _subDrawn) return _windowDepth
    return held?.restSeen && held.bars?.length ? Math.min(_windowDepth, Math.floor(held.bars.length / WINDOW_ROWS_STEP) * WINDOW_ROWS_STEP) : _windowDepth
  }, [key])  // eslint-disable-line react-hooks/exhaustive-deps
  // ⭐ THE BASE SNAPSHOT (wake 'base', the registry's split notify): this hook — and so the whole
  // StockChart render, legacyBars' O(n) copy, the custom-tf resample, setData of candles /
  // volume / indicators — runs on BASE changes only (closed rows, seal, identity, status). A
  // push frame / tick that moves only the developing bar (devRev) never re-renders the chart;
  // it is painted by the developing-bar channel below with series.update().
  // ⛔ (#3753) A FIELD OF `snap` THIS HOOK RENDERS FROM MUST BE COMPARED by useBarSnapshot's sameNonBarFields
  // (SNAPSHOT_FIELDS_COMPARED): a flip that proved the bars defers the shown chart's catch-up only when every other field
  // is equal too. A new `snap.<field>` read here fails useBarSnapshot.snapshotFields.test.js until it is classified there.
  const snap = useBarSnapshot(key, { depth: _subDepth, session: _session, priority: 'visible', store, wake: 'base', ...(_subDrawn > 0 ? { drawn: _subDrawn } : {}) })
  // ⛔⛔ (2026-12-26, review of #6571 R2-1) A STUDY ADDED TO A DATED CHART THAT LANDED TRIMMED IS NEVER DRAWN ON THE TRIMMED
  // ROWS. Its lookback raised the drawn rows this view needs (`_drawnNow`) past what the landing kept (network
  // `windowShort`): `_studyHold` is true, and the chart draws its studies as they were (StockChart `heldStudies`) until the
  // rows hold them. Before this frame is painted (a layout effect) the landing's whole answer, when it is still kept,
  // lands in this task (network `widenWindow`: no read, no frame between); else a read of the rows the view needs is
  // asked once the lookback is quiet (STUDY_REREAD_QUIET_MS: a dragged period asks once), and the hold ends as it lands.
  // A lookback that falls asks nothing (the rows held already cover it).
  const _studyHold = !!key && _drawnNow > 0 && !!store.windowShort?.(key, _drawnNow)
  useLayoutEffect(() => {
    if (!_studyHold) return undefined
    try { if (store.widenWindow?.(key, _drawnNow)) return undefined } catch { /* asked below */ }
    // ⛔ (review of #6571 R3-1) THE HOLD NEVER OUTLIVES A FAILED READ: a read that fails, is shed (503) or aborts, or
    // settles with the rows still short (a window record has no tick retry), is asked again with the network's error
    // backoff (ERROR_RETRY_MS doubling to ERROR_RETRY_MAX_MS) for as long as the hold stands; the hold ends as the rows land
    // (`_studyHold` turns false on that render, and this effect's cleanup stops the loop). A hook that goes away stops it,
    // a read still in flight then included (`gone`).
    let h = null
    let gone = false
    let tries = 0
    const ask = () => {
      h = null
      if (gone) return
      let p = null
      try {
        if (store.widenWindow?.(key, _drawnNow)) return
        p = store.ensure?.(key, { depth: _windowDepth, drawn: _drawnNow, session: _session, priority: 'visible' })
      } catch { p = null }
      const after = () => {
        if (gone) return   // (rows landed: `_studyHold` turned false and the cleanup set `gone`)
        h = setTimeout(ask, Math.min(ERROR_RETRY_MAX_MS, ERROR_RETRY_MS * 2 ** Math.min(tries++, 8)))
      }
      if (p && typeof p.then === 'function') p.then(after, after)
      else after()
    }
    h = setTimeout(ask, STUDY_REREAD_QUIET_MS)
    return () => { gone = true; if (h != null) clearTimeout(h) }
  }, [key, _drawnNow, _studyHold])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!key || isIntraday || !snap?.restSeen) return
    if (_wantDepth > (snap.depth || 0) && snap.status !== STATUS.UNAVAILABLE) {
      store.ensure(key, { depth: _wantDepth, priority: 'visible', session: _session })
    }
  }, [key, _wantDepth, snap?.restSeen])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── what the snapshot holds, legacy shape (sealed + developing; adapter.legacyBars) ──
  const all = snap ? legacyBars(snap) : null
  const _localOnly = !!snap && !snap.restSeen
  // (bars missing before or after the regular session, under the live candle, in a view that draws them: reducer `extGapFrom`)
  const _extGap = showExtended && _localOnly && snap.extGapFrom != null && snap.deviceRows !== true && PAINTS.has(snap.status)
  const status = _extGap ? STATUS.PROVISIONAL : snap?.status ?? STATUS.EMPTY
  const savedAt = key ? (store.persist?.savedAtOf?.(key) ?? null) : null
  const tailT = all?.length ? all[all.length - 1].t : null

  // ── the daily paint authority for a LOCAL copy ───────────────────────────────
  // ⛔ (2026-11-20) STABLE, as are `mutate` below: StockChart's closures hold what this hook returns, and a
  // function made in this render points at this render's context, which holds `snap` (and through it the
  // store's bars and the legacy copy). Every old StockChart render a closure chain kept alive reached its
  // own old snapshot this way (StockChart.closureChains.test.jsx). One function for the hook's life, calling
  // the newest implementation, reaches only the current render.
  // (2026-12-30) `day`: the day so far on a weekly or monthly chart too, for the price of its open candle (`_withDay`)
  const _resolveDailyTodaySeed = useLatestCallback((day = false) => resolveDailyTodaySeed({ sym, resolvedTf: day === true ? 'D' : resolvedTf, _developingBarISO, _effLivePrice, _liveSane }))
  const _dailyTodaySeed = resolvedTf === 'D' ? _resolveDailyTodaySeed() : null
  // ⭐ REPLAY ON A PAST DAY NEEDS NO CURRENT TAIL (2026-11-20). The verdict below asks "is this
  // copy's right edge current?", which during a session a copy from the last close never is — so
  // a replay chart waited on its own request for bars it would cut off anyway (StockChart hides
  // every bar after `replayCutoff`). A copy that reaches the cutoff day holds everything shown.
  const _replayCovered = !!replayCutoff && typeof tailT === 'string'
    && tailT.slice(0, 10) >= String(replayCutoff).slice(0, 10)
  // ⭐ (2026-12-29) ...UNLESS TODAY HAS NO CANDLE AND THE PAGE CAN SAY SO (data/barStore/quietDaily.js, by its switch): the device's copy
  // is then the whole chart, and the switch shows it by the same function (prefetch.quietDailyPaints). ⛔ Never a blank: the
  // proof is two minutes long, so a chart that has SHOWN this key by it today keeps it while its answer is out (`_quietShownRef`).
  const _quietShownRef = useRef(null)   // `key|copy's newest day` this chart painted by that rule (written after the commit)
  const _dailyLocal = resolvedTf === 'D' && _localOnly && !!all?.length && !_replayCovered
  // (the SERVER'S time, 2026-12-08: `savedAt` is a server-clock stamp, persist's `now` or a device copy's `through`, and
  // the device's own rule reads the same clock, deviceStore/fresh.js: on the member's clock a copy read 48 s older or
  // younger than it was on a clock that far off, and the two rules disagreed)
  const _dailyVerdict = _dailyLocal
    ? dailyCachePaintVerdict(tailT, savedAt, { hasSeed: !!_dailyTodaySeed, breadth: !!breadthSeries }, serverNow()) : 'ok'
  const _quietDaily = QUIET_GAPS.includes(_dailyVerdict) && pressQuietDaily() !== 'off'
    && (_quietShownRef.current === `${key}|${tailT}` || quietDailyPaints(sym))
  const _dailyLocalRefused = _dailyLocal && (
    // ⭐ (2026-12-29) ...unless the build named the device's copy the server's whole daily (a ticker that did not trade in the last
    // session): the one exemption, the switch's too (prefetch.dailyCopyRefused), so the two never disagree
    _dailyVerdict !== 'ok' && !_quietDaily && !deviceDayProvenOf(snap, serverNow()) || lastDailyBarInsane(all))
  // ── ...and for a LOCAL W / M copy (2026-12-10) ───────────────────────────────
  // ⛔ A weekly or monthly copy saved in this browser painted at once however old on a timeframe press or a page load (the
  // symbol switch asks prefetch.dailyCopyRefused), and the answer then changed the candles. One that lacks trading its
  // newest candle must hold (savedWmBehind, the one rule) is not chosen: a press keeps the timeframe on screen (the empty
  // hold, below), a first load its loading state, until the device's copy or the server's answer lands. Only in a browser
  // whose device serves W / M (persist.wmRefuses): any other paints it as it always did.
  // ⛔ A CUSTOM WEEKLY OR MONTHLY TIMEFRAME, drawn from that copy, ONLY ON A TIMEFRAME PRESS: a symbol switch on one is not
  // held (useSymbolHandoff sameTaskRoute: 'now'), so a refusal there would blank the chart.
  // ⛔ Never a blank: a chart already SHOWING this key keeps what it shows (a copy that ages while its answer is out).
  // ⛔ NO ANSWER NEVER MEANS NO CHART: once the request failed, or the wait ran out (the effect below), it paints.
  const _shown = _shownTfRef?.current || null
  const _fromOtherTf = !_hasOverride && !replayCutoff && !!key
    && !!_shown && _shown.sym === sym && String(_shown.tf) !== String(resolvedTf)
  const _wmTf = _isCustomTf ? _customBaseTf : resolvedTf
  const _wmBehind = (_wmTf === 'W' || _wmTf === 'M') && _localOnly && !!all?.length && !breadthSeries && !_replayCovered
    && snap.error == null && store.persist?.wmRefuses?.(key) === true && savedWmBehind(savedAt, serverNow())
  const _wmShownRef = useRef({ key: null, agg: false })   // what this chart has painted of the key (written after the commit)
  const _wmShown = _wmBehind && _wmShownRef.current.key === key ? (_wmShownRef.current.agg ? 'agg' : 'key') : null
  const _wmRefused = _wmBehind && !_wmShown && (!_isCustomTf || _fromOtherTf)
  // ── ...and a LOCAL daily copy the device has not answered for yet (2026-12-12) ──────────────
  // ⛔ (the extended-hours sweep: SF's daily chart drew a copy saved in this browser, then the device's copy joined and
  // changed 77 candles by half-cents) where the device serves D and is asked beside the saved copy, the saved copy waits for
  // its answer (persist.dWaits: a few ms; the device's copy joins or replaces it, or there is none). The same guards as
  // W / M: never a blank (a chart already showing this key keeps it), and the wait is bounded (the effect below).
  const _dWaits = resolvedTf === 'D' && !_isCustomTf && _localOnly && !!all?.length && !breadthSeries && !_replayCovered
    && snap.error == null && snap.deviceRows !== true && store.persist?.dWaits?.(key) === true
  const _dRefused = _dWaits && _wmShownRef.current.key !== key
  // ── ...and the SERVER'S own D / W / M answer, held since before the last close (2026-12-30, pressSwitch `dayReturn`) ──
  // ⛔ Read at 15:40 and pressed at 17:05 it was drawn at once with 15:40's candle, and the day's came in after it. The symbol switch
  // holds such a copy for the server's answer (prefetch.dayAnswerBehind, the one rule); a timeframe press and a first load are
  // decided here: the press keeps the timeframe on screen (the empty hold, below), the load its loading state. The same for a
  // week or month built from such a daily while its own key is empty. The guards of the saved W / M copy: never a blank (a chart that
  // has painted this key keeps it), bounded (`releaseWm`, the effect below), and a request that failed shows the copy.
  const _dayPress = !!key && isDateTf(_wmTf) && (_fromOtherTf || (!_shown && !_isCustomTf)) && _wmShownRef.current.key !== key
    && !viewWindow && !_hasOverride && !breadthSeries && !_replayCovered
  const _dayBehind = (tf) => { try { return dayAnswerBehind(sym, tf) === true } catch { return false } }
  const _dayAgg = _dayPress && !_isCustomTf && resolvedTf !== 'D' && !(all?.length) && store.persist?.releasedNow?.(key) !== true && _dayBehind('D')
  const _dayRefused = _dayAgg || (_dayPress && !!all?.length && _dayBehind(_wmTf))

  // ── stale-but-sound history: CONTEXT, minus its last (cached-while-forming) candle ──
  const _staleSrc = (isIntraday && !_isCustomTf && status === STATUS.PROVISIONAL && all?.length) ? all : null
  const _staleContext = useMemo(
    () => (_staleSrc ? (_staleSrc.length > 1 ? _staleSrc.slice(0, -1) : _staleSrc) : null),
    [_staleSrc],
  )
  // ── custom timeframe: a memoized resample of the NATIVE base key (Writer F's input) ──
  // ⭐ (2026-11-27) filed under the base rows (customTfRows.deriveCustomTf): the array the idle preparer of this row
  // asked for, so every value derived from it before the press is found on it (neighbour frames on; off, as before).
  const _customBars = useMemo(
    () => ((_isCustomTf && all?.length && status !== STATUS.PROVISIONAL) ? deriveCustomTf(all, _customSpec) : null),
    [_isCustomTf, all, status, _customSpec],
  )
  // ── W/M while its own key is empty: the same-frame resample of the held DAILY snapshot ──
  // (or holds the live feed's forming candle alone: no bar, no answer)
  const _loneCandle = !!all?.length && !snap.restSeen && !snap.bars.length && snap.deviceRows !== true
  const _dHeld = (!_hasOverride && !_dayAgg && (resolvedTf === 'W' || resolvedTf === 'M') && sym && (!all?.length || _loneCandle || _wmShown === 'agg'))
    ? store.peek(keyOf({ sym, tf: 'D' })) : null
  // ⛔ (2026-12-30) ...but not while two copies of these weeks disagree on the prices (reducer `_disputed`): days copied from one of the
  // two are that one again. Days the server answered are its own word.
  const _dSnap = _dHeld && snap.priceDispute === true && !_dHeld.restSeen ? null : _dHeld
  const _aggBars = useMemo(() => {
    const d = _dSnap ? legacyBars(_dSnap) : null
    return d?.length ? deriveWmFromDaily(d, resolvedTf) : null   // filed (customTfRows): the double buffer proves it
  }, [_dSnap, resolvedTf])
  // ⛔ THE DEVICE'S ONE REFUSAL HERE TOO (review of #2554, P3-M2). A chart's FIRST MOUNT (a new widget, a grid cell, the
  // phone workspace) and a same-symbol timeframe change are decided here, not at the switch's doors, and here the status
  // alone let a device copy paint that the switch refuses: short of its current bucket (a rolled bucket, a 1m copy
  // missing the minute that just closed), an extended view of a shared key (no pre-market bars in it), a stale copy. A
  // refused copy is not chosen: a first mount shows the loading state it shows with no local copy, and a timeframe
  // change holds the previous timeframe until the new key is answered (`_edgeProvisional`). A chart that has already
  // SHOWN this key's device copy in this view is never blanked by it: the answer replaces it. D / W / M keep the daily
  // paint authority above (a device D copy holds official rows only). `deviceRows` is set only by a device copy: with the
  // store off the first test is false and nothing below it runs.
  const _devicePaintedRef = useRef(null)
  const _deviceView = snap?.deviceRows === true && key ? `${key}|${showExtended ? 'eth' : 'rth'}` : null
  const _deviceRefused = snap?.deviceRows === true && _intradayLike && !_hasOverride && !replayCutoff
    && _devicePaintedRef.current !== _deviceView
    // eslint-disable-next-line react-hooks/purity
    && !!deviceRefusalOf(snap, { extended: !!showExtended, overnight: !!showOvernight, through: store.persist?.deviceThroughOf?.(key) ?? null, nowMs: serverNow(), killed: deviceStoreKillSeen(), turnMs: TURN_DRAWN_MS })
  // ⛔⛔ (review of #3034, the owner's decision: a short chart must be impossible) A CUT SHORT IS NEVER PAINTED. A D/W/M key
  // whose tail was cut to EDGE_TAIL_BARS while its deep history (and the cover page that stands in for it) is still out
  // (network.cutShort) shows the chart's loading state, never 30 rows; it paints the moment the rows land. Still short
  // CUT_SHORT_GIVE_UP_MS later, the chart says so honestly (`error.historyShort`: "couldn't load the full history", retry).
  // ⛔⛔ (review of #3081, the same decision) ...AND A DATED D/W/M CHART SHORT OF ITS DATE IS NEVER PAINTED AS COMPLETE: the
  // date box's anchor on a series whose held rows start AFTER the date while its deep history is still due (more is
  // coming) shows the same loading state and the same honest note; a young listing (nothing more coming: deepPending
  // false) paints its earliest bars with the chart's own "No D bars at ..." note, the moment its join settles.
  const _dateUnix = anchorDate && isDateTf(resolvedTf) ? dateLabelToUnix(String(anchorDate).slice(0, 10)) : null
  const _cutShortNow = useSyncExternalStore(
    useCallback((cb) => (key && isDateTf(resolvedTf) && store.network?.subscribeSettled ? store.network.subscribeSettled(key, cb) : () => {}), [store, key, resolvedTf]),
    () => (key && isDateTf(resolvedTf) ? (!!store.cutShort?.(key) || _datedShort(store, key, _dateUnix, anchorWidth)) : false),
    () => false,
  )
  const _cutShort = _cutShortNow && !_hasOverride && !replayCutoff
  const [_cutGaveUpKey, _setCutGaveUpKey] = useState(null)
  useEffect(() => {
    if (!_cutShort) return undefined
    const id = setTimeout(() => _setCutGaveUpKey(key), CUT_SHORT_GIVE_UP_MS)
    return () => clearTimeout(id)
  }, [_cutShort, key])
  const _cutGaveUp = _cutShort && _cutGaveUpKey === key
  // ⛔ (2026-12-22) A REPLAY NEVER HOLDS A BAR AFTER ITS CUTOFF. A window at a date before the symbol's series starts is
  // answered with the series' FIRST rows (network `_beforeStartRows`: the date box frames them, "showing the earliest").
  // Every one of them is after a replay's cutoff, where the chart cuts them all: so a replay reads that window as what
  // it was before those rows were read, the settled empty window with its own note (`data` below).
  const _replayPastEnd = !!replayCutoff && !_hasOverride && !!key && windowHeldPastEnd(key, snap?.bars)
  let chosen = null
  if (_overrideArr) chosen = barsOverride
  else if (barsOverridePending || _econId) chosen = null
  else if (_deviceRefused || _replayPastEnd) chosen = null
  // ⛔ (2026-12-10) the live feed's one forming candle, before any bar or answer, is not this chart: W / M keep the held
  // daily's weeks and months (below), anything else shows nothing
  else if (_loneCandle) chosen = _aggBars?.length ? _aggBars : null
  else if (_isCustomTf) chosen = _wmRefused || _dayRefused ? null : _customBars
  else if (all?.length) {
    if (isDateTf(resolvedTf)) chosen = (_dailyLocalRefused || _dRefused || _wmRefused || _dayRefused || _cutShort) ? null : _wmShown === 'agg' && _aggBars?.length ? _aggBars : all
    // (2026-11-28) a local copy the server PROVED complete through the closed session's close (its saved `verified_through`,
    // prefetch edgeSettled) is not stale context: it is painted whole, its last candle included
    else if (status === STATUS.PROVISIONAL) chosen = (!_hasOverride && !replayCutoff && !!key && edgeSettled(key, { showExtended }) === 'closed') ? all : _staleContext
    else if (PAINTS.has(status)) chosen = all
  } else if (_aggBars?.length) chosen = _aggBars

  // ── the timeframe-switch hold (TC2000 rule): never a provably incomplete right edge ──
  const _onScr = _onScreenSrcRef.current
  const _localLayer = !!chosen && isIntraday && !_isCustomTf && !_hasOverride && !replayCutoff && _localOnly
  const _localTailComplete = (() => {
    if (!_localLayer) return true
    // Wall-clock read in render ON PURPOSE: "is the forming bucket in this copy" is a question
    // about now (the legacy selector asked it the same way); the status tick re-renders it.
    // eslint-disable-next-line react-hooks/purity
    const forming = expectedFormingBar(resolvedTf, serverNow(), { session: showExtended ? 'extended' : 'rth' })
    // ⛔ (2026-11-28, cloud A/B 46211526393: EVGN D -> 1m, a cold first press, painted a lake copy ending 12:43 at +101 ms
    // and jumped to the 12:53 answer at +190: STALE then VISIBLE_CHANGE) OUT OF SESSION NOTHING FORMS, BUT A LOCAL COPY IS
    // NOT THEREBY COMPLETE: only the server's proof through the last close (prefetch edgeSettled 'closed') makes it so; a
    // device copy keeps its own rule (deviceRefusalOf). Otherwise the press holds for this life's answer.
    if (forming == null) return snap?.deviceRows === true || (!!key && edgeSettled(key, { showExtended }) === 'closed')
    const lt = chosen[chosen.length - 1]?.t
    if (typeof lt !== 'number' || lt < forming) return false
    return Number.isFinite(savedAt) && savedAt / 1000 >= forming
  })()
  // ⭐ "THE SERVER HAS SPOKEN" MEANS IN THIS LIFE OF THE KEY (network.answered), never merely
  // "the snapshot holds a server answer / an error". An entry outlives its subscribers (registry
  // LRU): a key warmed (or whose warm was shed → `error`) yesterday or an hour ago still carries
  // that answer, frozen — no live feed, no poll kept it. 2026-11-13 NVDA 5m → 1m: such a snapshot
  // ended the hold at once and painted a PRIOR-SESSION right edge (legend "NOV 12 15:18") until
  // the chart's own request answered. So the hold ends only on this life's answer, or on a right
  // edge the store itself calls current (status context | current — and a local copy only when its
  // forming bucket is in it, `_localTailComplete`).
  const _isTfSwitch = isIntraday && !_isCustomTf && !_hasOverride && !replayCutoff
    && !!_onScr && _onScr.sym === sym && _onScr.ext === showExtended && _onScr.tf !== resolvedTf
  // ⭐ (2026-11-20) …READ AT EVERY RENDER, SUBSCRIBED ONLY WHILE A TIMEFRAME SWITCH CAN HOLD ON IT. `_answered` decides
  // nothing else (`_tfSwitchHold` below), yet its subscription re-rendered the whole chart when the new key's first
  // answer landed on EVERY symbol switch, a render that changed nothing on screen (`StockChart.switchStateRenders.test`).
  // Off a timeframe switch the hook reads the store's value as it renders and is not woken by it.
  // (the empty-switch hold's condition, below: computed here because it subscribes `_answered` too)
  // ⭐ (B3, 2026-11-28) EVERY timeframe press of one symbol, not only D / W / M -> intraday: intraday -> D on a cold D
  // key, intraday -> W / M, and a CUSTOM timeframe (`_customBars` is null until its native base key loads) handed the
  // chart nothing too, and the empty arm cleared it (StockChart.tfSwitchFromDaily C4-C7).
  // (2026-12-31) ...and while the entry holds an error: it is this chart's only once its own request was answered (`_snapError`)
  const _wakeAnswered = _isTfSwitch || _fromOtherTf || !!snap?.error
  const _answered = useSyncExternalStore(
    useCallback((cb) => (key && _wakeAnswered ? store.network.subscribeAnswered(key, cb) : () => {}),
      [store, key, _wakeAnswered]),
    () => (key ? store.network.answered(key) : false),
    () => false,
  )
  // ⚡⚡ (2026-12-09, "every switch under 60 ms") A TIMEFRAME PRESS PAINTS THE DEVICE'S COPY BY THE SYMBOL SWITCH'S OWN RULE.
  // A symbol switch paints a held device copy in its key task when the device rule passes it (prefetch.deviceVerdict:
  // not answered by the server, the store's status paints, and deviceRefusalOf: complete through its stamp, the current
  // bucket reached in session, not an extended view of a shared key, no kill). The press asked the copy a different
  // question: its forming bar was judged by WHEN IT WAS WRITTEN (`devWrittenStale`: a server `rev` or proof), which a device
  // row never carries, so in session every press onto a device copy held the previous timeframe for the server's answer
  // (`_behindForming`, the empty hold). The copy's own stamp is the device's proof of currentness, the one the switch
  // reads: a copy the device rule passes is not held for its forming bar's write time (`_behindUnanswered`). The decision
  // is that one function, asked as the entry stands (`peekOnly`: no re-read while rendering). Anything it refuses waits for
  // the answer as before. ⛔ (review of #4456) The session clock still comes first: rows short of the forming bucket in
  // session are behind (`_behindUnanswered`'s first rule, and the edge's `_localTailComplete`), whatever the stamp says.
  // The rows' rules (the view's need, the lake, the deep history) are unchanged.
  const _devicePaints = (_isTfSwitch || _fromOtherTf) && isIntraday && !showOvernight && !_isCustomTf && !!snap && snap.deviceRows === true && !snap.restSeen
    && (() => { try { return deviceVerdict(sym, resolvedTf, { showExtended, viewWindow, peekOnly: true }).paints === true } catch { return false } })()
  // ⛔ (review of #3156, F1) ...and out of session a SERVER answer of an earlier life is no proof either: a 1m key read in
  // session at 15:30 and kept in memory still reads 'current' from then, and would paint its 15:30 tail at 17:00. Out of
  // session only the server's proof through the last close settles a copy, answered or local (edgeSettled 'closed').
  const _offHoursUnproven = isIntraday && !!snap && !!key && snap.deviceRows !== true
    // eslint-disable-next-line react-hooks/purity
    && expectedFormingBar(resolvedTf, serverNow(), { session: sessionFor(sym, showExtended) }) == null
    && edgeSettled(key, { showExtended }) !== 'closed'
  const _edgeProvisional = !!snap && ((_localLayer ? !_localTailComplete
    : (chosen == null || (snap.restSeen && status !== STATUS.CURRENT && status !== STATUS.CONTEXT))) || _offHoursUnproven)
  // ⭐ ONE PAINT ON A TIMEFRAME SWITCH TOO (2026-11-18). The symbol handoff already waits (bounded)
  // for the lake's whole depth before it commits (#1774, prefetch LAKE_JOIN_WAIT_MS); a timeframe
  // button did not, so 1h/30m/5m painted the server's few hundred bars and then grew in steps for
  // ~1-1.8 s (measured on production: 1h AAPL 475 -> 3,884 -> 6,950 -> 10,261 bars). While the lake's
  // depth is still due for the new key (store.lakePending: in flight or never asked), the previous
  // timeframe stays on screen for at most LAKE_JOIN_WAIT_MS from the switch; then whatever is held
  // paints. A key the lake does not carry, or one already deep, never waits.
  const _lakeSwitchRef = useRef({ key: null, t0: 0 })
  const _emptySwitchRef = useRef({ key: null, t0: 0, done: false })   // (below) the daily-to-intraday empty hold
  // (the key this chart last handed rows of: written after the commit, at `_paintedKey` below; read by the first-paint
  // rules and the date jump's hold)
  const _paintedKeyRef = useRef(null)
  if (!_isTfSwitch) {
    // a later switch to the same key is a new switch with its own bound (review of #1795)
    if (_lakeSwitchRef.current.key !== null) _lakeSwitchRef.current = { key: null, t0: 0, done: false }
  } else if (_lakeSwitchRef.current.key !== key) {
    // eslint-disable-next-line react-hooks/purity
    _lakeSwitchRef.current = { key, t0: Date.now(), done: false }
  }
  const [, _setLakeTick] = useState(0)
  const _lakeDue = _isTfSwitch && !!key && _lakeSwitchRef.current.key === key
    && !_lakeSwitchRef.current.done && !!store.lakePending?.(key)
  // eslint-disable-next-line react-hooks/purity
  const _lakeAge = Date.now() - _lakeSwitchRef.current.t0
  // a clock that stepped backwards reads as expired, and the timer below ends the hold whatever the
  // clock says, so the bound holds on any clock (review of #1795)
  // ⚡ (2026-12-09, "every switch under 60 ms") ...AND A KEY THAT ALREADY COVERS THE VIEW NEVER WAITS FOR THE LAKE. The lake's
  // depth is OLDER rows: once the held rows reach the view the press keeps (its zoom width plus the averages' lookback, the
  // symbol switch's own rule: paintLog viewNeedOfSpan, useSymbolHandoff paintsWholeNow `rows >= need`, and `_viewShort`
  // below), the join lands behind the left edge and changes nothing on screen. A warm key (the device's pack, a dwell's
  // copy) painted up to LAKE_JOIN_WAIT_MS late for nothing. Short of the view, the hold is unchanged. The right edge's own
  // proof (`_edgeWait`) still decides on its own.
  // ⛔ (review of #4442) THE ROWS THE VIEW DRAWS, never the rows held: counted by the symbol switch's OWN reader (the store's
  // heldRows -> prefetch._viewRows -> barTime.rthRowCount on a regular-hours view, the pack's whole-series name included),
  // the one the double buffer's press uses too. A 5m key holding 1,152 rows of which a regular-hours view draws 468 is
  // short of a 600-row view: it holds for the lake as before.
  const _lakeNeed = _lakeDue && Array.isArray(chosen) ? viewNeedOfSpan(_shownWidthOf(_chartRef)) : 0
  const _lakeCovers = _lakeNeed > 0 && heldRows(sym, resolvedTf, { showExtended, viewWindow, upTo: _lakeNeed }) >= _lakeNeed
  const _lakeHold = _lakeDue && !_lakeCovers && _lakeAge >= 0 && _lakeAge < LAKE_JOIN_WAIT_MS
  useEffect(() => {
    if (!_lakeHold) return undefined
    let alive = true
    const wake = () => { if (alive) _setLakeTick((n) => n + 1) }
    const left = Math.max(0, LAKE_JOIN_WAIT_MS - (Date.now() - _lakeSwitchRef.current.t0))
    const sw = _lakeSwitchRef.current
    const id = setTimeout(() => { sw.done = true; wake() }, left + 1)
    // (the hold WAITS on this load, LAKE_JOIN_WAIT_MS at most: its pieces never yield, or a per-piece yield could miss the
    // wait and paint shallow, then deep: network.lakeSeed `awaited`, review of #2786)
    Promise.resolve().then(() => store.lakeSeed?.(key, { awaited: true })).catch(() => {}).then(wake)
    return () => { alive = false; clearTimeout(id) }
  }, [_lakeHold, key, store])
  // ⭐⭐ (2026-11-28, production: a D -> 1m press showed an EMPTY chart for ~100 ms, the cloud rig 2 of 8 presses) A
  // TIMEFRAME PRESS NEVER PAINTS AN EMPTY CHART. `_isTfSwitch` reads the intraday series last on screen
  // (`_onScreenSrcRef`, which a DAILY chart never writes), so a press from D / W / M onto an intraday key with no rows yet
  // handed the chart nothing and updateChart's empty arm cleared every series. While the new key has no rows the frame on
  // screen (the same symbol at another timeframe, `_shownTfRef`) stays, for TF_SWITCH_EMPTY_HOLD_MS at most (the symbol
  // hand-off's HANDOFF_HANG_MS); after it the chart's own loading state shows, as before.
  // ⛔⛔ (2026-12-15, the live sweep: ENOV 5m, Go to 2018-08-03 BLANKED the pane and never painted) ...AND A DATE JUMP: the same
  // symbol and timeframe on screen, the key it reads moved to another date (`@to=`: Go to date, a year, Latest). ENOV took
  // its name in 2022, so its 5m window at 2018 is one the server answers 503 `warming` (Retry-After 3) until it settles the
  // window empty, 20 s and more later; the jump handed the chart no rows, and updateChart's empty arm cleared the frame at
  // once. A window still loading or warming keeps the frame on screen under the same bound (its loop asks again, no
  // sooner than the server's Retry-After: network `_nextDelay`); its rows paint the moment they land, a settled answer (no
  // data, an answered empty window) releases at once, and past the bound the chart's own loading / warming state shows.
  const _dateFlip = !_fromOtherTf && !_hasOverride && !replayCutoff && !!key && !!_shown && _shown.sym === sym
    && String(_shown.tf) === String(resolvedTf) && sameSeriesOtherDate(_paintedKeyRef.current, key)
  const _holdFrom = _fromOtherTf || _dateFlip
  if (!_holdFrom) {
    if (_emptySwitchRef.current.key !== null) _emptySwitchRef.current = { key: null, t0: 0, done: false }
  } else if (_emptySwitchRef.current.key !== key) {
    // ⭐ (cloud A/B 46156420212, COV-tf-date: four presses 4.8 s apart onto empty past-date windows kept the old D frame
    // ~19 s under four new labels, WRONG_CHART) THE BOUND IS THE HOLD CHAIN'S, not each key's: a press while the same
    // shown frame is still held keeps the first press's start, so the old timeframe is never on screen past the bound.
    const prev = _emptySwitchRef.current
    const chain = prev.key !== null && prev.shownSym === _shown.sym && String(prev.shownTf) === String(_shown.tf)
    // eslint-disable-next-line react-hooks/purity
    _emptySwitchRef.current = chain ? { ...prev, key } : { key, t0: Date.now(), done: false, shownSym: _shown.sym, shownTf: _shown.tf }
  }
  // A TERMINAL empty answer (the server said no data: the key is UNAVAILABLE) releases the hold at once: the chart shows
  // that answer, never the old timeframe's candles over it for the whole bound. ⛔ ONLY a terminal one (re-review of
  // #3033): an EARLY empty answer that fills later is not settled. A 503 `warming` (REST_ERROR, answered, no rows), a
  // window answered `filling` with no rows, a transient network error the loop retries: each would drop the held frame
  // for an empty canvas (the 150 ms skeleton timer, then rows). Those hold, inside the bound.
  // ...and an ANSWERED EMPTY 200 is settled too (cloud A/B 46156420212: a past-date window before the listing answered
  // no rows in ~50 ms, and the hold kept the old frame over it): answered, no rows, no developing bar, no error (a 503
  // `warming` or a retried error sets one: still loading) and not `filling` (a window the server is still fetching).
  const _answeredEmpty = _answered && !!snap && !(snap.bars?.length) && !snap.developing && !snap.error
    && !(key && store.network.filling?.(key))
  const _settledEmpty = snap?.error === 'no_data' || status === STATUS.UNAVAILABLE || _answeredEmpty
  // (the released state of an answered-empty press is the honest note under the NEW timeframe: `data.reason`
  // 'empty_window', StockChart's no-data note; never a blank canvas, never the old timeframe)
  const _emptyWindowNote = _fromOtherTf && _answeredEmpty && snap?.error !== 'no_data'
  // ⛔ ONE bound: the timer below sets `done` at TF_SWITCH_EMPTY_HOLD_MS (no second age check beside it, review of #3033).
  // ⛔ (P2, the lead's rule for a KEPT key) A COPY BEHIND THE CLOCK IS NOT A FRAME TO PAINT ON A PRESS: its newest bucket
  // is older than the one forming now (a key the dwell kept, an entry the LRU held: nothing fed it since its last answer,
  // and its stored status, derived then, still read 'current'), so until this key answers the press holds the shown
  // frame (the same bounded hold) instead of painting the gapped rows and then the jump. Within the forming bucket, it
  // paints at once.
  // (review of #3063) a 503 `warming` is not an answer for this rule: it keeps holding (the store marks the key answered
  // and keeps the copy chosen, so without this the gapped copy painted on the warming answer: lakeHoldAwaited H8)
  const _answeredRows = _answered && snap?.error !== 'warming'
  // (2026-11-30) when this life last answered, subscribed with `_answered` (a later answer wakes it: network.js)
  const _answeredAt = useSyncExternalStore(
    useCallback((cb) => (key && (_isTfSwitch || _fromOtherTf) ? store.network.subscribeAnswered(key, cb) : () => {}),
      [store, key, _isTfSwitch, _fromOtherTf]),
    () => (key ? (store.network.answeredAt?.(key) ?? null) : null),
    () => null,
  )
  const _behindHeld = _fromOtherTf && isIntraday && !_isCustomTf && !!snap && (() => {
    const tail = snap.developing?.t ?? (snap.bars.length ? snap.bars[snap.bars.length - 1].t : null)
    const f = expectedFormingBar(resolvedTf, serverNow(), { session: sessionFor(sym, showExtended) })
    return keptCopyHeldOnPress({ tail, forming: f, step: PERIOD_SEC[String(resolvedTf)], answered: _answeredRows,
      answeredAt: _answeredAt == null ? null : (store.network.answeredTime?.(key) ?? _answeredAt), unanswered: () => _behindUnanswered(snap, tail, f) })
      // ⭐ (2026-12-14) ...UNLESS A TAIL ASKED AHEAD ALREADY PROVED IT (prefetch.tailWarmed: the server answered the key since
      // its current bucket opened and the copy holds every closed bucket, the symbol switch's own rule). That ask was a
      // one-shot (prefetch.keepTails, the shown symbol's other timeframes, once per bucket roll): its network record is
      // gone a few seconds after it lands, so without this the press read the copy unanswered and held the frame for a
      // second, identical read. A read, never an ask; any doubt (a store without it) holds as before.
      && !(() => { try { return tailWarmed(sym, resolvedTf, { showExtended, viewWindow }) === true } catch { return false } })()
  })()
  // ⭐ (2026-12-29, `uct.press.vouch`, data/barStore/heldVouch.js; 12 of 14 such holds in two scoreboard runs) ...NOR A HELD SERVER
  // COPY A WITNESS SAYS NOTHING TRADED SINCE. What these holds prevent is a bar that appends right after the paint (reviews of
  // #3063 and #4456). Here the copy is proven complete through the newest closed bucket, no bar is known to be forming, and no
  // other timeframe of the ticker on this page, the chart being left among them, shows a later trade. Without that word (and
  // always with the switch off) every rule above and below decides as before.
  const _vouched = _behindHeld || (_isTfSwitch && !!snap && !_answered && _edgeProvisional)
    ? (() => { try { return vouchedBy(sym, resolvedTf, { showExtended, viewWindow }) ?? null } catch { return null } })() : null
  const _behindForming = _behindHeld && !_vouched
  function _behindUnanswered(snap, tail, f) {
    // ⛔ (review of #4456) THE SESSION CLOCK FIRST, for every copy, the device's included: rows that stop short of the forming
    // bucket in session are behind whatever the copy's stamp vouches (a 1m copy two minutes short paints, then the server's
    // missing bars append: a staged paint). Out of session there is no forming bucket and the device's own rule decides.
    if (f != null && typeof tail === 'number' && tail < f) return true
    if (_devicePaints) return false   // (above: the device rule's own proof of the copy's currentness)
    // ⛔ (2026-11-28, EVGN D -> 1m, above) out of session, a copy the server has not proved complete through the last close
    // (local, or an answer of an earlier life: review of #3156) is not a frame to paint on a press either: held for this
    // life's answer (the same bound), never stale-then-jump
    if (f == null && snap.deviceRows !== true && !(key && edgeSettled(key, { showExtended }) === 'closed')) return true
    // ⛔ (review of #3063) ...and a forming bar of the CURRENT bucket last written more than DEV_STALE_MS ago (a kept 60m
    // copy read at 10:35, pressed at 11:20): the bucket as it was then, not now. ⛔ No "the stream is live" exemption: the
    // stream's PAIR status says nothing about THIS key (a D chart streams sym:1 for its own fold and the frames go to the
    // D key only); a key the stream really feeds has a forming bar written seconds ago, which this rule already passes.
    return f != null && !!snap.developing && snap.developing.t >= f && devWrittenStale(snap.developing, snap, serverNow())
  }
  // ⭐⭐ (review of #3187, F1) AN EXTENDED / REGULAR HOURS PRESS NEVER PAINTS A SHORT SESSION. The press keeps the key
  // (barStore index.js `retune`): its rows are both sessions', but their FRESHNESS was judged for the session it was
  // shown in. A key shown in the regular session after the close was polled against the 16:00 frontier and streamed the
  // regular ticks, so at 17:30 its rows can end near 16:00, and painting them as the extended chart would show a short
  // chart. So, on a press (the same symbol and timeframe on screen in the OTHER session, `_onScreenSrcRef`):
  //   * a held tail that reaches the new session's frontier (its forming bucket in session; out of it, the server's proof
  //     through that session's close, prefetch edgeSettled) paints at once: the speed of the press;
  //   * one behind it keeps the frame on screen (the regular chart), asks the key once (network.kick: its request now
  //     carries the new session), and the new session paints when an answer IN that session lands (network.answeredIn),
  //     for SESSION_SWITCH_HOLD_MS at most; after it, the rows held (the chart's own stale state).
  const _sessSwitch = isIntraday && !_isCustomTf && !_hasOverride && !replayCutoff && !!key && !!snap
    && !!_onScr && _onScr.sym === sym && String(_onScr.tf) === String(resolvedTf) && !!_onScr.ext !== !!showExtended
  const _sessAnswered = useSyncExternalStore(
    useCallback((cb) => (key && _sessSwitch && store.network?.subscribeAnswered ? store.network.subscribeAnswered(key, cb) : () => {}),
      [store, key, _sessSwitch]),
    () => (key && store.network?.answeredIn ? store.network.answeredIn(key, _session) : false),
    () => false,
  )
  // ⛔ (re-review of #3187, S1) CONTIGUITY, NEVER A DEVELOPING BAR: the press re-attaches the EXTENDED stream, whose first
  // frame writes the 17:30 developing bar within a few hundred ms; "the forming bucket is present" then read the 16:00 rows
  // as current and painted 16:00 -> [gap] -> 17:30. In session the held CLOSED rows must reach the last closed bucket of
  // the new session (expectedLatestCompletedBar); out of it, the server's proof through that session's close.
  const _sessBehind = _sessSwitch && !_sessAnswered && (() => {
    const tail = snap.bars.length ? snap.bars[snap.bars.length - 1].t : null
    // eslint-disable-next-line react-hooks/purity
    const nowMs = serverNow()
    const sess = showExtended ? 'extended' : 'rth'
    if (expectedFormingBar(resolvedTf, nowMs, { session: sess }) != null) {
      const last = expectedLatestCompletedBar(resolvedTf, nowMs, { session: sess })
      return !(typeof tail === 'number' && last != null && tail >= last)
    }
    return snap.deviceRows !== true && edgeSettled(key, { showExtended }) !== 'closed'
  })()
  // ⛔ (re-review of #3187, S3) ...AND THE OTHER SESSION'S VERDICT IS NOT THIS ONE'S: until the key answers in the session
  // now shown, the tail status and verified-through it holds were judged for the session it was shown in (an RTH
  // 'verified' through 16:00 reads settled under the extended view). They are handed over as unknown, so the chart's
  // currentness (StockChart intradayBarCurrentness) judges the rows against the new session's frontier: a press held to
  // its bound paints the rows as behind, never as current. Sticky per key and session until that session's answer.
  const _foreignRef = useRef(null)
  if (_sessSwitch && !_sessAnswered) _foreignRef.current = `${key}|${_session}`
  else if (_foreignRef.current && (_foreignRef.current !== `${key}|${_session}` || _sessAnswered)) _foreignRef.current = null
  const _foreignVerdict = !!key && _foreignRef.current === `${key}|${_session}`
    && !(store.network?.answeredIn?.(key, _session))
  const _sessSwitchRef = useRef({ id: null, t0: 0, done: false })
  const _sessId = _sessSwitch ? `${key}|${_session}` : null
  if (_sessSwitchRef.current.id !== _sessId) {
    // eslint-disable-next-line react-hooks/purity
    _sessSwitchRef.current = { id: _sessId, t0: Date.now(), done: false }
  }
  const _sessHold = _sessBehind && !_sessSwitchRef.current.done
  useEffect(() => {
    if (!_sessHold) return undefined
    const sw = _sessSwitchRef.current
    // the key asked once, in the new session (its subscription was retuned in the same commit)
    try { store.network?.kick?.(key) } catch { /* not started */ }
    const left = Math.max(0, SESSION_SWITCH_HOLD_MS - (Date.now() - sw.t0))
    const id = setTimeout(() => { sw.done = true; _setLakeTick((n) => n + 1) }, left + 1)
    return () => clearTimeout(id)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per press (`_sessId`), not per render of the hold
  }, [_sessHold, _sessId])
  // ⛔⛔ (2026-11-29, speed rig 46333236633: UUUU 1m -> D, a never-seen ticker, painted the 600-row cover page under the
  // kept ~10,500-bar zoom (logical from -9,913, the view mostly empty), then the deep history grew it by 13,080 rows with a
  // -72.7% price rescale, in steps to +1.9 s: SHORT_PAINT, VISIBLE_CHANGE) A TIMEFRAME PRESS ONTO D / W / M NEVER PAINTS A
  // PAGE SHORT OF THE VIEW IT WILL SHOW. The press keeps the outgoing zoom width (StockChart `pendingTfReframeRef`, the
  // settling frame), so the new key's first paint must hold that many rows plus the averages' lookback: the symbol
  // switch's own rule (paintLog viewNeedOfSpan, useSymbolHandoff dailyHoldNeeded). Short of it while the deep history is
  // still due (more is coming), the frame on screen stays (the same bounded hold as an empty key, below); the rows that
  // cover it, or the join's "nothing more is coming" (a young listing, a monthly chart), paint at once.
  const _dateSwitch = _fromOtherTf && isDateTf(resolvedTf) && !_isCustomTf && Array.isArray(chosen) && chosen === all && chosen.length > 0
  // ⛔⛔ (2026-11-29, speed rig 46342483609, master: STLD D -> 1m on the zoomed-out board, reps 3 and 4, painted the 600-row
  // tail page under the kept ~10,500-bar zoom (logical from -9,913), then the lake's depth grew it to 20,000 rows at +284 ms
  // with a -56% price rescale: SHORT_PAINT + VISIBLE_CHANGE) ...AND ONTO AN INTRADAY KEY: the same rule, native or custom
  // (a custom timeframe's rows are resampled from its intraday base key, `key` here). Its "more is coming" is the lake's depth
  // (store.lakePending: the lake carries the key, it holds less than the lake's depth, and the load has not settled on
  // this page; the key's own subscribe starts that load), and the load's settle wakes the hold (network.subscribeSettled).
  // A key the lake does not carry, one already as deep, or a load that settled short (nothing more is coming) paints at
  // once; a load that never settles is the same bound as an empty key (TF_SWITCH_EMPTY_HOLD_MS).
  // (follow-up of #3391, F1) ...and a lake load that FAILED is not one still coming: `lakeUnavailable` (network.lakeFailed)
  // ends the hold, and the press paints at once with the chart's unavailable note (one note for both: `_historyUnavailable`)
  const _intraSwitch = _fromOtherTf && _intradayLike && !_hasOverride && !replayCutoff && Array.isArray(chosen) && chosen.length > 0
  const _pressShort = _dateSwitch || _intraSwitch
  // (below, `_historyPartial`) a press whose hold ran out still short of the view: the key and the rows its view needs
  const _shortPressRef = useRef(null)
  const _shortArmed = !!key && _shortPressRef.current?.key === key
  // ⛔ (re-review of #3381, b) ...AND ANY FIRST PAINT of a D/W/M key (a symbol switch, a mount), not only a timeframe press:
  // short of the view while its deep history is unavailable (failed, shed, partial), it is never a silent short chart
  const _firstDated = !!key && isDateTf(resolvedTf) && !_isCustomTf && !_hasOverride && !replayCutoff
    && Array.isArray(chosen) && chosen === all && chosen.length > 0 && _paintedKeyRef.current !== key
  // (review of #3391, b) ...and an INTRADAY key's first paint (native, or custom on its base key): its lake depth decides
  const _firstIntra = !!key && _intradayLike && !_hasOverride && !replayCutoff
    && Array.isArray(chosen) && chosen.length > 0 && _paintedKeyRef.current !== key
  const _firstShort = _firstDated || _firstIntra
  // ⛔ (StockChart.switchStateRenders: 4 renders per daily switch, the bound is 3) WATCHED ONLY WHILE SHORT OF THE VIEW: a
  // first paint that covers it subscribed the depth's settle anyway, and the join landing after the paint flipped the state
  // ('due' -> 'done') and re-rendered the whole chart for nothing on screen
  const _viewNeedRows = (_pressShort || _firstShort) ? viewNeedOfSpan(_shownWidthOf(_chartRef)) : 0
  const _rowsNow = Array.isArray(chosen) ? chosen.length : 0
  // ⛔⛔ (2026-12-09) DO THE ROWS HELD COVER THE VIEW? The symbol switch's own question (useSymbolHandoff paintsWholeNow /
  // dailyHoldNeeded): a regular-hours view counts the rows it DRAWS (1,152 stored 5m rows can draw 468), and a thin name
  // whose device copy is its whole series covers any view (heldRows -> prefetch._viewRows). A custom timeframe counts
  // its own rows, or its base key's.
  const _covers = (need) => {
    if (_rowsNow >= need && (isDateTf(resolvedTf) || _isCustomTf)) return true
    if (isDateTf(resolvedTf) && !_isCustomTf) return false
    if (!_isCustomTf) return (heldRows(sym, resolvedTf, { showExtended, viewWindow, upTo: need }) || _rowsNow) >= need
    const base = resampleSpec(resolvedTf)?.base
    const baseNeed = baseBarsFor(resolvedTf, need)
    return !!base && heldRows(sym, String(base), { showExtended, viewWindow, upTo: baseNeed }) >= baseNeed
  }
  // a first paint a SYMBOL SWITCH brought (another symbol's candles are what the chart last showed), short of its view. A
  // first load is not one: it paints as it always has.
  const _switchShort = _firstShort && !_pressShort && !_isTfSwitch && !!_shown && _shown.sym !== sym && !_covers(_viewNeedRows)
  const _forcedUntil = _switchShort ? forcedCommitUntil(sym, resolvedTf) : null
  const _armedShort = _shortArmed && (_shortPressRef.current.drawn ? !_covers(_shortPressRef.current.need) : _rowsNow < _shortPressRef.current.need)
  const _deepWatch = ((_pressShort || _firstShort) && _rowsNow < _viewNeedRows) || _switchShort || _armedShort
  // the depth still to come, as one state: 'due' (more is coming), 'unavailable' (its read failed, was shed, or answered
  // partial for now) or 'done' (joined, or nothing older exists). D/W/M: the deep history (deepPending / deepUnavailable);
  // intraday, native or custom on its base key: the lake's depth (lakePending / lakeUnavailable, follow-up of #3391)
  const _dated = isDateTf(resolvedTf) && !_isCustomTf
  const _deepState = useSyncExternalStore(
    useCallback((cb) => (key && _deepWatch && store.network?.subscribeSettled ? store.network.subscribeSettled(key, cb) : () => {}), [store, key, _deepWatch]),
    () => {
      if (!key || !_deepWatch) return 'done'
      if (_dated) return store.deepPending?.(key) ? 'due' : store.deepUnavailable?.(key) ? 'unavailable' : 'done'
      if (store.lakeUnavailable?.(key)) return 'unavailable'
      return store.lakePending?.(key) ? 'due' : 'done'
    },
    () => 'done',
  )
  const _deepDue = _deepState === 'due'
  // ⛔⛔ (2026-12-02, cloud rig 46749004232: W -> 1M on FHB, 125 monthly rows since its 2016 listing, kept the weekly chart
  // 4,141 ms) A SERIES THAT STARTS AT THE LISTING IS WHOLE, HOWEVER FEW ROWS IT HAS. "Short of the view while the deep
  // history is due" waits for more rows; a first bar that holds the symbol's first trade proves there are none, so the
  // press paints at once and the chart is never marked partial or unavailable for a history that does not exist. Only
  // on D / W / M, and only on the rows the chart draws (`wholeFromListing` reads their first bar).
  const _listingWhole = wholeFromListing(chosen, resolvedTf, _listingInfo)
  const _viewShort = _pressShort && _deepDue && chosen.length < _viewNeedRows && !_listingWhole
  const _emptyHold = _holdFrom && _emptySwitchRef.current.key === key && !_emptySwitchRef.current.done
    && (!(Array.isArray(chosen) && chosen.length > 0) || _behindForming || _viewShort) && !_settledEmpty
  // (review of #3457) a press holding on a KEPT copy (answered, behind the clock) asks its tail NOW: a key a dwell or a
  // linked chart keeps alive already has its record, so this chart's subscribe schedules nothing, and its next poll may
  // be seconds away. One kick per press (the network's repair dedupe still bounds it): the hold is one round trip.
  const _keptKickRef = useRef(null)
  const _keptHold = _emptyHold && _behindForming && _answeredRows
  useEffect(() => {
    if (!_keptHold || !key) return
    const press = `${key}|${_emptySwitchRef.current.t0}`
    if (_keptKickRef.current === press) return
    _keptKickRef.current = press
    try { store.network.kick(key) } catch { /* not subscribed yet */ }
  }, [_keptHold, key, store])  // eslint-disable-line react-hooks/exhaustive-deps
  // (what the hold is for NOW, read if it runs to the bound: counted, `_noteTfHoldBound`)
  const _holdWhyRef = useRef('')
  if (_emptyHold) _holdWhyRef.current = [Array.isArray(chosen) && chosen.length ? `rows${chosen.length}` : 'empty', _behindForming ? 'behind' : '', _viewShort ? 'short' : '', _answered ? 'answered' : 'unanswered'].filter(Boolean).join('+')
  useEffect(() => {
    if (!_emptyHold) return undefined
    const sw = _emptySwitchRef.current
    const left = Math.max(0, TF_SWITCH_EMPTY_HOLD_MS - (Date.now() - sw.t0))
    const id = setTimeout(() => { sw.done = true; _noteTfHoldBound(key, _holdWhyRef.current, Date.now() - sw.t0); store.persist?.releaseWm?.(key); _setLakeTick((n) => n + 1) }, left + 1)
    return () => clearTimeout(id)
  }, [_emptyHold, key])
  // ⛔ (2026-12-10) A REFUSED W / M COPY WAITS NO LONGER THAN A PRESS DOES, on a page load too: then it is shown (above). The
  // device's own copy, refused for its age, is asked for a newer one at once.
  useEffect(() => {
    if (!_wmRefused || !key) return undefined
    if (snap?.deviceRows === true) { try { store.persist?.refreshDevice?.(key, { urgent: true, newer: true })?.catch?.(() => {}) } catch { /* the answer is out too */ } }
    const id = setTimeout(() => { store.persist?.releaseWm?.(key); _setLakeTick((n) => n + 1) }, TF_SWITCH_EMPTY_HOLD_MS)
    return () => clearTimeout(id)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per refusal
  }, [_wmRefused, key, store])
  // (2026-12-12) ...and a saved daily copy waiting for the device's answer: asked now (one read per key in flight), the chart
  // decides again when it lands whatever it was, and the saved copy is shown once the press's bound runs out.
  useEffect(() => {
    if (!_dRefused || !key) return undefined
    let live = true
    try { store.persist?.refreshDevice?.(key, { urgent: true })?.then?.(() => { if (live) _setLakeTick((n) => n + 1) }, () => { if (live) _setLakeTick((n) => n + 1) }) } catch { /* the answer is out too */ }
    const id = setTimeout(() => { store.persist?.releaseWm?.(key); _setLakeTick((n) => n + 1) }, TF_SWITCH_EMPTY_HOLD_MS)
    return () => { live = false; clearTimeout(id) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per refusal
  }, [_dRefused, key, store])
  // (2026-12-30) ...and an answer from before the last close: asked again now (it joins this chart's own request; a key another chart
  // keeps alive sends none), looked at when it lands, and shown as it is once the press's bound runs out.
  useEffect(() => {
    if (!_dayRefused || !key) return undefined
    let live = true
    const look = () => { if (live) _setLakeTick((n) => n + 1) }
    try { askForDisplay(sym, _wmTf).then(look, look) } catch { /* the chart's own request is out too */ }
    const id = setTimeout(() => { store.persist?.releaseWm?.(key); look() }, TF_SWITCH_EMPTY_HOLD_MS)
    return () => { live = false; clearTimeout(id) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per refusal
  }, [_dayRefused, key, store])
  // ⭐⭐ (2026-11-28, the cloud A/B's ACGLN M -> 1m: 125-252 ms per press, every one of them the hold below waiting on a
  // one-row `since=` delta, on a Saturday) A RIGHT EDGE SETTLED BY PROOF NEEDS NO ANSWER: the closed session's own server
  // proof reaches its close, or the push stream has fed the key without a break since before the rows' first missing
  // bucket (prefetch `edgeSettled`). Without that proof the press holds for its answer, as before.
  const _edgeWait = _isTfSwitch && !!snap && !_answered && _edgeProvisional
  const _edgeProof = _edgeWait && !!key ? (edgeSettled(key, { showExtended }) ?? _vouched) : null
  const _tfEdgeSeenRef = useRef(null)
  _noteTfEdge(_tfEdgeSeenRef, _isTfSwitch && !!snap && !!key ? key : null, _edgeWait || !!_vouched, _edgeProof ?? _vouched)
  const _tfSwitchHold = (_isTfSwitch && !!snap && ((_edgeWait && !_edgeProof) || _lakeHold)) || _emptyHold || _sessHold
  tfSwitchHoldRef.current = _tfSwitchHold
  // ⛔ (review of #3063) PAST THE BOUND, STILL BEHIND AND UNANSWERED: the honest loading state (no bars: the skeleton), never
  // the gapped copy the hold was keeping off the screen
  // ⛔ (review of #3457, F1) ...for the UNANSWERED rule only. A kept copy this life answered (its tail behind the clock) is
  // real rows: past the bound it PAINTS, and the answer still due lands on top. The skeleton there was a new blank (a slow
  // server, a 429, a warming 503, a kept key whose poll was not due).
  // ⛔⛔ (2026-11-30, a deploy's slow pod: rig 46490868788, the press's key unanswered for 9.7-14.4 s, BLANK at +4.0 s) PAST
  // THE BOUND, ANY ROWS THE KEY HOLDS PAINT (lake, device, kept: even behind the clock and unanswered); the answer still
  // due lands on top (the network now sends the press's own request within PRESS_JOIN_DEADLINE_MS and retries a 503). A
  // blank canvas under the new label is never the state past the bound when whole rows exist.
  // ...but only when they are WHOLE across the view (`heldRowsWhole`). A GAPPED unanswered copy (a closed session missing
  // at its tail, or a hole inside the view the seals do not prove) keeps review of #3063's rule: the loading state
  // (StockChart's labelled skeleton), never a chart with holes.
  const _behindExpired = _behindForming && !_answeredRows && _emptySwitchRef.current.key === key && _emptySwitchRef.current.done
  const _gappedExpired = _behindExpired && !heldRowsWhole(chosen, resolvedTf, _viewNeedRows, snap)
  // ⛔ (2026-12-09, the 12-09 miss ledger: NDII, JUDB, IQEI committed in 7 ms and never painted) A COPY THE VIEW DRAWS NO
  // ROW OF IS NOT HANDED TO THE CHART AS ITS BARS. A regular-hours view keeps only regular-session rows (chartDerived
  // sessionBarsOf -> barTime.keepRthBars), so a listing whose only trades so far are pre-market, or a copy of extended-hours
  // rows, reached the chart as rows and left it nothing to draw: a black frame, no note, no paint, ever. The rule is the
  // switch's own count (barTime.rthRowCount, prefetch.viewDrawsNone): the chart shows its loading state, and once this
  // life's answer holds the rows, its honest note ("No 5m bars for X yet", `data` below); the first regular-session row
  // paints at once.
  const _viewDrawsNone = _intradayLike && !showExtended && !_hasOverride && !replayCutoff
    && Array.isArray(chosen) && chosen.length > 0 && rthRowCount(chosen, null, 1) === 0
  // ⛔⛔ (2026-12-09, the owner's rule: never a staged paint; review of #4483) A SWITCH ITS CLOCK FORCED NEVER SHOWS SHORT CANDLES
  // BEFORE THAT CLOCK ENDS. The hand-off shows a short key only when it is forced, and a run of fast clicks forces one as
  // young as CHAIN_MIN_OWN_MS: the symbol is shown (header, the chart's loading state) and its candles wait for the rows
  // that cover the view, or for the depth's end ('done' / 'unavailable'). ⛔ ONE CLOCK: until HANDOFF_HANG_MS after the
  // switch was asked (hooks/forcedCommit), never a second wait on top of it; a switch forced at its own 4 s ('hang') waits
  // no longer. Past it the held rows paint under "Loading full history" (`_historyPartial`). Not a first load, not a
  // timeframe press, not a hidden layer (the double buffer's shadow, a kept board): those paint as before.
  const _switchBoard = useLayerBoard()
  // eslint-disable-next-line react-hooks/purity
  const _forcedLeft = _forcedUntil == null ? 0 : _forcedUntil - Date.now()
  const _forcedHold = _forcedLeft > 0 && _forcedLeft <= HANDOFF_HANG_MS && _deepDue && !_listingWhole && !boardHiddenNow(_switchBoard)
  useEffect(() => {
    if (!_forcedHold) return undefined
    const id = setTimeout(() => _setLakeTick((n) => n + 1), Math.max(0, _forcedUntil - Date.now()) + 1)
    return () => clearTimeout(id)
  }, [_forcedHold, _forcedUntil, key])
  const bars = (_tfSwitchHold || _gappedExpired || _viewDrawsNone || _forcedHold) ? null : chosen
  // ── (diagnostics, tester only) the timeframe press's own record: see _pressDiag above ──
  const _pressing = (_isTfSwitch || _fromOtherTf) && !!key && !_hasOverride && !replayCutoff
  // (what held the press in THIS render, every rule that did, space-separated; null: it painted. First, when the store's rows
  // were not chosen at all, why: 'device-refused' | 'daily-refused' | 'nothing' (nothing held that paints))
  const _pressHoldNow = !_pressing || bars ? null : [
    chosen == null ? (_deviceRefused ? 'device-refused' : (_dailyLocalRefused || _dRefused || _dayRefused || _cutShort) ? 'daily-refused' : 'nothing') : null,
    _isTfSwitch && !!snap && _edgeWait && !_edgeProof ? 'edge' : null,
    _isTfSwitch && !!snap && _lakeHold ? 'lake' : null,
    _emptyHold ? `empty:${_holdWhyRef.current}` : null,
    _sessHold ? 'session' : null,
    _gappedExpired ? 'gapped' : null,
    _viewDrawsNone ? 'draws-none' : null,
    _forcedHold ? 'forced' : null,
  ].filter(Boolean).join(' ')
  const _pressRecRef = useRef(null)   // { key, rec, hold, done }
  const _pressHoldRef = useRef(null)
  _pressHoldRef.current = _pressHoldNow
  useEffect(() => {
    const cur = _pressRecRef.current
    if (cur && cur.key !== key && !cur.done) {
      // the press was left (another key) before it painted
      cur.done = true
      cur.rec.outcome = 'left'
      cur.rec.painted = 'none'
      cur.rec.hold = cur.hold
    }
    if (cur && cur.key !== key) _pressRecRef.current = null
    if (!_pressing || !_pressDiag() || _pressRecRef.current) return
    const v = _pressVerdict(sym, resolvedTf, { showExtended, viewWindow })
    const rec = noteDeviceSwitch({ sym: _symU, tf: String(resolvedTf), at: performance.now(), shown: null, outcome: null, route: 'tf-press', gate: null,
      painted: null, reason: v?.reason ?? null, pre: snap?.restSeen ? null : (v?.reason ?? null), hold: null, join: null })
    _pressRecRef.current = { key, rec, hold: null, done: false }
  }, [key, _pressing])  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const cur = _pressRecRef.current
    if (!cur || cur.done || cur.key !== key) return
    const hold = _pressHoldRef.current
    if (hold) {
      cur.hold = hold
      // (the device rule's verdict the last time it was asked while no server answer held the key: the handoff's `pre`)
      if (!snap?.restSeen) { const v = _pressVerdict(sym, resolvedTf, { showExtended, viewWindow }); if (v) cur.rec.pre = v.reason }
      return
    }
    if (!bars?.length) return
    cur.done = true
    const v = _pressVerdict(sym, resolvedTf, { showExtended, viewWindow })
    cur.rec.shown = performance.now()
    cur.rec.outcome = 'shown'
    cur.rec.painted = _pressSource(snap)
    cur.rec.reason = v?.reason ?? cur.rec.reason
    cur.rec.hold = _vouched ? [cur.hold, `vouched:${_vouched}`].filter(Boolean).join('|') : cur.hold   // (as the handoff's record says it)
    try { cur.rec.join = deviceTrailOf(sym, resolvedTf, { showExtended, viewWindow }) ?? null } catch { cur.rec.join = null }
  })
  // ⛔⛔ (follow-up of #3380) A PRESS WHOSE HOLD RAN OUT STILL SHORT OF THE VIEW IS NEVER SHOWN AS COMPLETE. Past
  // TF_SWITCH_EMPTY_HOLD_MS the held rows paint, but while they stay short of the view the press kept (`_viewNeedRows`) and
  // the deep history is still due, the chart reports the press PENDING (`_historyPartial`: StockChart's `_tfPending`, the
  // pressed timeframe's existing pending marker, ChartTfBar `data-pending` / aria-busy) until the deep rows land or the
  // join settles. A join that settles with nothing more coming makes the short chart the truth: no marker. Remembered
  // per key, as the press's need, because once the new timeframe paints it is no longer a switch (`_fromOtherTf`).
  // ⛔⛔ (follow-up of #3381, F1) ...AND A DEEP HISTORY THAT FAILED IS NOT ONE THAT SETTLED. The full read failing or shed, or a
  // partial answer the last word (its retry due), read deepPending false: the marker cleared and a still-short chart read
  // as complete. Those end the busy state but leave an honest note (`_historyUnavailable`: the rows shown, StockChart's
  // "history unavailable" note); only the join's "nothing more exists" (`done`) makes the short chart the truth.
  // ⛔ (review of #3381, S1) a FIRST paint short of the view arms on any state but 'done': painted while DUE (a symbol
  // switch past its hold, a mount), it shows the loading note, and if the read then fails, the unavailable note. Armed
  // only on 'unavailable', a due first paint that later failed stayed silent (the arm never fired again once painted).
  // `press`: a timeframe press (its pressed button is the busy marker) or a first paint (no button to mark)
  // (counted in the rows the chart draws, `chosen`: a custom timeframe's are its resample, not its base key's rows)
  // (2026-12-09) `drawn`: a symbol switch's short paint is short in the rows it DRAWS, so its note stays until those cover the
  // view; `forced`: its clock forced it, so the note shows at once (below)
  if ((_pressShort || _firstShort) && _deepState !== 'done' && (_switchShort || chosen.length < _viewNeedRows)) {
    const _prev = _shortPressRef.current?.key === key ? _shortPressRef.current : null
    _shortPressRef.current = { key, need: _viewNeedRows, press: _pressShort || !!_prev?.press, drawn: _switchShort, forced: _forcedUntil != null }
  } else if (_shortPressRef.current && (!_shortArmed || _deepState === 'done' || !_armedShort)) _shortPressRef.current = null
  const _shortShown = !!bars?.length && !!key && _shortPressRef.current?.key === key
  // 'press' (a timeframe press painted short: StockChart's pending marker) | 'first' (a first paint short: the loading note
  // on every host) | false
  const _partialNow = _shortShown && _deepDue && !_listingWhole ? (_shortPressRef.current.press ? 'press' : 'first') : false
  // ⛔ (lead, after the owner removed the UPDATING pill on 11-11) A NOTE NEVER FLASHES ON A COMMON PATH. A first paint short
  // of its view is usually covered by the lake / deep join within a few hundred ms: "Loading full history…" shows only once
  // the history has STILL been due FIRST_NOTE_DELAY_MS after that paint (a timer armed on it, dropped on 'done' or covering:
  // a fast load costs no render at all). The press's marker ('press') and the unavailable note stay immediate.
  const _firstDueKey = _partialNow === 'first' ? key : null
  const [_firstNoteKey, _setFirstNoteKey] = useState(null)
  useEffect(() => {
    if (!_firstDueKey) {
      if (_firstNoteKey != null) _setFirstNoteKey(null)   // (only when it was showing: that render removes the note)
      return undefined
    }
    if (_firstNoteKey === _firstDueKey) return undefined
    const id = setTimeout(() => _setFirstNoteKey(_firstDueKey), FIRST_NOTE_DELAY_MS)
    return () => clearTimeout(id)
  }, [_firstDueKey, _firstNoteKey])
  const _historyPartial = _partialNow === 'first' ? (_firstNoteKey === key || _shortPressRef.current?.forced ? 'first' : false) : _partialNow
  const _historyUnavailable = _shortShown && _deepState === 'unavailable' && !_listingWhole ? bars.length : 0
  // ⛔⛔ (lead, on #3381's Unsure 1) A SHORT CHART WHOSE DEEP HISTORY NOBODY ASKS FOR STAYS SHORT FOREVER. A host with no warm
  // (backgroundWarm off) and no symbol hand-off never asked a plain switch's deep history: deepPending read "due" for good,
  // and the chart stayed short under its loading note. So a paint (a first paint, or a press) short of its view while the
  // depth is DUE asks it itself, once per key, as the hand-off's daily hold does (prefetch.prepareDailyForDisplay) minus its
  // cache read: for D/W/M the deep prime (store.deepPrime, deduped per URL) beside a full-depth tail ask (network.fetchOnce,
  // which queues the join), for intraday the lake load (store.lakeSeed, joins one in flight). The depth then resolves to
  // 'done' or 'unavailable', and the note with it. ⛔ NEVER THE CACHE (dailyFirstPaintAcceptance AFTER THE BELL): the
  // prepare's hydrate promoted a mid-session cache the chart defers to the sealed close, and it painted first.
  const _askDeepKey = !!key && _shortPressRef.current?.key === key && _deepDue ? key : null
  const _askCover = _askDeepKey ? _shortPressRef.current.need : 0
  const _askedDeepRef = useRef(null)
  // (follow-up of #3381) a HIDDEN layer (the double buffer's shadow, a kept board) asks at the background rank and wants no
  // cover fallback: it never competes with the reads of the charts on screen. Read at the ask (boardHiddenNow), not render.
  const _askBoard = useLayerBoard()
  useEffect(() => {
    if (!_askDeepKey || _askedDeepRef.current === _askDeepKey) return
    _askedDeepRef.current = _askDeepKey
    const hidden = boardHiddenNow(_askBoard)
    const priority = hidden ? 'background' : 'visible'
    try {
      if (isDateTf(resolvedTf) && !_isCustomTf) {
        store.deepPrime?.(_askDeepKey, { priority, want: !hidden })?.catch?.(() => {})
        store.network?.fetchOnce?.(_askDeepKey, { priority, depth: fullBarsFor(resolvedTf) || 0, cover: _askCover })?.catch?.(() => {})
      // (review of #3710, F1) AWAITED: a chart painted short of its view is a paint waiting on this load. Not awaited, a
      // background lake join now leaves the decoder's task and waits for input-quiet (network.lakeSeed), 220 ms to 2 s late.
      // ...on a board that is SHOWN (the chart in front, a double buffer's shadow under it: the next flip paints it). A
      // chart on a board that is itself hidden (a kept board, the workspace behind another page) keeps the quiet join.
      // ⭐ (2026-12-04, production: 38-46 /api/hist requests a click) ...AND A FIRST PAINT ASKS ONLY THE PIECES ITS VIEW
      // DRAWS (prefetch lakeForView: then the whole depth if they leave it short). The double buffer's shadow, moved to
      // a row at its press, painted that row's page (468 of the 600 rows a 5m regular-hours view draws) and asked the
      // WHOLE depth here, awaited and never cancelled, for a row the member was passing through. A timeframe press and a
      // custom timeframe (its rows are a resample of the key's) ask the whole depth, as before.
      } else lakeForView(_askDeepKey, { showExtended: !!showExtended, need: _shortPressRef.current?.press || _isCustomTf ? 0 : _askCover, awaited: !_boardOffNow(_askBoard), ahead: hidden })?.catch?.(() => {})
    } catch { /* an ask never breaks the chart */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per key shown short while due
  }, [_askDeepKey])
  // (what this chart has painted of a D/W/M key: its first paint is past; written after the commit, never in the render)
  const _paintedKey = bars?.length && key ? key : null
  useLayoutEffect(() => { if (_paintedKey) _paintedKeyRef.current = _paintedKey }, [_paintedKey])
  const _quietPainted = _paintedKey && _quietDaily ? `${key}|${tailT}` : null
  useLayoutEffect(() => { if (_quietPainted) _quietShownRef.current = _quietPainted }, [_quietPainted])
  const _paintedAgg = !!_paintedKey && bars === _aggBars
  useLayoutEffect(() => { if (_paintedKey) _wmShownRef.current = { key: _paintedKey, agg: _paintedAgg } }, [_paintedKey, _paintedAgg])
  // (what this chart has SHOWN of a device copy, per key and view: see `_deviceRefused`). ⛔ Written after the commit, never
  // during the render (review of #2558, P4-L1): a render React throws away (a transition something else suspends, an
  // interrupted render) would otherwise mark a view as shown that never was, and the next render, possibly after the bucket
  // ended, would paint a copy the rule refuses.
  const _shownDeviceView = bars?.length && snap?.deviceRows === true ? _deviceView : null
  useLayoutEffect(() => { if (_shownDeviceView) _devicePaintedRef.current = _shownDeviceView }, [_shownDeviceView])

  // ── `data` / `error`: the server's answer as the legacy SWR surfaced it ─────────
  const data = useMemo(() => {
    if (!snap) return undefined
    // (2026-12-22) a replay at a date before the series starts: the empty window, said as one (`_replayPastEnd`)
    if (_replayPastEnd) return { ticker: snap.sym, tf: snap.tf, bars: [], no_data: true, reason: 'empty_window', dated: true }
    if (snap.error === 'no_data' && !snap.bars.length && !snap.developing) {
      // (confirm A/B 46169544941) a terminal no_data for a key AT A DATE (a window before the listing) says so: the symbol
      // IS carried, so the provider sentence ("doesn't carry this symbol") would be untrue there
      // (review of #3074) `dated` is the KEY's own (a window key), never the props': a replay of an uncarried symbol at
      // D / W / M is not a date before a listing. The server's reason passes through, and 'timeframe_not_carried'
      // (BTCUSD intraday: charted on D / W / M only) wins over the date wording.
      const why = snap.noDataReason || null
      if (why === 'timeframe_not_carried') return { ticker: snap.sym, tf: snap.tf, bars: [], no_data: true, reason: why }
      return parseKey(key)?.window
        ? { ticker: snap.sym, tf: snap.tf, bars: [], no_data: true, reason: 'empty_window', dated: true }
        : { ticker: snap.sym, tf: snap.tf, bars: [], no_data: true, ...(why ? { reason: why } : {}) }
    }
    // (`dated`: a window the member went to; else a live chart whose key has no rows yet: the note says which)
    if (_emptyWindowNote) return { ticker: snap.sym, tf: snap.tf, bars: [], no_data: true, reason: 'empty_window', dated: !!parseKey(key)?.window }
    // (2026-12-09) the server answered and the view draws none of its rows (`_viewDrawsNone`): the chart's no-bars note
    if (_viewDrawsNone && snap.restSeen) return { ticker: snap.sym, tf: snap.tf, bars: [], no_data: true, reason: 'empty_window', dated: false }
    if (!snap.restSeen) return undefined
    const rows = legacyBars(snap)
    const dev = snap.developing ? rows[rows.length - 1] : null
    return {
      ticker: snap.sym, tf: snap.tf, bars: rows, delta: false,
      session: _session, grid: snap.grid ?? null, cache_key: snap.cacheKey ?? null,
      tail_status: _foreignVerdict ? null : (snap.tailStatus ?? null),
      verified_through: _foreignVerdict ? null : (snap.verifiedThrough ?? null),
      complete_through: snap.completeThrough ?? null,
      // THE developing bar (store-merged: server developing + push frames + tick fallback).
      // Writer D re-tops from exactly this (StockChart updateChart, BARSTORE branch).
      developing: dev ? { t: dev.t, o: dev.o, h: dev.h, l: dev.l, c: dev.c, v: dev.v } : null,
      // ⭐⭐ (2026-11-18) the route's tri-state for the newest row, as the legacy source hands it (StockChart reads
      // `data.newest_bar_is_forming` into every run's context); null = unknown. ⚰️ Absent here, every chart on
      // this source told its strategies "unknown" at every hour, so a closed newest bar was read as forming.
      newest_bar_is_forming: newestBarIsFormingOf(snap),
      // a closed daily / weekly / monthly bar before its evening confirmation; absent on every other answer, as on the wire
      ...(newestBarUnconfirmedOf(snap) ? { newest_bar_unconfirmed: true } : {}),
    }
  }, [snap, _emptyWindowNote, _foreignVerdict, _viewDrawsNone, _replayPastEnd])  // eslint-disable-line react-hooks/exhaustive-deps
  // ⛔ (2026-12-31) AN ERROR FROM BEFORE THIS CHART ASKED IS NOT ITS OWN. A warm of the next name that failed while the chart server was
  // restarting left its error on the entry, and so did a chart shown then and left: opened minutes later, the chart said "Failed to
  // load chart for TSLA" until its own answer came. The error the entry held when this chart came to it is not said before that.
  const _foundErrorRef = useRef(null)
  if (_foundErrorRef.current?.key !== key) _foundErrorRef.current = { key, error: snap?.error ?? null }
  const _foundError = _foundErrorRef.current.error
  const _snapError = useMemo(() => {
    const e = snap?.error
    if (!e || e === 'no_data') return undefined
    if (!_answered && _foundError === e) return undefined
    const err = new Error(String(e))
    err.warming = e === 'warming'
    err.status = /^\d{3}$/.test(String(e)) ? Number(e) : null
    return err
  }, [snap?.error, _answered, _foundError])
  const error = useMemo(() => {
    if (!_cutGaveUp) return _snapError
    const err = new Error('history_short')
    err.historyShort = true
    return err
  }, [_cutGaveUp, _snapError])

  // ── mutate / isValidating: the store's own loop ────────────────────────────────
  // A revalidate is a KICK of the key's single slot (≤ 1 request per key). A payload handed in
  // (the frozen-chart watchdog's own full fetch) is NOT merged here: the store's next answer
  // is the one merge path (reducer), so the kick is what heals it.
  const _revalidate = (how) => {
    _setCutGaveUpKey(null)   // (#3034) a retry of a cut short waits its own CUT_SHORT_GIVE_UP_MS again
    if (key) { try { if (how) store.network.kick(key, how); else store.network.kick(key) } catch { /* not subscribed yet */ } }
    return Promise.resolve(undefined)
  }
  const mutate = useLatestCallback(() => _revalidate())
  // the member's Retry: a request out too long is not waited for again (network STALE_ASK_MS)
  const retry = useLatestCallback(() => _revalidate({ again: true }))
  barsMutateRef.current = mutate
  const isValidating = key ? store.network.inflight(key) > 0 : false
  const _histMutateRef = useRef(null)
  _histMutateRef.current = mutate

  // ── compare: the same SWR hook the legacy source uses (P3-S3 moves it to a store key) ──
  const compareData = useCompareBars({ compareSymbol, resolvedTf, barCount, _gridQ, instFetcher, extended: !!showExtended })

  // ── refs the chart reads ───────────────────────────────────────────────────────
  const idbReadyForRef = useRef(null)
  const idbBarsRef = useRef(null)
  idbReadyForRef.current = all?.length ? key : null
  idbBarsRef.current = all?.length ? all : null
  const dailyRepairTodayRef = useRef(false)
  dailyRepairTodayRef.current = resolvedTf === 'D' && !!bars && bars === all && _localOnly
    && isDailyTodayBarStaleForPaint(tailT, savedAt, serverNow())
  const paintSymRef = useRef(null)
  // ⭐ DELAYED = THE STORE'S CATCH-UP BUDGET SPENT. The store owns the budget (network.js
  // nextTailPollMs, per key); `network.tailExhausted` exposes "spent" and a flip re-renders this
  // hook. It is mapped onto the legacy state the badge reads (`tailRetriesExhausted(state,
  // <the chart's series key>)`) — the badge's rule is unchanged, only its input is the store's.
  // The state carries THE store key (keyOf: the same `${SYM}_${cacheTf}` string the chart's
  // idbReadyForRef carries and StockChart compares against) — never a second key builder.
  const _tailSpent = useSyncExternalStore(
    useCallback((cb) => (key ? store.network.subscribeTailBudget(key, cb) : () => {}), [store, key]),
    () => (key ? store.network.tailExhausted(key) : false),
    () => false,
  )
  // ⛔⛔ (2026-11-29, #3227) A CORRECTED HISTORY HELD FOR ITS DEEPER ROWS IS NEVER PAINTED AS COMPLETE. While the store holds
  // a full answer of another row series (a risen history_rev) for the new identity's deeper rows (network.historyStaging),
  // the chart still shows the OLD frame, whose rows predate the correction: StockChart reads this into the currentness
  // verdict as UPDATING (the badge the chart already shows for unverified data) until the whole new depth lands.
  const _historyStaging = useSyncExternalStore(
    useCallback((cb) => (key && store.network.subscribeHistoryStaging ? store.network.subscribeHistoryStaging(key, cb) : () => {}), [store, key]),
    () => (key && store.network.historyStaging ? store.network.historyStaging(key) : false),
    () => false,
  )
  const _tailCatchupRef = useRef(null)
  if (_tailCatchupRef.current == null) _tailCatchupRef.current = createTailPollState()
  _tailCatchupRef.current.key = key ?? ''
  _tailCatchupRef.current.tries = _tailSpent ? TAIL_CATCHUP_MAX_TRIES : 0
  const _lastTailStatusRef = useRef(null)

  // ── THE DEVELOPING-BAR CHANNEL (devRev) ────────────────────────────────────────
  // The newest developing bar of THIS key, never older than the one the base snapshot holds:
  // a render takes the base's when it is at least as new (devRev), the channel takes every
  // later one — coalesced by the registry to one call per animation frame — and paints it at
  // once through `_storeDevPaintRef` (series.update). It paints only onto the base it belongs
  // to (same baseRev): a base change re-renders, setData()s and re-tops from this ref anyway.
  // ⛔ THE LIVE FREEZE, FROM THE SNAPSHOT: CONTEXT (status provisional) is on screen, or the tail
  // on screen is from a PRIOR session (> 8 h) — no developing bar is painted onto it. P3-S2: the
  // freeze is the developing channel yielding NULL (the store paint then paints nothing); the
  // legacy `provisionalStaleRef` belongs to the legacy writers and is not written here.
  const _barsTailT = (Array.isArray(bars) && bars.length && typeof bars[bars.length - 1]?.t === 'number')
    ? bars[bars.length - 1].t : null
  // (the tail's age on the SERVER'S clock, as every other age rule of this hook)
  const _devFrozen = isIntraday && ((_barsTailT != null && (serverNow() / 1000 - _barsTailT) > PRIOR_SESSION_S)
    || (!!bars && bars === _staleContext))
  // What the channel callback needs from this render (the view's freeze and custom spec).
  const _devViewRef = useRef(null)
  _devViewRef.current = { frozen: _devFrozen, spec: _isCustomTf ? _customSpec : null }

  // ⭐ (2026-12-30, pressSwitch `dayReturn`) IN THE SESSION A D / W / M CHART WAITS FOR NOTHING: ITS OPEN CANDLE TAKES THE NEWEST PRICE THE PAGE
  // HOLDS. Read at 10:32 and come back to at 11:06 it was drawn with 10:32's close until the next answer. Only a candle as old as a saved
  // copy the session refuses (savedWmBehind; its age is the newer of the answer's and the live feed's last word on it, so a chart the feed
  // keeps is not touched), only a price observed after it, and never the after-hours one (resolveDailyTodaySeed). ⛔ The picture alone:
  // never the store, never a saved copy.
  const _withDay = (dev) => {
    if (!dev || !isDateTf(resolvedTf) || !pressDayReturnOn() || dev.t !== _developingBarISO(resolvedTf)) return dev
    const at = Math.max(store.network.lastAnsweredAt?.(key) ?? 0, store.getSnapshot(key)?.developing?.rev ?? 0), t = serverNow()
    if (!inRegularSession(t) || !savedWmBehind(at, t)) return dev
    const day = _resolveDailyTodaySeed(true)
    return day?.ageMs != null && t - day.ageMs > at ? { ...dev, h: Math.max(dev.h, day.h), l: Math.min(dev.l, day.l), c: day.c } : dev
  }

  // ⛔ (2026-12-31, the live page after hours: NVDA 60m stood at an older price for 0.8 s after a click, the newer one here 7 ms before it)
  // WHAT A RENDER READ IS NOT YET DRAWN: `drawn`. A render notes the candle it read, an effect draws it, and React also runs renders it
  // throws away with their effects (a state set to what it was) or puts aside for a press. Read by such a one, the candle was taken for
  // drawn: the swap and the channel left it out until the next price came, seconds later for a quiet name.
  const _devHeldRef = useRef({ key: null, devRev: -1, drawn: -1 })
  const _baseSnapRef = useRef(null)
  _baseSnapRef.current = snap
  if (_storeDevRef) {
    // Review fix (a): the base snapshot's developing bar can be OLDER than the store's newest for
    // the same base — a dev flush that arrived while this render's base was still pending was
    // dropped by the channel (baseRev mismatch). So the render takes the store's CURRENT snapshot
    // whenever it belongs to the same base (same baseRev), else the base's own.
    const live = key ? store.getSnapshot(key) : null
    const src = (live && snap && live.key === snap.key && live.baseRev === snap.baseRev && live.devRev >= snap.devRev) ? live : snap
    const h = _devHeldRef.current
    if (h.key !== key || !src || src.devRev >= h.devRev) {
      _devHeldRef.current = { ...h, key, devRev: src?.devRev ?? -1 }
      _storeDevRef.current = _withDay(viewDevelopingOf(src, snap, _devViewRef.current))
    }
  }
  const _heldDevRev = _devHeldRef.current.devRev
  // (layer keep-alive, boardVisibility.js) a hidden layer board paints no developing bar: the subscription stays, its
  // flushes are only noted, and the show paints the store's newest in its own task (no re-render at either end)
  const _layerBoard = useLayerBoard()
  useEffect(() => {
    if (!key || !_storeDevRef) return undefined
    let swap = null   // { base, nb }: what the swap that shows this chart has proved (swapFlushTakes)
    const onDev = (s) => {
      const base = _baseSnapRef.current
      // A flush for a base this hook has not rendered yet is left to that render (fix (a) above), unless that base draws
      // the same as the one it rendered (devFlushTakes: a proved flip's deferred catch-up), or does but for this candle
      if (devFlushTakes(base, s, key, store)) swap = null   // (spent: no old rows are kept for it)
      else if (!swapFlushTakes(swap, base, s, key, store)) return
      const h = _devHeldRef.current
      if (h.key === key && s.devRev <= h.devRev && s.devRev <= h.drawn) return
      _devHeldRef.current = { key, devRev: s.devRev, drawn: s.devRev }
      // (a made-up timeframe's candle is put together from closed rows: the store's, one of which the answer may have corrected)
      _storeDevRef.current = viewDevelopingOf(s, swap ? swap.nb : base, _devViewRef.current)
      try { _storeDevPaintRef?.current?.() } catch { /* a paint failure never breaks the feed */ }
    }
    // (2026-12-31, swapFlushTakes) the double buffer gives its proof in the very call that shows the layer, and only then: the candle is
    // painted in that call, before the first frame. ⛔ Asked of the store: an answer that brought the newer price itself flushed nothing
    const offSwap = _layerBoard?.subscribe(() => {
      swap = _layerBoard.showsCurrent && liveSoonOn() ? { base: _baseSnapRef.current, nb: store.getBaseSnapshot(key) } : null
      if (!swap) return
      store.takeLiveNow?.(key)   // (a candle that waits for the page's pace came ~50 ms behind the picture: 3 of 96 clicks on a slow machine)
      onDev(store.getSnapshot(key))
    })
    // (Lane G) a KEPT current board paints its developing bar in an idle task about once a second
    const f = forwardWhileShown(_layerBoard, onDev, () => { const s = store.getSnapshot(key); if (s) onDev(s) }, { idle: true })
    const off = store.subscribeDeveloping(key, f.cb)
    return () => { offSwap?.(); f.stop(); off() }
  }, [key, store, _layerBoard])  // eslint-disable-line react-hooks/exhaustive-deps
  // (2026-12-30) ...and a chart drawn ahead takes the price as it is shown: no render happens then, and its candle is the one of its last answer
  const _dayOnShow = useLatestCallback(() => {
    const now = _withDay(_storeDevRef?.current)
    if (now && now !== _storeDevRef.current) { _storeDevRef.current = now; try { _storeDevPaintRef?.current?.() } catch { /* a paint failure never breaks the show */ } }
  })
  useEffect(() => (key && _layerBoard ? _layerBoard.subscribe(() => { if (_layerBoard.state === 'visible') _dayOnShow() }) : undefined), [key, _layerBoard, _dayOnShow])
  // A render that advanced the developing bar (fix (a)) paints it, even when no setData follows
  // (the paint refuses a stale / foreign series and an older frame by itself).
  useEffect(() => {
    if (!_storeDevRef || !key) return
    _devHeldRef.current.drawn = _devHeldRef.current.devRev
    try { _storeDevPaintRef?.current?.() } catch { /* a paint failure never breaks the render */ }
  }, [key, _heldDevRev, _devFrozen])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── per-key housekeeping ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!sym || !resolvedTf) return
    axisWidthRatchetRef.current = 0   // new sym/tf → let the axis column re-fit once
  }, [sym, resolvedTf, _barsTf, _econId])  // eslint-disable-line react-hooks/exhaustive-deps
  // T1 (history from the server) / T3 (the tail reached the market), once per timing id.
  const _marksRef = useRef({ t1: null, t3: null })
  useEffect(() => {
    const id = _timingIdRef.current
    if (!id || !snap?.restSeen) return
    const tail = all?.length ? all[all.length - 1].t : null
    if (_marksRef.current.t1 !== id) {
      _marksRef.current.t1 = id
      timingMark(id, 'T1', { historyEnd: tail, cache: snap.source === 'rest' ? 'store' : 'client-warm' })
    }
    if (_marksRef.current.t3 !== id && (snap.status === STATUS.CURRENT || snap.status === STATUS.CONTEXT)) {
      _marksRef.current.t3 = id
      timingMark(id, 'T3', { tailEnd: tail })
    }
  }, [snap])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── intraday deep history: LEFT windows through the store's scroll-back ─────────
  const _histPrependOn = isIntraday && !_isCustomTf && _intradayDeepBackfillEnabled()
    && !_hasOverride && !replayCutoff && !_pinnedFull && !_overlayActive && !!sym
  const _histRef = useRef(null)
  _histRef.current = { on: _histPrependOn, key, session: _session }
  // `dwell`: a window for the chart the member is RESTING on (the armed loop below). It goes at
  // `grid` rank: ahead of every list warm, and never behind the bars-pack ingest hold that
  // `background` waits on (a fresh profile ingests for a minute or more, and the chart on screen
  // stayed shallow all that time). A scroll-driven window stays `urgent`.
  const _loadOlder = useCallback((background, { dwell = false, bars } = {}) => {
    const r = _histRef.current
    if (!r?.on || !r.key) return Promise.resolve(null)
    const priority = dwell ? 'grid' : (background ? 'background' : 'urgent')
    // (FIX E) the session this chart shows: an extended chart's older window is the extended one (network `_pageSession`)
    return store.scrollBack(r.key, { priority, session: r.session, ...(bars ? { bars } : {}) }).then((res) => {
      if (!res || _histRef.current?.key !== r.key) return null
      const added = (res.added || 0) > 0
      // A `filling` answer is the server still fetching that window: not exhausted, ask again.
      const filling = !!res.filling
      return {
        ...res, added, filling,
        exhausted: !filling && !!(res.empty || res.refused || (res.ok && !added)),
        retryAfterMs: filling ? (res.retryAfterMs || 3000) : (res.retryAfterMs ?? null),
      }
    }, () => null)
  }, [store])
  // ⭐ 250 ms (was 900): the wait exists so a held key or a fast scan never starts a window per
  // row. A held key steps every ~40 ms and a deliberate tap-scan every ~700 ms; 250 ms still
  // skips the first and lets the chart a member stops on fill 650 ms sooner.
  // ⭐⭐ (2026-11-20) THE WAIT IS A DEADLINE, NOT A STATE. It was `_intradayDeepArmed`, StockChart state flipped true
  // 250 ms after each intraday switch (and back to false at the next one, in StockChart's render): two renders of the
  // whole chart per switch whose only consumer is the effect below. The deadline is noted when the symbol or the
  // timeframe changes, and the effect waits out what is left of it; leaving the row first cancels the wait (the
  // effect's cleanup), as clearing the timer did. (The legacy source still arms through the state.)
  const _deepArmRef = useRef({ k: null, at: 0 })
  useEffect(() => {
    _deepArmRef.current = { k: `${sym}|${resolvedTf}`, at: Date.now() + DEEP_ARM_MS }
  }, [sym, resolvedTf])
  const _histHasBase = !!snap && (snap.bars.length > 0 || !!snap.developing)
  // ⚡ (2026-12-27) THE BACKFILL BELOW, AS A RANGE PRESS SEES IT: { key, inflight, kick } while it runs. A range press whose
  // frame reaches past the rows drawn (StockChart holdRangeForWindow, rangeNav.rangeWindowHold) takes the window it would
  // read: the one in flight, or the first one begun NOW (`kick` ends the rest early). One read, never a second beside it.
  const _backfillRef = useRef(null)
  /** The next older window of the chart's key, for a range press: the backfill's (in flight, or begun now), else one asked
   *  at `urgent` rank (a chart the backfill does not run on: a grid cell, a finished backfill). Resolves with its answer
   *  (`_loadOlder`'s shape) or null. */
  const _olderNow = useCallback(() => {
    const b = _backfillRef.current
    // (its first window answered and none in flight: it rests before a retry, and `kick` would hand out that old answer again)
    if (b && b.key === _histRef.current?.key && (b.inflight || !b.answered)) return b.inflight || b.kick()
    return _loadOlder(false)
  }, [_loadOlder])
  useEffect(() => {
    if (!_intradayDeepBackfillEnabled()) return undefined
    if (!isIntraday || !sym || _isCustomTf) return undefined
    if (!_histPrependOn || !_histHasBase || !key) return undefined
    // Grid cells (backgroundWarm=false) load windows only when SCROLLED (the 2026-05-24 herd).
    if (!backgroundWarm && !deepWarm) return undefined
    let cancelled = false
    let waitId = null
    const wait = (ms) => new Promise((resolve) => { waitId = setTimeout(resolve, ms) })
    const arm = _deepArmRef.current
    const armLeft = arm.k === `${sym}|${resolvedTf}` ? Math.max(0, arm.at - Date.now()) : DEEP_ARM_MS
    // (the range press's view of this run: `kick` ends the rest now and answers with the first window; see _olderNow)
    let kick = () => {}, firstDone = () => {}
    const kicked = new Promise((resolve) => { kick = resolve })
    const first = new Promise((resolve) => { firstDone = resolve })
    const me = { key, inflight: null, answered: false, kick: () => { kick(); return first } }
    _backfillRef.current = me
    ;(async () => {
      if (armLeft > 0) await Promise.race([wait(armLeft), kicked])
      if (cancelled) return
      let tries = 0
      for (let i = 0; i < PREFETCH_WINDOWS && !cancelled;) {
        // deeper where the lake carries the key (historyPrepend.prefetchTargetBars)
        if ((store.peek(key)?.depth || 0) >= prefetchTargetBars(!!store.lakeCarries?.(key), parseKey(key)?.tf)) break
        const p = _loadOlder(true, { dwell: true })
        me.inflight = p
        const res = await p
        me.inflight = null
        me.answered = true
        firstDone(res)
        if (cancelled) break
        // A failed or still-filling window is asked again (at most DEEP_RETRIES times per
        // window, the legacy loader's count), never taken as "this symbol has no more history".
        if (!res || res.error || res.filling) {
          if (++tries > DEEP_RETRIES) break
          await wait(Math.min(Math.max(res?.retryAfterMs || 1500, 500), 5000))
          if (res?.added) { i++; tries = 0 }   // a filling window that DID add rows counts
          continue
        }
        if (!res.added || res.exhausted) break
        i++; tries = 0
      }
    })().finally(() => { firstDone(null); if (_backfillRef.current === me) _backfillRef.current = null })
    return () => { cancelled = true; if (waitId != null) clearTimeout(waitId); firstDone(null); if (_backfillRef.current === me) _backfillRef.current = null }
  }, [_histPrependOn, _histHasBase, key, _loadOlder, backgroundWarm, deepWarm, sym, resolvedTf, isIntraday, _isCustomTf])  // eslint-disable-line react-hooks/exhaustive-deps

  // ── background warm of the other timeframes: store prefetches at background rank ──
  useEffect(() => {
    if (!sym || !backgroundWarm || _hasOverride) return undefined
    // (2026-12-05) a crypto pair rides `breadthSeries` (no today-seed) but has real intraday bars: its first press of
    // 1/5/15/30/60 found nothing held and paid a round trip, so it is warmed like a stock (a breadth series stays D/W/M)
    const ORDER = breadthSeries && !roundTheClock ? ['D', 'W', 'M'] : ['D', '5', '60', '30', '15', 'W', 'M', '1']
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
    let left = false
    let lakeId = null
    let stay = null   // (lib/leftWork.js) these loads end 5 s after the last chart has left the ticker
    const id = setTimeout(() => {
      const keys = []
      for (const tf of ORDER) {
        if (tf === resolvedTf || tf === activeTfRef.current) continue
        try { keys.push(keyOf({ sym, tf, session: _session })) } catch { /* not a bars symbol */ }
      }
      // (`dwell`: what this warm makes goes first out of the registry once no chart shows `sym`: registry _evict)
      storePrefetch(keys, { priority: 'background', warm: true, signal: ac?.signal ?? null, dwell: true })
      // ⭐ ...and the lake's whole depth for the intraday ones a member flips to (2026-11-18), so a
      // later timeframe click finds it held and paints at once (the hold above never waits). Only on a
      // symbol the member STAYS on (a scan never pays ~100k rows a row), one key at a time, stopping
      // when the member leaves (review of #1795: a scan stacked loads for symbols already left).
      // network.lakeSeed skips a key already deep; the pieces come from the HTTP cache after the first time.
      const lakeKeys = (isIntraday ? keys : []).filter((k) => {   // a member on daily is not flipping intraday
        const tf = parseKey(k)?.tf
        try { return (tf === '5' || tf === '30' || tf === '60') && !!store.lakeCarries?.(k) } catch { return false }
      })
      if (!lakeKeys.length) return
      lakeId = setTimeout(async () => {
        if (pressLeftWorkOn()) stay = stayOn(sym)
        for (const k of lakeKeys) {
          if (left) return
          try { await (stay?.signal ? store.lakeSeed?.(k, { signal: stay.signal, own: true }) : store.lakeSeed?.(k)) } catch { /* a warm only */ }
        }
      }, LAKE_WARM_DWELL_MS)
    }, _intradaySmoothSwitchEnabled() ? 1600 : 600)
    return () => {
      left = true; clearTimeout(id); if (lakeId != null) clearTimeout(lakeId)
      stay?.leave()
      try { ac?.abort() } catch { /* ignore */ }
    }
  }, [sym, backgroundWarm])  // eslint-disable-line react-hooks/exhaustive-deps

  // ⭐ (2026-12-10) A DAILY CHART ON SCREEN READS ITS TICKER'S W AND M FROM THE DEVICE, so a press onto them paints the right bars
  // at once: with neither held, the press drew the weeks of the held daily, then the device's own a moment later (the
  // server's bars that differ), two paints. Two on-device reads, one after the other, each in the browser's own idle time;
  // any switch drops what is left. No request. Nothing where the device does not serve W / M (persist.wmHere), on a
  // hidden layer, in a grid cell (backgroundWarm off), or without a real idle signal (Safari).
  const _wmIdle = resolvedTf === 'D' && !!sym && !!backgroundWarm && !breadthSeries && !_hasOverride && !replayCutoff && !!bars?.length
  useEffect(() => {
    if (!_wmIdle || typeof requestIdleCallback !== 'function') return undefined
    return whileBoardShown(_askBoard, () => {
      let left = false
      let idle = null
      const read = (tfs) => {
        idle = requestIdleCallback(() => {
          idle = null
          if (left) return
          let k = null
          try { k = keyOf({ sym, tf: tfs[0] }) } catch { return }
          if (!store.persist?.wmHere?.(k)) return
          const next = () => { if (!left && tfs.length > 1) read(tfs.slice(1)) }
          const held = store.peek(k)
          if (held && (held.restSeen || held.deviceRows)) { next(); return }   // (held already: the answer, or the device's)
          deviceWarm(sym, tfs[0], { background: true, dwell: true }).then(next, () => {})
        })
      }
      const id = setTimeout(() => read(['W', 'M']), WM_IDLE_READ_MS)
      return () => { left = true; clearTimeout(id); if (idle != null) { try { cancelIdleCallback(idle) } catch { /* gone */ } } }
    })
  }, [sym, _wmIdle, store])  // eslint-disable-line react-hooks/exhaustive-deps

  return {
    bars, data, error, mutate, retry, isValidating, compareData, idbReadyForRef, idbBarsRef,
    dailyRepairTodayRef, paintSymRef, _tailCatchupRef, _lastTailStatusRef, _histMutateRef,
    _resolveDailyTodaySeed, _isCustomTf, _hasOverride, _customBaseIntraday, _intradayLike,
    _histPrependOn, _loadOlder, _olderNow, _symU, _idbBasisMismatch: false, _staleContext, _tfSwitchHold, _historyStaging,
    _historyPartial, _historyUnavailable, _studyHold,
  }
}
