// ── ATOMIC SYMBOL HANDOFF ────────────────────────────────────────────────────
//
// ⛔⛔ THE DEFECT. Selecting B tore the canvas down before B's data existed, so
// every switch went A → BLACK → B. Measured on an idle machine: the teardown
// fires on 100% of switches, and the blank window is 16ms when B is already
// warm but 226ms for an hours-behind cache and 274ms cold — plainly visible.
//
// ⭐ THE FIX IS TO STOP SHOWING StockChart A SYMBOL IT CANNOT YET DRAW. If the
// chart keeps rendering A until B is ready, its own teardown never fires
// mid-switch, A stays coherent, and B arrives already paintable. No second
// chart, no snapshot, no overlay — one chart, shown one coherent symbol at a
// time.
//
//   A identity + A chart  →  prepare B off the visible path  →  atomic commit
//                         →  B identity + B current-enough chart
//
// ⛔ THERE IS STILL EXACTLY ONE SYMBOL AUTHORITY. The colour group remains the
// only writable symbol state; `displayedSym` is a RENDER LAG derived from it,
// never persisted, never written back, and it always converges on the request.
// Nothing reads it to decide what to fetch or what to save — it decides only
// what is on screen this frame.
//
// ⚠️ MIXED IDENTITY IS THE FAILURE MODE THIS EXISTS TO PREVENT, so the lag
// covers the WHOLE identity surface (header, company, quote, dock, holdings,
// legend) by being applied at the ChartWidget boundary — above every consumer —
// rather than inside the chart where half of them live outside its tree.

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { BoardVisibilityContext, boardHiddenNow, boardIsHiding, forwardWhileShown, useLayerBoard, whileBoardShown } from '../components/chart/boardVisibility'
import { settleAction, BURST_SETTLE_MS } from './useSymbolSettle'
import { pressWholeCopyOn } from '../components/chart/pressSwitch'
import { groupJoin, groupLeave, groupReady, registerMember, settleClock, createSettleClock, decisionFor, subscribeDecisions, latestOnly, observeGroupSwitches } from './handoffGroups'
import { memPeek } from '../utils/barsMemCache'
import * as legacyPrefetch from '../utils/prefetchBars'
import * as storePrefetch from '../data/barStore/prefetch'
import { BARSTORE } from '../components/chart/barStoreSwitch'
import { COVER_ROWS } from '../data/barStore/coverRows'
import { viewCacheTf, viewShowExtended, viewShowOvernight } from '../utils/viewSession'
import { isCurrentEnoughForPaint } from '../utils/marketSession'
import { isNativeTf, fetchTf, resampleSpec, baseBarsFor } from '../components/chart/timeframes'
import { columnsReadyFor, whenColumnsReady, warmColumnsFor } from '../components/chart/engine/serverCompute'
import { deviceStoreEnabled } from '../data/deviceStore/switch'
import { deviceSource, deviceStoreDs } from '../data/deviceStore/source'
import { noteDeviceSwitch, exposeDeviceDiag, deviceDiagOn, packOfWhy } from '../data/deviceStore/diag'
import { deviceSlotFor } from '../data/deviceStore/extHours'
import { ethSwitchOn } from '../data/deviceStore/ethSwitch'
import { seriesCacheTf } from '../components/chart/barTime'
import { inRegularSession } from '../data/deviceStore/fresh'
import { serverNow } from '../lib/serverClock'
import { onChartPaint, viewNeed, VIEW_LOOKBACK_ROWS } from '../components/chart/paintLog'
import { memberViewDate } from '../components/chart/viewDate'
import { viewWindowOfMemberDate } from '../components/chart/viewWindow'
import { flipReadyFor, flipSoonFor, whenFlipReport, FLIP_WAIT_MS, flipSwapCan, flipSwapApply, flipFreshenWould, flipFreshen } from '../components/chart/flipReady'
import { switchObserver, chartPainted, noteSwitchRoute, setSwitchEnv, ROUTE_NOW, ROUTE_DEFERRED, ROUTE_DAILY_HOLD, ROUTE_PREPARE, SWITCH_HOLD_WHY } from '../lib/switchSpeed'
import { HANDOFF_HANG_MS, CHAIN_MIN_OWN_MS, RECHECK_MAX, REPORTED_HOLD_MAX_MS, HOLD_LOOK_MS } from './handoffBudget'
import { noteForcedCommit, clearForcedCommit } from './forcedCommit'

const INTRADAY = new Set(['1', '5', '15', '30', '60'])
import { HANG_COVER_GRACE_MS, COLUMNS_WAIT_MS } from './handoffBudget'
import { parseRatio } from '../lib/ratioSymbol'
export { HANG_COVER_GRACE_MS, COLUMNS_WAIT_MS }

// ⭐ P3-S1: the handoff prepares through the SAME source the chart reads (chart/barStoreSwitch.js,
// read once at module load). Under BARSTORE: the store's facade (data/barStore/prefetch) — its
// prepare ensures THE key the chart subscribes to (no SWR preload: the chart reads the store),
// its peek is the store's status, and the held-set test reads the store (`peekBars`) instead of
// the mem cache alone.
const P = BARSTORE ? storePrefetch : legacyPrefetch
// ⭐ The on-device store (data/deviceStore, per-browser switch 'uct.deviceStore'): a CURRENT device copy paints at
// once (storePrefetch.devicePaints), not after the deep joins the switch otherwise waits for. The switch is ONE
// decision per page load (switch.js, review of #2537 M3): this read, the BarStore's and the diagnostics' below agree.
const DEVICE = BARSTORE && deviceStoreEnabled()
const devicePaints = (sym, tf, opts) => DEVICE && storePrefetch.devicePaints(sym, tf, opts)
/** The chart's own device refusal for the key (sym, tf) shows, NOW (prefetch.deviceHold), or null. Device store on only. */
const deviceHoldFor = (sym, tf, opts) => {
  if (!DEVICE) return null
  try { return storePrefetch.deviceHold?.(sym, tf, opts) ?? null } catch { return null }
}
// the worker's rule for a switch the device did not paint (diag.js); null source (the page's store is off): nothing loads
const deviceWhy = (sym, tf) => { const src = deviceSource(); return src ? src.why(sym, tf) : Promise.resolve('no-client') }
// ⭐ DIAGNOSTICS FOR A TESTER ONLY (review of #2537, L2: diag.deviceDiagOn): a record costs a worker lookup per switch
// the device did not paint, which no member on the default should pay. Read once per page load, like DEVICE.
const DIAG = DEVICE && deviceDiagOn()
/** (2026-12-19) The record's `rt`: this chart's device reads sent in the last this-many ms (diag.js). */
const RT_WINDOW_MS = 5000
if (DIAG) exposeDeviceDiag({ liveTiming: () => deviceSource()?.liveTiming?.() ?? null })
// ⭐ THE FIELD INSTRUMENT FOR SWITCH SPEED (lib/switchSpeed.js, 2026-11-23), wired once per page load: it is told
// of each key press by the group (handoffGroups.beginGroupSwitch), of each member chart's paint record
// (chart/paintLog), and of this page's two facts (the device store's one answer, the regular session). It counts
// press-to-frame times into fixed buckets, for every member, and is read by no decision here.
observeGroupSwitches(switchObserver)
onChartPaint(chartPainted)
// (the session is the SERVER'S: fresh.inRegularSession names no clock of its own)
// `ds` (2026-12-08): the device store's state for the finest chart, by the timeframe its rows are read under (a custom
// timeframe's native base: fetchTf); a cached read (source.deviceStoreDs), field data only
// `eth` (2026-12-29): are the extended-hours copies SWITCHED ON for this device? Switched on, not downloading: they are
// kept only where the store is on and the account's chart shows them. ⛔ THE FUNCTION IS HANDED OVER, NEVER CALLED HERE:
// the first call of ethSwitchOn() fixes its answer for the page load, and this line runs at module load, before the
// app's own sign-in answer. The instrument calls it only as a report is built, after a press (switchSpeed._snapshot)
// `ethp` (2026-12-29): what an extended chart was drawn from (extCopyOf), asked in its own paint pass; field data only
// `live` (2026-12-30): where a chart stands with its running candle (liveCandleOf), asked in the picture's frame; field data only
setSwitchEnv({ store: DEVICE, rth: () => inRegularSession(serverNow()), ds: (tf) => deviceStoreDs(fetchTf(String(tf))), eth: ethSwitchOn, ethp: DEVICE ? extCopyOf : null, live: BARSTORE ? liveCandleOf : null })
/**
 * ⭐ (2026-11-20, the owner's cold path) ROWS THAT COVER THE VIEW PAINT AT ONCE. A cold switch reproduced in
 * the owner's layout (D + 30m, four averages): every 30m handoff took the intraday prepare with the lake's
 * depth still due, and waited median 564 ms (p90 711) for it AFTER the server's 1,120 rows had landed
 * (~110 ms); the 30m chart showed the previous ticker that long. The daily side waited the deep join the
 * same way. A view needs its visible bars (~200 at the default zoom) plus the longest lookback the averages
 * use (200 bars) to draw exactly what the whole history would draw there; COVER_ROWS is that with a margin,
 * and the chart's render window (newest >= 600 rows) holds no more. So a held key with this many rows paints
 * now, and the depth joins behind the view (it moves no right-edge geometry; the first-paint rails hold it).
 */
export { COVER_ROWS }
// (the rows a member's first paint needs: chart/paintLog viewNeed, one rule for the switch and the double buffer's flip)
export { VIEW_LOOKBACK_ROWS, viewNeed }
// (`upTo`: heldRows counts a regular-hours view's rows from the newest back only as far as the question needs)
// (#3034) the hang guard's last look (prefetch.coverIfCut); never throws (a source without it: false)
const coverIfCut = (sym, tf, opts) => { if (!BARSTORE) return false; try { return !!storePrefetch.coverIfCut?.(sym, tf, opts) } catch { return false } }
const covers = (sym, tf, opts = {}, need = COVER_ROWS) => BARSTORE && (storePrefetch.heldRows?.(sym, tf, { ...opts, upTo: need }) ?? 0) >= need

// ⭐⭐ ONE FRAME FOR THE WHOLE GROUP (owner, hard rule, 2026-11-20). WHEN a member of a linked group shows a
// new symbol lives in ./handoffGroups.js: the key handler's DECISION (every member can show it now: one
// synchronous render, one commit) and, when it says no, the bounded ROUND (moved there unchanged, 2026-11-21).
// Re-exported under the names the round had here.
export { GROUP_SYNC_MS } from './handoffGroups'
export { __resetHandoffGroupsForTests as __resetGroupRoundsForTests } from './handoffGroups'
let _memberIds = 0

/** Does the chart's source already hold a D/W/M set for (sym, tf)? */
function holdsDailySet(sym, tf) {
  if (BARSTORE && storePrefetch.holdsBars(sym, tf)) return true   // count only: no legacy array per switch
  return !!memPeek(sym, viewCacheTf(tf))?.length
}

/** Is a bar series current enough to become the FIRST VISIBLE FRAME for (tf)?
 *  Daily and non-native codes are always eligible — the frontier arithmetic is
 *  intraday bucket maths, and a custom tf resolves through its native base. */
function seriesDisplayable(bars, tf) {
  if (!bars?.length) return false
  if (!INTRADAY.has(String(tf))) return true
  const lastT = bars[bars.length - 1]?.t
  if (typeof lastT !== 'number') return false
  return isCurrentEnoughForPaint(lastT, tf, { nowMs: serverNow() })   // (the server's clock: review of #4330)
}

/** SYNCHRONOUS readiness — the fast path. A neighbour the warmer already
 *  promoted to the mem cache commits in the SAME tick, so a warm switch pays
 *  nothing for this coordinator (measured ~19ms TC, and that must not move). */
// `showExtended`: the PANE's extended-hours setting (the chart key of 60m depends on it). Under
// BARSTORE it selects the key through the facade's ONE view-key function (the chart's own);
// omitted → the view-global fallback (the legacy source keeps that rule).
export function peekDisplayable(sym, tf, { showExtended, viewWindow = null } = {}) {
  if (!sym || !tf) return false
  // Anything the handoff does not govern is displayable by definition.
  if (!isNativeTf(tf) || !INTRADAY.has(String(tf))) return true
  if (BARSTORE) return storePrefetch.peekDisplayable(sym, tf, { showExtended, viewWindow })   // the store's status: context | current
  // The key the chart in this view reads ('60e' = 60m on the extended clock grid).
  return seriesDisplayable(memPeek(sym, viewCacheTf(tf)), tf)
}

/** paint identity -> its chart's view ref (`showExtended`): what extCopyOf and liveCandleOf read, no other */
const _viewOf = new WeakMap()
/** (2026-12-29, field data only: lib/switchSpeed `ethp`) The chart painting under `member` drew `sym` at `tf`: what the
 *  device's extended-hours copy had to do with it (prefetch extCopyIn), or null where no such copy can answer: a
 *  regular-hours chart, the 24-hour view (its night bars are in no pack), a window at a date, D/W/M. */
export function extCopyOf(member, sym, tf) {
  const { showExtended, viewWindow } = sessOf(_viewOf.get(member)?.current.showExtended, member, tf)
  if (viewWindow || viewShowOvernight() || !(showExtended ?? viewShowExtended())) return null
  return storePrefetch.extCopyIn(sym, tf)
}

/** (2026-12-30, field data only: lib/switchSpeed `live`) The chart painting under `member` shows `sym` at `tf`, pressed `ago` ms ago:
 *  where it stands with its running candle (prefetch liveCandle), or null where it has none to wait for. */
export function liveCandleOf(member, sym, tf, ago) {
  return storePrefetch.liveCandle(sym, tf, { ...sessOf(_viewOf.get(member)?.current.showExtended, member, tf), ago })
}

/** The pane's session option for (showExtended): a boolean, or a ref read now (see the hook's param).
 *  ⭐ (review of #2947, H2: charts at any date) ...and the KEY the chart reads: a member whose chart the date box sent to a
 *  past date (chart/viewDate memberViewDate) reads the window ending there on intraday (chart/viewWindow), so every
 *  readiness check, the prepare and the hold of its switch name THAT key (`viewWindow`), never the plain one: the plain
 *  key's newest rows are another set (held and covering, they showed a chart whose window was still cold). */
function sessOf(showExtended, member = null, tf = null) {
  const ext = (showExtended && typeof showExtended === 'object') ? showExtended.current : showExtended
  const viewWindow = member && tf ? viewWindowOfMemberDate(memberViewDate(member), tf) : null
  return viewWindow ? { showExtended: typeof ext === 'boolean' ? ext : undefined, viewWindow } : { showExtended: typeof ext === 'boolean' ? ext : undefined }
}

const DAILY_SYM = /^[A-Z0-9.^-]{1,12}$/i
/** Is the daily copy held for `sym` one the chart would refuse to paint (prefetch.dailyCopyRefused)? Never throws. */
function copyRefused(sym, tf) {
  if (!BARSTORE) return false
  try { return storePrefetch.dailyCopyRefused?.(sym, tf) === true } catch { return false }
}
/** (2026-12-30) Is it the server's own answer, from before the last close (prefetch.dayAnswerBehind)? Never throws. */
function answerBehind(sym, tf) {
  if (!BARSTORE) return false
  try { return storePrefetch.dayAnswerBehind?.(sym, tf) === true } catch { return false }
}
/** ⛔ (review of #3391, a) Is the lake's depth DUE for an intraday key: pending, and not failed (prefetch lakeUnavailable)?
 *  A failed lake load is expected within no bound: the switch commits at once and the chart's first paint says it is short
 *  (useBarSnapshotBars `_historyUnavailable`). (a source without the read, a test's partial prefetch: unknown is not failed) */
function lakeDue(sym, tf, sess) {
  if (!storePrefetch.lakePending(sym, tf, sess)) return false
  try { return !storePrefetch.lakeUnavailable?.(sym, tf, sess) } catch { return true }
}
// ⛔ (lead's ruling on the re-review of #3381) ONLY A DUE DEEP HISTORY HOLDS A SWITCH. One that failed, was shed or answered
// partial (prefetch deepUnavailable) is not expected within any bound: holding for it is only delay before the same short
// paint. The switch commits at once and the chart says so (useBarSnapshotBars `_historyUnavailable`, its first-paint note).
/** Must a D/W/M switch hold the previous chart (the bounded daily prepare) before it can show `sym`?
 *  ⛔ D/W/M NEVER WAITS ON THE INTRADAY PREPARE, BUT IT MUST NOT BLANK EITHER. Measured on production: a daily
 *  symbol not yet in memory committed at once and tore the canvas down, 2 blank frames for a disk-cached name and
 *  6 (~100 ms) for one never seen, then repainted in the same place. So a daily symbol not already in memory is
 *  promoted (or fetched) first, and A stays whole meanwhile. A pseudo symbol (`$IDX:…`) has no bars lane.
 *  ⭐ ...AND A HELD SET PAINTS AT ONCE ONLY WHEN ITS DEEP HISTORY IS NOT STILL DUE (2026-11-19, owner: "about 200
 *  bars instantly and then the rest shortly after, definitely in 2 phases"): a shallow held set (the pack's ~300
 *  rows) whose deep history has not joined goes through the same bounded prepare, which waits for the join. */
function dailyHoldNeeded(sym, tf, need = COVER_ROWS) {
  return dailyHoldWhy(sym, tf, need) !== null
}
/** (2026-12-09, members' field data: `daily-hold` 2/24 within 60 ms) WHICH RULE HELD IT, one of SWITCH_HOLD_WHY
 *  (lib/switchSpeed), or null when the D/W/M switch need not hold: the switch route record (noteSwitchRoute) and a
 *  tester's DIAG gate (`route:daily-hold:<why>`) both name it. The one rule; dailyHoldNeeded is this being non-null.
 *    'promote'        (a) the set is not held in memory yet, or what is held is a copy the chart refuses to paint
 *                     (copyRefused): promoted or fetched first
 *    'deep-uncounted' (b) a source that cannot count rows, the deep history due and the device's copy not painting
 *    'deep-device'    (b) the deep history due, no answered rows covering the view, and the device's copy not painting
 *    'deep-short'     (b) the same, the device's copy painting but holding fewer rows than the view draws */
function dailyHoldWhy(sym, tf, need = COVER_ROWS) {
  if (!(isNativeTf(tf) && !INTRADAY.has(String(tf)) && DAILY_SYM.test(String(sym)))) return null
  if (!holdsDailySet(sym, tf)) return 'promote'
  if (!BARSTORE) return null
  // ⛔ (2026-12-30, pressSwitch `dayReturn`) ...NOR DOES AN ANSWER FROM BEFORE THE LAST CLOSE, however many rows it covers the view with:
  // read at 15:40 and pressed at 17:05 it was shown with 15:40's candle, then the day's. Asked again first, as (a).
  if (answerBehind(sym, tf)) return 'promote'
  // ⭐⭐ (2026-11-27, the owner's repro: a daily chart zoomed out to ~1,000 bars, a cold ticker typed) A HELD SET PAINTS
  // AT ONCE ONLY WHEN IT COVERS THE VIEW (`need`, viewNeed). The device's daily copy (350 rows) painted at once whatever
  // the view (`devicePaints`), and the deep history then filled the screen in. Short of the view, the switch holds while
  // the deep history is still due; with nothing more coming (its join settled) it paints what there is.
  const rows = storePrefetch.heldRows?.(sym, tf, {}) ?? 0
  const deep = !!storePrefetch.deepPending(sym, tf)
  // (a count of zero: a source that cannot count rows, so the rule before this one decides, unchanged)
  if (!rows) return deep && !devicePaints(sym, tf) ? 'deep-uncounted' : null
  // nothing more is coming (the deep history joined or settled): what is held is the set...
  // ⛔ (2026-12-09) ...UNLESS IT IS A SAVED COPY THE CHART ITSELF REFUSES (an earlier day's: prefetch.dailyCopyRefused). It
  // was shown at once, drew nothing, and a linked group's daily chart came up alone after its answer.
  if (!deep) return copyRefused(sym, tf) ? 'promote' : null
  // the deep history still due: shown now only on rows that cover the view and that the chart paints: this life's
  // answer (a saved copy alone may be behind, and the chart refuses it), or the device's current copy
  if (covers(sym, tf, { answered: true }, need)) return null
  if (!devicePaints(sym, tf)) return 'deep-device'
  if (rows >= need) return null
  return 'deep-short'
}

/** ⭐ ONE PAINT, THE WHOLE CHART (2026-11-17, owner: "a good chunk, then the rest a quick blink later"). A held
 *  key paints at once only when the lake's whole depth is not still due for it (or the device's copy, or rows
 *  that cover the view, paint it); otherwise the intraday prepare waits for that join. */
function paintsWholeNow(sym, tf, sess, need = COVER_ROWS) {
  return paintsWholeWhy(sym, tf, sess, need) === null
}
/** (2026-12-19, the 12-18 sweep: 47 `prepare` switches of a painting device copy, `pre=paints`, whose record could not say
 *  which rule sent them to the prepare) paintsWholeNow's ONE RULE, naming the refusal: null when the key paints whole now,
 *  else 'behind' (peekDisplayable refused it), 'empty' (no row counted, the lake's depth due and the device's copy not
 *  painting), or 'short' (rows held short of `need`, and no proof of the whole series). paintsWholeNow is this being null;
 *  the switch record's `prep` (prepWhy) details it. */
function paintsWholeWhy(sym, tf, sess, need = COVER_ROWS) {
  if (!peekDisplayable(sym, tf, sess)) return 'behind'
  if (!(BARSTORE && INTRADAY.has(String(tf)))) return null
  const ftf = fetchTf(tf)
  // ⭐⭐ (2026-11-27, owner: "a small portion of the candles right away and then the rest") NEVER A SHORT FIRST PAINT.
  // A held key paints at once only when it holds the rows the member's view will draw (`need`, viewNeed). The device's
  // copy of a never-opened ticker (~300 newest 5m rows, 600 1m) painted at once whatever the view (`devicePaints`), and
  // the server's answer and the lake's depth then filled the screen in; it now paints at once only where it covers the
  // view, like any other copy. A copy short of the view waits for the rows that cover it (the prepare: the answer, the
  // lake's join, bounded by LAKE_JOIN_WAIT_MS), unless nothing more is coming: the lake settled and the server answered
  // this life (a young listing paints what there is).
  // ⛔ (2026-12-09) ...AND "NOTHING MORE IS COMING" IS PROVED, never read off a lake that is merely not due (a FAILED lake is
  // not due): the store holds the name's whole series (prefetch.holdsWholeSeries: the server's stated oldest row
  // reached, `series_from`, saved with the copy, or the lake's complete join). A saved copy topped up by a delta, its lake
  // failed, painted short; the prepare now asks that copy's full read, and the switch commits on it. The proof stands in
  // for "the server answered this life": a thin name proved whole and reloaded paints at once, with no request.
  const rows = BARSTORE ? (storePrefetch.heldRows?.(sym, ftf, { ...sess, upTo: need }) ?? 0) : 0
  // (a count of zero from a source that cannot count rows: the rule before this one decides, unchanged)
  // ⛔ (2026-12-09, the 12-09 miss ledger: NDII, JUDB, IQEI committed in 7 ms, never painted) ...BUT A ZERO THE STORE
  // COUNTED IS NO SUCH SOURCE: the key holds rows and the view draws none of them (prefetch.viewDrawsNone, the chart's own
  // regular-hours rule: barTime.rthRowCount), and the chart drew nothing. It is a copy short of the view like any other:
  // shown at once only on proof that nothing more is coming (the chart then says it has no bars yet), else prepared.
  if (!rows && !viewDrawsNone(sym, ftf, sess)) return lakeDue(sym, ftf, sess) && !devicePaints(sym, ftf, sess) ? 'empty' : null
  if (rows >= need) return null
  // ⭐⭐ (2026-12-14, the live-market sweep of 12-14: 72 slow switches on thin and young names, p50 268 ms, all of them held
  // for the lake's load to settle) ...AND THE PROOF NEEDS NO LAKE: the rows held reach the oldest row the series has, so a
  // load still due can bring nothing older (prefetch _joined, the prepare's side of the same rule). Without the proof,
  // nothing here changed: a short copy still waits for the rows, or the proof.
  return holdsWholeSeries(sym, ftf, sess) ? null : 'short'
}
/** (diagnostics, the switch record's `prep`) WHY THE SWITCH WENT TO THE INTRADAY PREPARE, read when its route was decided
 *  (paintsWholeWhy, on the routed key and need): 'behind:<rule>' (prefetch.newestBarWhy), 'empty', or
 *  'short:<rows>/<need>:whole=<proof>' (the rows the view draws, and what the store's whole-series proof said: prefetch
 *  wholeSeriesWhy, e.g. 'no(from=-,src=device,rth=0)'); null when it would paint now. Read by no decision. */
function prepWhy(sym, tf, sess, need) {
  try {
    const why = paintsWholeWhy(sym, tf, sess, need)
    const ftf = fetchTf(tf)
    if (why === 'behind') return `behind:${storePrefetch.newestBarWhy?.(sym, ftf, sess) ?? 'unknown'}`
    if (why !== 'short') return why
    const rows = storePrefetch.heldRows?.(sym, ftf, { ...sess, upTo: need }) ?? 0
    return `short:${rows}/${need}:whole=${storePrefetch.wholeSeriesWhy?.(sym, ftf, sess) ?? 'unknown'}`
  } catch { return 'error' }
}
/** (paintsWholeNow) the store counted the rows the view draws and it is none (prefetch.viewDrawsNone); false for a source
 *  without the read */
function viewDrawsNone(sym, tf, sess) {
  try { return storePrefetch.viewDrawsNone?.(sym, tf, sess) === true } catch { return false }
}
/** (the intraday prepare) neither the server nor the lake has an older row (prefetch.nothingOlder); false for a source
 *  without it, or a failure */
function nothingOlder(sym, tf, sess) {
  try { return storePrefetch.nothingOlder?.(sym, fetchTf(tf), sess) === true } catch { return false }
}
/** (the intraday prepare, reported) its older window came back empty, the rows held still starting where they did
 *  (prefetch.olderWindowEmpty); false for a source without the read, or a failure */
function olderWindowEmpty(sym, tf, sess) {
  try { return storePrefetch.olderWindowEmpty?.(sym, fetchTf(tf), sess) === true } catch { return false }
}
/** (diagnostics, the switch record's `hold`) why the intraday prepare's rows were not shown: 'unreported' (the prepare had not
 *  reported: the record's `wait` names its await), 'short:<rows>/<need>', 'behind:<rule>' (a bar behind the clock, and the
 *  rule of prefetch.newestBarWhy that refused it), or null. Read by no decision.
 *  (2026-12-26, review of #6538 F6) A short hold on a key the extended-hours band cut shortened reads
 *  'short:<rows>/<need>:ext-band=<rows cut>' (prefetch.extBandCutOf): the A/B counts the first paints that waited for the
 *  lake because of the cut. */
function holdReason(sym, tf, sess, need, reported) {
  try {
    if (!reported) return 'unreported'
    const rows = storePrefetch.heldRows?.(sym, fetchTf(tf), { ...sess, upTo: need }) ?? 0
    if (rows < need) {
      let cut = 0
      try { cut = storePrefetch.extBandCutOf?.(sym, fetchTf(tf), sess) || 0 } catch { cut = 0 }
      return cut > 0 ? `short:${rows}/${need}:ext-band=${cut}` : `short:${rows}/${need}`
    }
    return peekDisplayable(sym, tf, sess) ? null : `behind:${storePrefetch.newestBarWhy?.(sym, fetchTf(tf), sess) ?? 'unknown'}`
  } catch { return null }
}
/** (the intraday prepare) the server's answer is held, it covers the view, and only its newest closed bar is unproved
 *  (prefetch.onlyNewestUnproven); false for a source without the read, or a failure */
function coversButNewest(sym, tf, sess, need) {
  try {
    return storePrefetch.onlyNewestUnproven?.(sym, fetchTf(tf), sess) === true
      && (storePrefetch.heldRows?.(sym, fetchTf(tf), { ...sess, upTo: need, answered: true }) ?? 0) >= need
  } catch { return false }
}
/**
 * ⭐⭐ (2026-12-14, the extended-hours sweep of 12-14 03:30-04:05 ET: 16 switches held to the 4 s hang guard, 2 the day before)
 * (the intraday prepare, once it has REPORTED) MAY THE ROWS HELD BE SHOWN THOUGH THEY DO NOT SETTLE THE SWITCH? Read only
 * REPORTED_HOLD_MAX_MS after the report (handoffBudget). Two kinds were held to the guard for nothing:
 *   - SHORT OF THE VIEW (`hold=short:<rows>/600`, 9 switches: DIRT 5 rows, JHMC 2, NYV 4, PQXX 187...): a thin or young name's
 *     answer IS its rows, and only the two proofs (`series_from`, nothingOlder: the server's `held_from` AND the lake's
 *     settle, which an extended key the lake brings nothing for never has) could show it before the guard. The prepare
 *     reports once its own older windows came back empty, so nothing more was on its way: the guard painted the same rows.
 *   - THE SESSION'S OPENING BAR (`hold=behind:open`, 4 switches, 04:00:29-04:01:15 ET): every copy of a name not yet open
 *     lacks it, the store lands it 7-42 s late at the open and a thin name prints none: the guard could never be beaten.
 * True only on THIS PAGE's answer (heldRows `answered`: never a saved, lake or device copy, never a `filling` one), and never
 * on a copy whose rows may be wrong: a full re-read due, a history rev pending or an error ('reread'), a hole before the
 * forming bar ('gap'), a proof that stops short of a running session ('no-proof', 'proof-short') or a name printing now
 * ('active', 'printing'): those keep the hang guard, as before. A copy the store reads current (peekDisplayable) is short of
 * the view only, and is refused for 'reread' alone (newestBarWhy's later rules judge a copy BEHIND the clock).
 * ⛔ THE TRADE-OFF: a row that lands after this is a second paint (older bars in on the left, the opening bar on the right),
 * where the 4 s guard painted it once, 3.6 s later; the bars shown are this page's answer either way.
 */
const REPORTED_SHOWS_WHY = new Set([null, 'open'])
function reportedShows(sym, tf, sess) {
  try {
    const ftf = fetchTf(tf)
    if (!((storePrefetch.heldRows?.(sym, ftf, { ...sess, answered: true, upTo: 1 }) ?? 0) > 0)) return false
    const why = storePrefetch.newestBarWhy?.(sym, ftf, sess)
    if (why === undefined) return false   // (a source without the read)
    if (peekDisplayable(sym, tf, sess)) return why !== 'reread' && why !== 'unanswered' && why !== 'unserved'
    return REPORTED_SHOWS_WHY.has(why)
  } catch { return false }
}
/** (paintsWholeNow) the store's proof that it holds the name's whole series for the key; false for a source without it */
function holdsWholeSeries(sym, tf, sess) {
  try { return storePrefetch.holdsWholeSeries?.(sym, tf, sess) === true } catch { return false }
}

/**
 * ⭐⭐ (2026-11-28, the cold-coverage run: 4h + 2h zoomed out, a typed cold ticker, a short first page and then the jump on
 * 6 of 6 presses) A CUSTOM INTRADAY TIMEFRAME IS DECIDED ON THE NATIVE KEY IT IS DRAWN FROM. A 4h or 2h chart resamples
 * the 60m key (timeframes.resampleSpec), and the switch passed every custom code straight through ('now'), so it painted
 * whatever 60m rows were held (the first page: 287 4h bars under a ~790-bar view) and the lake's depth then rebuilt the
 * chart. The switch now asks its native base the same questions a native chart's switch asks (held, displayable, the
 * lake's depth due), with the view's need in BASE rows (timeframes.baseBarsFor: four 60m rows per 4h bar at most).
 * A native code, or a custom code on a D/W/M base, is returned unchanged.
 */
export function routeView(tf, need) {
  // (the BarStore only: there a custom chart reads its base key from the store, the key this coordinator counts; the
  // legacy source's custom chart fetches its own base window, which this coordinator has no view of: straight through)
  const spec = !BARSTORE || isNativeTf(String(tf)) ? null : resampleSpec(String(tf))
  if (!spec || spec.kind !== 'intradaySession' || !INTRADAY.has(String(spec.base))) return { tf, need }
  return { tf: String(spec.base), need: baseBarsFor(String(tf), need) }
}

/**
 * (2026-12-06) DOES THE CHART OF `sym` SAY "NO DATA" NOW (prefetch.noDataNow: the server said so in this life, or the
 * nightly build proved the symbol has no intraday bars)? About one typed ticker in ten is such a symbol, and its switch
 * waited a server round trip to show that note. There is nothing to prepare, join or hold for: the switch shows it in the
 * key's own task, with no wait for its panes' columns (they have no bars to compute from). The shown chart's own
 * subscription still asks the server, and its answer wins. `tf`: a native key's timeframe (routeView's, for a custom
 * code). Only under the BarStore; false on any doubt (a source without the read: a test's partial prefetch).
 */
function noDataFor(sym, tf, sess) {
  if (!BARSTORE || !sym || !tf || !isNativeTf(String(tf))) return false
  const intraday = INTRADAY.has(String(tf))
  try { return storePrefetch.noDataNow?.(sym, intraday ? fetchTf(tf) : tf, intraday ? sess : {}) === true } catch { return false }
}

/** How a switch to `sym` can be shown, decided synchronously (pure: reads the caches, starts nothing):
 *   'econ'       an economic series (`ECON:USCPI`): no bars lane, the chart loads it itself; shown at once
 *   'daily-hold' a D/W/M set to promote or join first (dailyHoldNeeded): the bounded daily prepare
 *   'now'        displayable and whole (or a code this coordinator does not govern): shown once its panes'
 *                server columns have landed (COLUMNS_WAIT_MS)
 *   'flip-wait'  as 'now', but the double buffer's hidden layer is set to it and still drawing it: held until that
 *                layer reports or FLIP_WAIT_MS, then shown as 'now' (the double buffer flips, or switches as ever)
 *   'prepare'    the intraday prepare, then shown on what it reports */
function sameTaskRoute(sym, viewTf, sess, viewNeedRows = COVER_ROWS, member = null) {
  if (/^ECON:/i.test(String(sym))) return 'econ'
  // ⭐ A RATIO IS READY WHEN EVERY LEG IS (its candles are combined from theirs in the render that shows it): shown in this
  // task like an economic series (no bars, columns or device copy of its own), else held while its legs are prepared
  const ratio = parseRatio(sym)
  if (ratio && member && flipReadyFor(member, sym)) return 'econ'   // (the hidden layer holds it drawn)
  if (ratio) return ratio.legs.every((leg) => sameTaskRoute(leg, viewTf, sess, viewNeedRows) === 'now') ? 'econ' : 'ratio-hold'
  // ⭐⭐ (2026-11-28, COV-def-wm-arrows: the W+M board never moved on 5 of 12 presses) A ROW THE DOUBLE BUFFER'S SHADOW
  // CAN FLIP TO IS SHOWN AT ONCE: the flip shows it whole (its own decision, asked early: chart/flipReady.js). The daily
  // hold below held it instead, and a hold longer than the gap between presses was left for the next one.
  if (member && flipReadyFor(member, sym)) return 'now'
  const { tf, need } = routeView(viewTf, viewNeedRows)   // (a custom intraday code: its native base's rows)
  // (2026-12-06) a key that says "no data" now is shown now: before the daily hold and the flip wait, which wait for rows
  if (noDataFor(sym, tf, sess)) return 'now'
  if (dailyHoldNeeded(sym, tf, need)) return 'daily-hold'
  // ⚡ (2026-12-04, chart/flipReady.js FLIP_WAIT_MS) ...unless the double buffer's hidden layer is already drawing this
  // very row: then the row is held for that layer's report (bounded), and the flip shows it instead of a second draw
  if (paintsWholeNow(sym, tf, sess, need)) return member && flipSoonFor(member, sym) ? 'flip-wait' : 'now'
  // ⛔ THE INTRADAY PREPARE IS FOR INTRADAY ONLY. A custom code on a D/W/M base (2D, 2W, 3M...) passes straight
  // through; a custom intraday code (2m, 45m, 2h, 4h...) was mapped to its native base above (routeView).
  if (!isNativeTf(tf) || !INTRADAY.has(String(tf))) return 'now'
  return 'prepare'
}

/** (2026-12-13) The device slot the switch's read asked (deviceStore/extHours deviceSlotFor): an extended chart's is the
 *  extended-hours pack's ('e60'), so its `why` is that file's rule. Asked of the regular-hours slot, the night sweep of
 *  2026-12-13 read 'ext:seed-only:no-day' (the x pack's rule, a copy it held) for 1,381 extended charts no extended pack
 *  held. The regular-hours slot when the device reads none of them. */
function _diagSlot(vtf, intraday, sess) {
  if (!intraday) return vtf
  try {
    const ext = typeof sess?.showExtended === 'boolean' ? sess.showExtended : viewShowExtended()
    return deviceSlotFor(seriesCacheTf(vtf, ext), ext) ?? vtf
  } catch { return vtf }
}

/** ⭐ DIAGNOSTICS (a tester's page only: DIAG, the device store on AND diag.deviceDiagOn): ONE record per switch, at
 *  its commit, of what the first frame is built
 *  from and, when it is not the device copy, which rule refused it (data/deviceStore/diag.js). Read by no
 *  decision; a failure here never costs the switch. */
function noteDeviceFor(sym, tf, sess, outcome, pre = null, gate, route = null, member = null) {
  if (!DIAG) return
  try {
    const intraday = INTRADAY.has(String(tf))
    const vtf = intraday ? fetchTf(tf) : tf
    const v = storePrefetch.deviceVerdict(sym, vtf, intraday ? sess : {})
    // queue: the device client's reads in flight at this commit (a held arrow's backlog, if any)
    let queue = null
    try { queue = deviceSource()?.inFlight?.() ?? null } catch { queue = null }
    // `gate` (2026-11-23): the key handler's decision for this chart: null = it could show it in the key task;
    // 'settle' | 'route:daily-hold:<why>' | 'route:prepare' | 'columns' = the gate it failed (decisionGateFor); 'unasked' = an
    // earlier chart of the group failed first, so this one was not asked
    // (2026-12-08) an 'error' names the prepare's reason, 'error:<reason>' (prefetch.prepareErrorWhy): the record said only
    // 'error' for 22 production switches whose every bars read answered 200 (the request was aborted under the prepare)
    let out = outcome
    if (outcome === 'error') {
      let why = null
      try { why = storePrefetch.prepareErrorWhy?.(sym, vtf, intraday ? sess : {}) ?? null } catch { why = null }
      out = `error:${why ?? 'unknown'}`
    }
    // ⭐ (2026-12-09, the 12-09 miss ledger: 4 s hangs, FBLLU 4016 ms and LTGR 4026 ms, and 5 switches with no record) WHAT
    // THE SWITCH WAS WAITING ON AT ITS COMMIT, named: `route` (sameTaskRoute: 'now' | 'flip-wait' | 'daily-hold' | 'prepare'),
    // `wait` (prefetch.prepareWaitOf: the await the intraday prepare still sits on, {on, ms, answered}; a hang commits while
    // it waits, so this names it: 'hydrate' | 'race' | 'roll' | 'join' | 'full-ask'; null once the prepare reported), and
    // `ops` (the device client's unanswered worker messages in the order sent, client.pendingOps, with `mine`: the position
    // of this chart's own read among them, or null when it is not one of them)
    let wait = null
    try { wait = INTRADAY.has(String(tf)) ? (storePrefetch.prepareWaitOf?.(sym, vtf, sess) ?? null) : null } catch { wait = null }
    // `settle` (2026-12-14): what settled the intraday prepare's race, {by, ms, held} (prefetch.prepareSettledOf: 'since' |
    // 'full' | 'to' | 'full+to' | 'local' | 'device' | 'lake' | 'none'), also once the prepare reported: `race:N` is the age of
    // an await, never a request's time
    let settle = null
    try { settle = INTRADAY.has(String(tf)) ? (storePrefetch.prepareSettledOf?.(sym, vtf, sess) ?? null) : null } catch { settle = null }
    let ops = null
    try {
      const o = deviceSource()?.pendingOps?.(6) ?? null
      if (o) {
        const S = String(sym).toUpperCase()
        const m = (o.sent || []).find((x) => String(x.sym ?? '').toUpperCase() === S && String(x.tf) === String(vtf))
        ops = { ...o, mine: m ? m.pos : null }
      }
    } catch { ops = null }
    // `rt` (2026-12-19, perf/device-read-timing): where this chart's own device reads of the last RT_WINDOW_MS spent their
    // time (client.opTimes: the worker's queue, its read, the page's delivery, the client's continuation), oldest first
    let rt = null
    try {
      const r = deviceSource()?.opTimes?.({ sym, tf: vtf, since: performance.now() - RT_WINDOW_MS, max: 4 }) ?? null
      rt = Array.isArray(r) && r.length ? r : null
    } catch { rt = null }
    // `join` (prefetch.deviceTrailOf): what became of the device copies just offered to this chart's key
    let join = null
    try { join = storePrefetch.deviceTrailOf?.(sym, vtf, INTRADAY.has(String(tf)) ? sess : {}) ?? null } catch { join = null }
    // (a switch LEFT before its commit painted nothing: 'none', and it asks the worker nothing more, so a sweep's left
    // records never queue engine questions ahead of the switches that do paint)
    const left = outcome === 'left'
    let bars = null
    try { bars = storePrefetch.barsNow?.() ?? null } catch { bars = null }
    // `vouched` (2026-12-29, `uct.press.vouch`): the witness whose word showed a held copy that is behind the clock, 'device' |
    // 'server' (data/barStore/heldVouch.js); null: none was needed. The `hold` a sweep reads says 'vouched:<who>' of a switch
    // shown without a wait; one that waited says it behind its `prep:` (notePrep)
    let vouched = null
    try { vouched = intraday && !left ? storePrefetch.vouchedBy?.(sym, vtf, { ...sess, ending: true }) ?? null : null } catch { vouched = null }
    // (2027-01-01) 'listing-day': fewer rows than the view, shown because they begin on the listing day (prefetch.byListingDay)
    let listed = false
    try { listed = intraday && !left && storePrefetch.byListingDay?.(sym, vtf, { ...sess, need: routeView(tf, viewNeed(member, tf)).need }) === true } catch { listed = false }
    const words = [vouched && `vouched:${vouched}`, listed && 'listing-day'].filter(Boolean).join('|')
    const hold = route !== 'prepare' && words ? words : null
    const rec = noteDeviceSwitch({ sym, tf: String(tf), bars, at: performance.now(), shown: null, outcome: out, hold, words, vouched, painted: left ? 'none' : v.held, reason: v.reason, why: null, pack: null, queue, pre, gate, lag: null, route, wait, settle, ops, rt, join })
    if (left) return rec
    // `lag` (2026-12-08): the live overlay's age at this commit, wall s since its `through` (diag.js), asked of the leader
    const wall = Date.now()
    try {
      const lt = deviceSource()?.liveTiming?.()
      if (lt && typeof lt.then === 'function') lt.then((o) => { if (o && Number.isFinite(o.through)) rec.lag = Math.round(wall / 1000 - o.through) }, () => {})
    } catch { /* diagnostics only */ }
    // (`pack`, which file holds the symbol: of a device paint from the copy the page already holds, no worker question)
    if (v.held === 'device') { try { rec.pack = deviceSource()?.packOf?.(sym, vtf) ?? null } catch { rec.pack = null } }
    else deviceWhy(sym, _diagSlot(vtf, intraday, sess)).then((w) => { rec.why = w; rec.pack = packOfWhy(w) }, () => { rec.why = 'error' })
    return rec
  } catch { /* diagnostics only */ }
  return null
}

/** ⭐ DIAGNOSTICS (2026-11-21): the device rule's answer for this chart's key NOW, while no server answer holds it
 *  (null once one does, and without DIAG). A switch that waited commits after the server answered, and
 *  its record's own verdict then reads 'held:rest' whatever kept the device copy from painting in the meantime
 *  (devgates 2026-11-21: 107 of 116 typed and 70-row records said only that). The last answer seen here is the record's `pre`. */
function deviceRuleBeforeAnswer(sym, tf, sess) {
  if (!DIAG) return null
  try {
    const intraday = INTRADAY.has(String(tf))
    const v = storePrefetch.deviceVerdict(sym, intraday ? fetchTf(tf) : tf, intraday ? sess : {})
    return v && v.held !== 'rest' && v.held !== 'server' ? v.reason : null
  } catch { return null }
}

/** ⭐ DIAGNOSTICS (2026-12-29): what the quiet-daily rule says of this press, a D / W / M chart of a ticker that has not traded today
 *  (prefetch.quietSeen; the record's `quiet`), or null. Without DIAG nothing is asked. */
function quietFor(sym, tf) {
  if (!DIAG || INTRADAY.has(String(tf))) return null
  try { return storePrefetch.quietSeen?.(sym, tf) ?? null } catch { return null }
}

/** ⭐ CAN THIS CHART SHOW `sym` IN THIS TASK (the key handler's decision, handoffGroups.decideGroupShow)? The same
 *  rules the effect below applies, in the same order: the settle rule says apply, and the switch would commit at
 *  once (an economic series; or displayable and whole with its panes' columns landed). Pure.
 *  ⭐ (2026-11-23, review of #2624 2d) ONE ANSWER THAT NAMES THE RULE THAT SAID NO: null when the chart can show `sym`
 *  in this task; else 'no-symbol' | 'settle' | 'route:daily-hold:<why>' | 'route:prepare' | 'columns'. The member's canShowNow
 *  is this answer being null (the same checks in the same order as before); a tester's device diagnostics record it
 *  per switch (`gate`), so a measurement can say which member and which gate sent a group down the round. */
function decisionGateFor(sym, tf, sess, st, settle, need = COVER_ROWS, member = null) {
  if (!sym || !tf) return 'no-symbol'
  if (st && st.debounceMs > 0 && settleAction({ now: settle.now, lastRequestAt: settle.lastRequestAt, lastAppliedAt: settle.lastAppliedAt, warm: !!st.isWarm?.(sym) }) !== 'apply') return 'settle'
  const route = sameTaskRoute(sym, tf, sess, need, member)
  if (route === 'econ') return null
  // (2026-12-09) a daily hold names its rule: 'route:daily-hold:<why>' (dailyHoldWhy)
  if (route === 'daily-hold') { const rv = routeView(tf, need); return `route:daily-hold:${dailyHoldWhy(sym, rv.tf, rv.need) ?? 'unknown'}` }
  if (route !== 'now') return `route:${route}`
  // (2026-12-06) a no-data chart draws no pane: its columns are not waited for (noDataFor)
  return columnsReadyFor(sym, tf) || noDataFor(sym, routeView(tf, need).tf, sess) ? null : 'columns'
}

/** ⭐ (2026-11-21, the cold switch) START THIS CHART'S DEVICE READ for `sym` now (the key press: handoffGroups
 *  primeGroup), on the key its switch will read (the intraday fetch key and session, or the D/W/M key). */
function primeDeviceFor(sym, tf, sess) {
  const ratio = parseRatio(sym)
  if (ratio) return Promise.all(ratio.legs.map((leg) => primeDeviceFor(leg, tf, sess)))
  if (!DEVICE || !sym || !tf || !isNativeTf(tf) || /^ECON:/i.test(String(sym))) return undefined
  const intraday = INTRADAY.has(String(tf))
  try { return storePrefetch.deviceWarm(sym, intraday ? fetchTf(tf) : tf, intraday ? sess : {}) } catch { return undefined }
}

/** ⭐ (2026-12-14) ASK THIS CHART'S SWITCH TAIL for `sym` now, ahead of its switch (handoffGroups tailGroup: a typed text
 *  that IS a ticker), on the intraday key its prepare will read (a custom timeframe's base key; its session; never a
 *  window at a date). prefetch.tailAhead decides: a copy behind the clock, in a running session. Store on only (the
 *  legacy source has no store to ask into); with or without the device store. `guess`: the ticker the text is most likely on
 *  its way to, on a lane of its own. */
function tailAheadFor(sym, tf, sess, guess = false) {
  if (parseRatio(sym)) return undefined   // (one name per lane: its legs' tails are asked by their own prepares)
  if (!BARSTORE || !sym || !tf || /^ECON:/i.test(String(sym)) || sess?.viewWindow) return undefined
  const base = String(fetchTf(String(tf)))
  if (!INTRADAY.has(base)) return undefined
  try { return storePrefetch.tailAhead(sym, base, { showExtended: sess?.showExtended, lane: guess ? 'guess' : 'typed' }) } catch { return undefined }
}

/** (2026-12-31) The charts go to `sym` (prefetch switchedTo): its live price keeps its place on the stream, other tickers' leave it. */
const tellSwitch = (sym) => { if (BARSTORE) try { storePrefetch.switchedTo?.(sym) } catch { /* what was asked ahead, nothing else */ } }

/** ⭐ (2026-11-21, the cold switch) Wake `cb` on each change of the entry (sym, tf) shows, instead of polling it
 *  every POLL_MS; null under the legacy source (no store to watch: the caller polls). */
// ⛔ DEVICE STORE ON ONLY (2026-11-21, to ship in the chart train): with the device store off, every waiter keeps
// today's POLL_MS poll, so this branch changes NOTHING for a member without it (cold gates 1, 3 and 4 are device-only
// by construction: the prime returns at !DEVICE; the worker and its minute replay only run with the store on).
const watchEntry = (sym, tf, opts, cb) => {
  if (!BARSTORE || !DEVICE) return null
  try { return storePrefetch.watch?.(sym, tf, opts, cb) || null } catch { return null }
}

const NO_SUBSCRIPTION = () => () => {}
const NO_DECISION = () => null

/**
 * Returns the symbol the chart should actually DISPLAY.
 *
 * Commits `requestedSym` the instant current-enough data for it exists; until
 * then it keeps returning the previous symbol so the visible chart stays whole.
 *
 * @param requestedSym the colour group's symbol — the one authority
 * @param tf           the timeframe the chart is showing
 * @param enabled      false → pass the request straight through (no lag at all)
 * @param showExtended the pane's extended-hours setting (the 60m key depends on it): a boolean,
 *                     or a ref read when a switch starts (a host that resolves its settings
 *                     after this hook runs); omitted → the view-global fallback
 * @param group        the linked group's key (handoffGroups.chartGroupKey), or null
 * @param scope        the board whose setGroupSym DECIDES (its groupSymsStore), or null: a chart with a scope is a
 *                     member of the key handler's decision; without one it takes the round alone (today's path)
 * @param member       the identity this chart PAINTS under (chart/paintLog PaintMemberContext: the same token its
 *                     host provides to its StockChart), or null. Only the switch-speed instrument reads it.
 */
/**
 * ⚡ (2026-12-31, GOAL1230H: a ticker typed into a Multi Chart cell was on screen in the 2nd or 3rd frame after Enter, on a linked board
 * in the 1st, with the same hidden chart drawn) A CHART IN NO GROUP SHOWS ITS HIDDEN LAYER IN THE PRESS. The effect below decides after
 * React's first render, and its answer is a second one, in a task of its own: the browser paints a frame between them. Here the press
 * itself asks what decideGroupShow asks of every linked chart (decisionGateFor), and the double buffer swaps its layers by its own
 * proof (chart/flipReady setFlipSwap) or not at all. True: `sym` is on screen; the host writes it now, and `swapped` (below) takes it
 * in the render it arrives in. False: nothing was touched, the press is an ordinary one.
 */
export function swapInPress(member, sym, tf, showExtended) {
  const sess = sessOf(showExtended, member, tf)
  if (decisionGateFor(sym, tf, sess, null, null, viewNeed(member, tf), member) !== null || !flipSwapApply(member, sym)) return false
  tellSwitch(sym)
  const r = noteDeviceFor(sym, tf, sess, null, null, null, null, member)
  if (r) { r.shown = r.at; r.quiet = quietFor(sym, tf) }
  return true
}

export default function useSymbolHandoff(requestedSym, tf, { enabled = true, showExtended, group = null, settle = null, scope = null, member = null, swapped = null } = {}) {
  // Seed with the request so a FIRST mount never lags — there is no previous
  // chart to protect, and lagging here would be a blank chart on page load.
  const [displayedSym, setDisplayedSym] = useState(requestedSym)
  // the settle rule's state (see the effect): read from a ref, so a new `settle` object never re-runs it
  const settleRef = useRef(settle)
  settleRef.current = settle
  // the settle rule's clock: the GROUP's (one per request, shared with the key handler's decision), or this
  // chart's own when it is not a member of a deciding board
  const localClockRef = useRef(null)
  if (!localClockRef.current) localClockRef.current = createSettleClock()
  const memberIdRef = useRef(0)
  if (!memberIdRef.current) memberIdRef.current = ++_memberIds
  const scoped = !!(scope && group && enabled)

  // ⭐⭐ ONE SYNCHRONOUS PASS FROM THE KEYDOWN (2026-11-21). The board's setGroupSym asks every member of the group
  // whether it can show the symbol in this task (canShowNow); when every one can, the decision is published in the
  // same batch as the symbol and each chart ADOPTS it here, in the render the symbol arrives in: React re-runs this
  // component at once (a render-phase update of its own state, nothing is committed between), so the group's
  // charts take the symbol in ONE synchronous render and ONE commit. No passive effect, no poll, no round, no
  // second render. ⚡ (2026-12-19) A member that SWAPPED imperatively ('applied': handoffGroups decideGroupShow `swap`) adopts it
  // too, in the render the board's deferred write of the symbol arrives in: its double buffer already shows it (useDoubleBuffer
  // `appliedRef`), and the adoption is what lets its React state catch up to the screen.
  // ⛔ Only a decision made for THIS request (its symbol, a fresh one: handoffGroups.DECISION_TTL_MS) and one this
  // chart was asked for. ⛔⛔ ALL OR NOTHING: no condition here may differ between the group's charts, or one of
  // them takes the symbol and its sibling does not, which is the mixed frame this exists to prevent. A timeframe
  // that moved in the same event is therefore NOT a reason to refuse it (it was, and the rail caught a mixed frame):
  // that chart switches timeframe as it would on its own, with the chart's own loading state for the new one.
  // ⭐ (2026-11-27, board keep-alive, layer mode; review of #2901, M1) a chart on a hidden layer board is no member of
  // its group's decisions (registerMember below follows the board handle) and is not re-rendered by one: the decision
  // feed is muted while hidden and caught up at the show, with no React state of its own.
  const layerBoard = useLayerBoard()
  const heldDecisionRef = useRef(null)
  const subscribeBoardDecisions = useCallback((cb) => {
    const f = forwardWhileShown(layerBoard, cb)
    const off = subscribeDecisions(f.cb)
    return () => { f.stop(); off() }
  }, [layerBoard])
  const decision = useSyncExternalStore(scoped ? subscribeBoardDecisions : NO_SUBSCRIPTION,
    scoped ? () => (boardHiddenNow(layerBoard) ? heldDecisionRef.current : decisionFor(scope, group)) : NO_DECISION)
  if (!boardHiddenNow(layerBoard)) heldDecisionRef.current = decision
  const memberId = memberIdRef.current
  if (decision && scoped && requestedSym && tf && requestedSym !== displayedSym && decision.sym === requestedSym
      && memberId in decision.tfs) {
    setDisplayedSym(requestedSym)
  }
  // ...and a symbol the press itself already put on screen (swapInPress): nothing to prepare or to wait for
  if (requestedSym && swapped?.current === requestedSym && requestedSym !== displayedSym) setDisplayedSym(requestedSym)
  // the member's view, for canShowNow: written each commit, read by the key handler (never during a render)
  const viewRef = useRef({ tf, showExtended, member })
  // this chart's device read in the key press, LATEST-ONLY (handoffGroups.latestOnly): a held arrow never queues
  // a read per row it passes
  const primeRef = useRef(null)
  // (review of #2947, speed follow-up) the key the chart reads: at a date, its window (sessOf with the member)
  if (!primeRef.current) primeRef.current = latestOnly((sym) => primeDeviceFor(sym, viewRef.current.tf, sessOf(viewRef.current.showExtended, viewRef.current.member, viewRef.current.tf)))
  // the decision's answer for this chart, by symbol (diagnostics: the record's `gate`)
  const gateRef = useRef(null)
  useLayoutEffect(() => {
    viewRef.current = { tf, showExtended, member }
    if (BARSTORE && member && typeof member === 'object') _viewOf.set(member, viewRef)
  })
  useLayoutEffect(() => {
    if (!scoped) return undefined
    return whileBoardShown(layerBoard, () => registerMember(scope, group, memberIdRef.current, {
      key: member,
      tf: () => viewRef.current.tf,
      prime: (sym) => primeRef.current(sym),
      // (2026-12-17, handoffGroups.primeGroupNow) a typed name's read: at once, never behind an older text's read in flight
      primeNow: (sym) => primeDeviceFor(sym, viewRef.current.tf, sessOf(viewRef.current.showExtended, viewRef.current.member, viewRef.current.tf)),
      tailAhead: (sym, guess) => tailAheadFor(sym, viewRef.current.tf, sessOf(viewRef.current.showExtended, member, viewRef.current.tf), guess),
      canShowNow: (sym, settleNow) => {
        const gate = decisionGateFor(sym, viewRef.current.tf, sessOf(viewRef.current.showExtended, member, viewRef.current.tf), settleRef.current, settleNow, viewNeed(member, viewRef.current.tf), member)
        gateRef.current = { sym, gate }
        return gate === null
      },
      // ⚡⚡ (2026-12-19) the imperative swap (chart/flipReady setFlipSwap: this chart's double buffer, by its paint identity)
      canSwap: (sym) => flipSwapCan(member, sym),
      swap: (sym) => flipSwapApply(member, sym),
      // ⚡⚡ (2026-12-28, design A) freshen, then swap (chart/flipReady setFlipFreshen): what stands between this chart and a
      // swap ('swap' nothing, 'freshen' a drawn hidden layer that is only behind the store), and bring that layer current
      freshenWould: (sym) => flipFreshenWould(member, sym),
      freshenForSwap: (sym) => flipFreshen(member, sym),
      showDecided: (sym) => {
        tellSwitch(sym)
        lastOutcomeRef.current = null   // the synchronous warm path, as the effect's same-tick commit records it
        const r = noteDeviceFor(sym, viewRef.current.tf, sessOf(viewRef.current.showExtended, member, viewRef.current.tf), null, null, null, null, member)
        if (r) { r.shown = r.at; r.quiet = quietFor(sym, viewRef.current.tf) }   // (shown in the key's own task: its commit is its show)
      },
    }))
  }, [scoped, scope, group, member, layerBoard])

  // ⭐⭐ ONE FRAME FOR THE GROUP, WHEN THE DECISION SAID NO: join the round for the requested symbol in the LAYOUT
  // phase (see GROUP_SYNC_MS), so every sibling of this commit is a member before any of them can be ready.
  useLayoutEffect(() => {
    if (!group || !enabled || !requestedSym || !tf || requestedSym === displayedSym) return undefined
    const id = memberIdRef.current
    groupJoin(group, requestedSym, id)
    return () => groupLeave(group, requestedSym, id)
  }, [group, enabled, requestedSym, tf, displayedSym])

  // ⛔ LATEST REQUEST WINS, AND A CANCELLED PREPARE MUST NEVER LATE-COMMIT.
  // Scanning A→B→C→D outruns any single prepare, so every async resolution is
  // checked against the generation that started it. Without this, B's slow IDB
  // read could land after D was requested and commit B over D — a wrong-symbol
  // frame, which is the exact class the whole handoff exists to prevent.
  const genRef = useRef(0)
  // How the last commit was reached, for the harness + tests to classify a
  // DEGRADED handoff separately from a successful one. Diagnostic only — no
  // rendering decision reads it.
  const lastOutcomeRef = useRef(null)
  // ⛔⛔ (2026-11-21, the held key) A REQUEST THAT IS LEFT NEVER SHOWS. Every answer below is checked against the
  // generation that started it, but a generation only ended when the NEXT request RAN, and inside a burst the next
  // request waits BURST_SETTLE_MS before it runs (or never runs: a newer key replaces it). So a superseded request
  // stayed current that long, and a late answer of it (its panes' columns landing) showed it, alone, over the newer
  // one. It ends HERE, in the commit that leaves it: a layout cleanup, so before any late answer can run.
  useLayoutEffect(() => () => { genRef.current += 1 }, [requestedSym, tf, enabled, group])
  // ⭐⭐ (2026-11-28, cloud sweep 46113707532, COV-zo-wm-arrows: LONE_CHART 12 of 12) WHEN THIS CHART FIRST LEFT A REQUEST
  // UNSHOWN, since it last showed what was asked (null: it shows it). The hang guard counts from here, never from each new
  // request: zoomed out, a W/M hold waits for an edge history that answered in 5-22 s, every arrow press (3.23 s apart)
  // superseded the hold before its 4 s guard, and the board showed the previous symbol for all 12 presses.
  const unshownSinceRef = useRef(null)
  // (review of #3009, F1) a keep-alive <Activity> hide runs this chart's cleanups without a newer request: it ends the run
  // too, so the show's request gets a full guard (the clock never counts the time the board was hidden)
  const boardVis = useContext(BoardVisibilityContext)
  const boardVisRef = useRef(boardVis)
  boardVisRef.current = boardVis
  useEffect(() => () => { if (boardIsHiding(boardVisRef.current)) unshownSinceRef.current = null }, [])

  useEffect(() => {
    // Disabled / nothing requested: pass straight through, same tick. The
    // synchronous setState is the bypass working correctly, not a cascade.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!enabled || !requestedSym || !tf) { unshownSinceRef.current = null; setDisplayedSym(requestedSym); return undefined }
    if (requestedSym === displayedSym) { unshownSinceRef.current = null; return undefined }

    // ⭐ (2026-11-20, the trace) THE SETTLE IS DECIDED HERE, IN THE SAME PASS (it was useSymbolSettle, a layout
    // effect above this hook whose setState forced one more synchronous pass of every chart widget per switch).
    // A request after a quiet spell (> QUIET_MS) prepares now; one inside a burst prepares now only when its
    // rows are warm and the last applied one is BURST_SETTLE_MS old, otherwise after BURST_SETTLE_MS (a newer
    // request replaces it: this effect's cleanup). Exactly useSymbolSettle.settleAction's rule.
    // ⭐ (2026-11-21) Its state is the GROUP's clock when this chart is a member of a deciding board: one snapshot
    // per request, shared with the key handler's decision and every sibling, so they all classify it alike.
    const st = settleRef.current
    const clock = (scoped && settleClock(scope, group)) || localClockRef.current
    if (st && st.debounceMs > 0) {
      const now = Date.now()
      const snap = clock.request(requestedSym, now)
      const action = settleAction({ now, lastRequestAt: snap.lastRequestAt, lastAppliedAt: snap.lastAppliedAt, warm: !!st.isWarm?.(requestedSym) })
      if (action === 'defer') {
        if (scoped) noteSwitchRoute(group, requestedSym, ROUTE_DEFERRED)   // (the switch-speed instrument: how it was shown)
        let inner
        const t = setTimeout(() => { clock.applied(Date.now()); inner = run() }, BURST_SETTLE_MS)
        // (review of #3009, F1) a request LEFT before it ever ran (a held key's repeat) ends the run of unshown requests:
        // the row the key is released on gets its own full hang guard, never one carried from the first row of the burst
        return () => { clearTimeout(t); if (typeof inner === 'function') inner(); else unshownSinceRef.current = null }
      }
      clock.applied(now)
    }
    return run()

    function run() {
      const gen = ++genRef.current
      tellSwitch(requestedSym)
      // (the hang guard's origin: the oldest request this chart has left unshown, see unshownSinceRef)
      if (unshownSinceRef.current == null) unshownSinceRef.current = Date.now()
      const startedAt = unshownSinceRef.current
      // ⛔ (2026-12-09) THE GUARD: 4 s from THIS switch, or the run's bound (4 s from its first unshown request) but never
      // before this switch is CHAIN_MIN_OWN_MS old (handoffBudget). A commit forced before its own 4 s is a 'chain', not a 'hang'.
      const ownAt = Date.now()
      const guardAt = Math.min(ownAt + HANDOFF_HANG_MS, Math.max(startedAt + HANDOFF_HANG_MS, ownAt + CHAIN_MIN_OWN_MS))
      const hangIn = () => Math.max(0, guardAt - Date.now())   // what is left of the hang guard
      // (the chart learns it was shown on this switch's clock, and when that clock ends: hooks/forcedCommit)
      const forcedWhy = () => {
        noteForcedCommit(requestedSym, tf, ownAt + HANDOFF_HANG_MS)
        const why = Date.now() - ownAt >= HANDOFF_HANG_MS ? 'hang' : 'chain'
        // (2026-12-10) ...and an old saved W / M copy it waited its whole 4 s past is what there is: shown, never an empty chart.
        // ⛔ Never on a 'chain' (a run of fast clicks forces one as young as CHAIN_MIN_OWN_MS): its answer may still be a second
        // away, and the old copy would paint and then change. The chart's own bound (useBarSnapshotBars) ends that wait.
        if (BARSTORE && why === 'hang') { try { storePrefetch.releaseRefusedCopy?.(requestedSym, fetchTf(tf)) } catch { /* the chart's own bound */ } }
        return why
      }
      clearForcedCommit(requestedSym, tf)
      // ⛔ (2026-12-09) THIS switch's outcome, never the last one's: a switch committed at once ('now', a watcher) set none, so
      // after a hang each was recorded 'hang' again, a few ms after its own click
      lastOutcomeRef.current = null
      const sess = sessOf(showExtended, member, tf)
      // the chart is ready: it is SHOWN with its group (groupReady), or alone when it has none
      let shown = false
      // (2026-12-09) the record's `shown`: when the chart was SHOWN (after its panes' columns and its group's round), beside
      // `at`, its commit (the decision)
      const show = () => { if (genRef.current === gen) { shown = true; stopHold(); if (rec) rec.shown = performance.now(); setDisplayedSym(requestedSym) } }
      // ⛔⛔ THE CHART'S OWN REFUSAL, ASKED AT THE MOMENT OF SHOWING (review of #2558, P4-M1). Every route below decides on
      // what the store holds NOW and shows the chart LATER: after its panes' columns (COLUMNS_WAIT_MS), after the intraday
      // prepare's lake join, after its group's last member. A bucket that ends in between makes the chart refuse the device
      // copy this switch accepted (useBarSnapshotBars: short of its current bucket), and the chart has not shown that key
      // yet, so nothing exempts it: A -> blank -> B, with no bars request even left on the 'now' route. So the round asks
      // here (`holds`, prefetch.deviceHold: the chart's rule, its key, its clock) right before it shows this chart, and a
      // copy the chart would refuse is not shown: A stays, B's bars request leaves now (prefetch.askForDisplay), and the
      // switch waits on the entry for the answer or a newer device copy, then is ready again. Bounded by the intraday
      // prepare's hang guard (HANDOFF_HANG_MS from the switch): past it the chart shows its own loading state, as before.
      // In a linked group the round holds EVERY member while one holds (handoffGroups _flushRound): one frame, or none.
      // With the device store off `holds` is null and nothing here runs (deviceHoldFor answers null without a device copy).
      let forced = false
      let holdStop = null
      const holdCtl = DEVICE && typeof AbortController !== 'undefined' ? new AbortController() : null
      function stopHold() { const h = holdStop; holdStop = null; if (h) h() }
      const refusedNow = () => !forced && genRef.current === gen && !!deviceHoldFor(requestedSym, tf, sess)
      const hold = () => {
        if (holdStop) return
        try { storePrefetch.askForDisplay?.(requestedSym, tf, { ...sess, signal: holdCtl?.signal ?? null }) } catch { /* the chart asks */ }
        const wake = () => {
          if (!holdStop || genRef.current !== gen) return
          if (refusedNow() || !holdStop) return   // (the look may re-read the device and land the switch inside it)
          stopHold()
          commitNow()
        }
        const unwatch = watchEntry(requestedSym, fetchTf(tf), sess, wake)
        const poll = unwatch ? null : setInterval(wake, POLL_MS)
        let guard = setTimeout(function onGuard(late) {
          if (!holdStop || genRef.current !== gen) return
          // (review of #3034, LOW) the same last look as the other guards: a cut D/W/M tail's cover, then the grace once
          if (late !== true && coverIfCut(requestedSym, fetchTf(tf), sess)) { guard = setTimeout(() => onGuard(true), HANG_COVER_GRACE_MS); return }
          stopHold()
          forced = true
          lastOutcomeRef.current = forcedWhy()
          commitNow()
        }, hangIn())
        holdStop = () => { if (unwatch) unwatch(); if (poll) clearInterval(poll); clearTimeout(guard) }
      }
      const holds = DEVICE ? () => { if (!refusedNow()) return false; hold(); return true } : null
      const commitNow = () => { if (genRef.current === gen) groupReady(group, requestedSym, memberIdRef.current, show, String(tf), holds) }
      // what this switch leaves behind when it is left (a newer symbol, unmount) or done: no waiter, and a hold's request
      // aborted unless the chart was shown (then the chart owns that request)
      // ⭐ (diagnostics, 2026-12-09: 5 switches of the 12-09 ledger left no record) a switch LEFT before it committed (a
      // newer symbol, unmount) still leaves one: outcome 'left', with its route and what it waited on (noteDeviceFor)
      const noteLeft = () => {
        if (noted || shown || genRef.current === gen) return
        noted = true
        const g = gateRef.current
        notePrep(noteDeviceFor(requestedSym, tf, sess, 'left', pre, scoped ? (g && g.sym === requestedSym ? g.gate : 'unasked') : undefined, routeNow, member))
      }
      // ⭐ (diagnostics, 2026-12-19) EVERY PREPARE NAMES WHY IT WAS ONE (`prep`, prepWhy: read when the route was decided), and a
      // record whose `hold` is otherwise empty carries it there as 'prep:<why>' (the field a sweep's probe already reads); a
      // hang's or a release's `hold` is left as it was
      const notePrep = (r) => {
        if (!r || prepNow == null) return
        r.prep = prepNow
        if (r.hold == null) r.hold = `prep:${prepNow}${r.words ? `|${r.words}` : ''}`
      }
      // ⛔⛔ (2026-12-10: 1h charts shown as one candle) THE COPY THIS SWITCH DECIDED ON STAYS HELD UNTIL IT IS SHOWN. A chart ready at
      // once waits for its panes' columns and for the rest of its linked group, its rows pinned by nothing: a page over its
      // bar budget dropped them meanwhile, and the chart was shown on a key made anew, with the live feed's one candle.
      let unpin = null
      const pin = () => { if (!unpin) { try { unpin = storePrefetch.pinForSwitch?.(requestedSym, rv.tf, sess) ?? null } catch { unpin = null } } }
      const leaveHold = () => { stopHold(); const u = unpin; unpin = null; if (u) u(); if (!shown) { try { holdCtl?.abort() } catch { /* ignore */ } } noteLeft() }
      // ⭐ ONE PAINT, PANES INCLUDED (2026-11-17): every path below commits through here, and B is
      // shown only once the server columns its panes draw have landed (serverCompute.columnsReadyFor),
      // waiting at most COLUMNS_WAIT_MS. Landed (or stored in this browser) commits in the same tick.
      // one device diagnostics record per switch, at its commit (noteDeviceFor)
      let noted = false
      let rec = null        // (this switch's diagnostics record, once noted: its `shown` is stamped at show())
      let routeNow = null   // (the record's `route`, once decided below)
      let prepNow = null    // (the record's `prep`: why the route was the intraday prepare, prepWhy; DIAG only)
      let holdNow = null    // (the record's `hold`, of a commit the clock forced: the intraday prepare's, below)
      let released = false  // (2026-12-14) committed by the reported hold's bound (REPORTED_HOLD_MAX_MS): the record's `hold` says so
      // `pre`: the device rule's last answer while this switch waited with no server answer on the key
      // (deviceRuleBeforeAnswer); asked wherever the switch itself asks the rule, never on a timer of its own
      let pre = null
      // `quiet` (2026-12-29): taken once, the first time the switch looks and the device's copy is in hand
      let quiet = null
      const seePre = () => { const r = deviceRuleBeforeAnswer(requestedSym, tf, sess); if (r) pre = r; quiet = quiet ?? quietFor(requestedSym, tf) }
      const noteDevice = () => {
        if (noted) return
        noted = true
        const g = gateRef.current
        rec = noteDeviceFor(requestedSym, tf, sess, lastOutcomeRef.current, pre, scoped ? (g && g.sym === requestedSym ? g.gate : 'unasked') : undefined, routeNow, member) || null
        if (rec && holdNow && (lastOutcomeRef.current === 'hang' || lastOutcomeRef.current === 'chain')) rec.hold = holdNow()
        else if (rec && holdNow && released) rec.hold = `released:${holdNow() ?? 'covered'}`
        if (rec) rec.quiet = quiet ?? quietFor(requestedSym, tf)
        notePrep(rec)
      }
      const commit = () => {
        if (genRef.current !== gen) return
        noteDevice()
        pin()
        // (2026-12-06) ...and a chart that says "no data" has no pane to wait for (noDataFor)
        if (columnsReadyFor(requestedSym, tf) || noDataFor(requestedSym, rv.tf, sess)) { commitNow(); return }
        whenColumnsReady(requestedSym, tf, COLUMNS_WAIT_MS).then(commitNow, commitNow)
      }

      // ⛔ AN ECONOMIC SERIES (`ECON:USCPI`) IS NOT A BARS SYMBOL: nothing to prepare
      // or prefetch through the bars lane (it would 404) — the chart loads it from
      // /api/econ itself, so the request commits straight through.
      const need = viewNeed(member, tf)   // the rows the view this member shows will draw, back through a member date (D/W/M)
      const route = sameTaskRoute(requestedSym, tf, sess, need, member)
      const rv = routeView(tf, need)   // the key and rows the intraday prepare below waits on (a custom code: its base)
      routeNow = route
      if (DIAG && route === 'prepare') prepNow = prepWhy(requestedSym, rv.tf, sess, rv.need)
      // (2026-12-09) a daily hold's rule rides with its route (SWITCH_HOLD_WHY): the members' report counts each
      if (scoped) noteSwitchRoute(group, requestedSym, route === 'prepare' ? ROUTE_PREPARE : route === 'daily-hold' ? ROUTE_DAILY_HOLD : ROUTE_NOW,
        route === 'daily-hold' ? SWITCH_HOLD_WHY.indexOf(dailyHoldWhy(requestedSym, rv.tf, rv.need)) : -1)
      if (route === 'econ') { commitNow(); return leaveHold }
      // a ratio with a leg not held yet: the chart on screen stays while every leg runs its own switch's prepare, and the
      // ratio is shown the moment the last one paints (the same bound as any switch)
      if (route === 'ratio-hold') {
        const legs = parseRatio(requestedSym).legs
        const ctl = new AbortController()
        const offs = []
        let live = true
        const end = () => { live = false; clearTimeout(bound); clearInterval(poll); for (const off of offs) off() }
        const look = () => { if (live && genRef.current === gen && sameTaskRoute(requestedSym, tf, sess, need) === 'econ') { end(); commitNow() } }
        const intraday = INTRADAY.has(String(rv.tf))
        let left = legs.length
        const settled = () => { look(); if (--left === 0 && live) { end(); commitNow() } }   // (every leg reported: the chart says the rest)
        const bound = setTimeout(() => { end(); lastOutcomeRef.current = forcedWhy(); commitNow() }, hangIn())
        const poll = setInterval(look, 4 * POLL_MS)   // (a source without `watch`)
        for (const leg of legs) {
          const off = watchEntry(leg, intraday ? fetchTf(tf) : rv.tf, intraday ? sess : {}, look)
          if (off) offs.push(off)
          const asked = intraday ? P.prepareForDisplay(leg, fetchTf(tf), { signal: ctl.signal, ...sess, need: rv.need })
            : P.prepareDailyForDisplay(leg, rv.tf, { signal: ctl.signal, cover: rv.need })
          Promise.resolve(asked).then(settled, settled)
        }
        return () => { if (live) { end(); ctl.abort() } leaveHold() }
      }
      if (route === 'now' || route === 'flip-wait') pin()

      // The panes' server columns leave NOW, beside the bars (the prepare below, or the daily one), so
      // the commit's bounded wait (COLUMNS_WAIT_MS) covers only what is left of them.
      warmColumnsFor(requestedSym, tf)

      // FAST PATH — synchronous, same tick, no scheduling latency added.
      // ⛔ THE SYNCHRONOUS setState IS THE POINT, NOT AN OVERSIGHT. A neighbour the
      // warmer already promoted to mem is displayable RIGHT NOW; deferring its
      // commit to a later tick would convert the measured ~19ms warm switch into a
      // scheduling round-trip, which is precisely the regression this coordinator
      // must not cause. One extra render on a switch the member asked for is the
      // cheap half of that trade.
      // The D/W/M hold (dailyHoldNeeded): promote or join the set first, bounded: past DAILY_HOLD_MAX_MS the
      // chart gets the symbol and shows its own loading state.
      if (route === 'daily-hold') {
        let live = true
        const land = (outcome) => {
          if (!live || genRef.current !== gen) return
          lastOutcomeRef.current = outcome
          commit()
        }
        // Aborted on any exit: a newer symbol, or past the bound, where the chart owns the fetch.
        const ctl = new AbortController()
        // ⭐⭐ (2026-11-27) NEVER A SHORT PAGE: the prepare's report and the DAILY_HOLD_MAX_MS bound commit only when the held
        // set covers the view (`need`) or nothing more is coming (its deep join settled); otherwise the watcher below
        // commits the moment the rows that cover it land, and HANDOFF_HANG_MS stays the hang guard (a failure still
        // commits: the chart then shows its own honest state).
        // (zero rows counted: a source that cannot count them, so the bound and the report commit as before)
        const uncounted = () => BARSTORE && !(storePrefetch.heldRows?.(requestedSym, tf, {}) ?? 0)
        const whole = () => !BARSTORE || uncounted() || covers(requestedSym, tf, {}, need) || !storePrefetch.deepPending?.(requestedSym, tf)
        // (2026-12-09) ...nor on a copy the chart refuses: the watcher below lands the answer (HANDOFF_HANG_MS the guard)
        const refused = () => copyRefused(requestedSym, tf)
        // ⛔ (review of #4502) ...AND IT IS ASKED FOR WHEREVER IT IS FOUND. A copy only in IndexedDB (a returning member's usual
        // case) is not in memory when this hold starts; the prepare loads it, counts it as prepared and asks nothing, so
        // asked only at the start the switch sat to the hang guard. Asked once, at the start, the report or the bound,
        // whichever first sees it, at a shown chart's rank. One that settles with no answer is shown, as any failure is.
        let asked = false
        const askRefused = () => {
          if (asked || !live) return
          asked = true
          try {
            Promise.resolve(storePrefetch.askForDisplay(requestedSym, tf, { signal: ctl.signal }))
              .then(() => landWhole(refused() ? 'error' : 'current'), () => land('error'))
          } catch { land('error') }
        }
        const landWhole = (outcome) => {
          if (outcome === 'error' || outcome === 'nodata') { land(outcome); return }
          if (!whole()) return
          if (refused()) askRefused(); else land(outcome)
        }
        P.prepareDailyForDisplay(requestedSym, tf, { signal: ctl.signal, cover: need }).then(landWhole, () => land('error'))
        if (refused()) askRefused()
        const bound = setTimeout(() => landWhole('hold-timeout'), DAILY_HOLD_MAX_MS)
        // ⛔ (2026-11-28, #3034) NEVER A 30-ROW CUT AS THE CHART: at the guard, a cut tail still short of its cover asks it
        // (or finds it still out) and the hold waits for it (the watcher lands it), bounded by HANG_COVER_GRACE_MS; past
        // that the NEW symbol is committed and its chart shows its loading state (useBarSnapshotBars refuses a cut short)
        let hang = setTimeout(function onHang() {
          hang = coverIfCut(requestedSym, tf, {}) ? setTimeout(() => land(forcedWhy()), HANG_COVER_GRACE_MS) : null
          if (!hang) land(forcedWhy())
        }, hangIn())
        // the device's copy lands in ~1 ms (one worker read): paint it the moment it does; and the tail ANSWER's
        // rows the moment they cover the view (COVER_ROWS), whatever the deep join is still doing. ⛔ An answer
        // of this key's life, never a saved copy alone: a copy from an earlier day is behind, and the chart
        // refuses to paint it (useBarSnapshotBars, dailyCachePaintVerdict), so committing on it would show a
        // loading chart instead of A.
        // ⭐ (2026-11-21) with the device store on: woken by prefetch.watch (the device copy landing, the tail's
        // answer being noted), never a poll; off, the POLL_MS poll as before (watchEntry)
        let devTimer = null
        let unwatch = null
        // ⛔ ONE STOP, SAFE TO CALL AGAIN: a look at the entry can wake the watcher INSIDE it (the device rule
        // re-reads the device), and that nested wake lands the switch and stops watching first
        const stopWatch = () => { const u = unwatch; unwatch = null; if (u) u() }
        const ready = () => {
          if (!live) return true
          seePre()
          // (2026-12-06) the key says "no data" now (the server's answer, or the build's proof reaching the page): shown
          if (noDataFor(requestedSym, rv.tf, sess)) { land('nodata'); return true }
          // ⭐ (2026-12-28, the stored PC rows of 12-23 to 12-28: 34 of 61 held switches on the slow device, 8 of 653 on the normal one,
          // `route=daily-hold pre=paints painted=device`; behind pressSwitch `wholeCopy`) ...OR IT IS THE WHOLE SERIES, by the
          // pack's own mark (prefetch.deviceWhole). A device W / M copy is always whole (persist `_deviceHit`) and shorter than the
          // view for most listings (a monthly view asks 600 months), so one that landed a few ms AFTER the press waited out
          // DAILY_HOLD_MAX_MS, though the key task shows the same copy at once when it is already held (dailyHoldWhy) and the
          // timer then shows it too. ⛔ Only the moment changes: a copy the device rule paints and the chart does not refuse; one
          // not proved whole holds as before (never a short page).
          if (devicePaints(requestedSym, tf) && !refused() && (uncounted() || covers(requestedSym, tf, {}, need)
            || (pressWholeCopyOn() && storePrefetch.deviceWhole?.(requestedSym, tf) === true))) { land('device'); return true }
          if (answerBehind(requestedSym, tf)) return false   // (2026-12-30) what is held was answered before the last close: the ask's answer lands it
          if (covers(requestedSym, tf, { answered: true }, need)) { land('covered'); return true }
          // ⭐⭐ (2026-11-28, the cold-coverage run: W + M, a typed ticker, the previous chart held ~4 s on 4 of 6 presses)
          // NOTHING MORE IS COMING: the deep history's join settled (prefetch.watch wakes on it, network.subscribeSettled)
          // and this life's answer is held, so what is held IS the whole set, however short of the view (a monthly chart
          // of a 145-month listing; most monthly charts: the view asks 600 months). The prepare's report and the
          // DAILY_HOLD_MAX_MS bound asked exactly this (`whole`), but only once, ~400 ms in; a join that settled after
          // that (a cold edge: the monthly history is an origin build, 0.6-2 s) left only the hang guard.
          if (BARSTORE && !storePrefetch.deepPending?.(requestedSym, tf) && covers(requestedSym, tf, { answered: true }, 1)) { land('whole'); return true }
          return false
        }
        if (DEVICE || BARSTORE) {
          unwatch = watchEntry(requestedSym, tf, {}, () => { if (unwatch && ready()) stopWatch() })
          if (unwatch) { if (ready()) stopWatch() } else {
            const devPoll = () => { devTimer = null; if (!ready()) devTimer = setTimeout(devPoll, POLL_MS) }
            devTimer = setTimeout(devPoll, 0)
          }
        }
        return () => { live = false; clearTimeout(bound); clearTimeout(hang); if (devTimer) clearTimeout(devTimer); stopWatch(); ctl.abort(); leaveHold() }
      }

      // displayable and whole (paintsWholeNow), or a code this coordinator does not govern: commit now. The
      // prepare below otherwise waits for the lake's join (bounded, prefetch LAKE_JOIN_WAIT_MS) and the chart's
      // first frame holds it. The warms join it before Enter, so this is the rare case.
      if (route === 'now') { commit(); return leaveHold }
      // ⚡ (2026-12-04, chart/flipReady.js) THE HIDDEN LAYER IS DRAWING THIS ROW: A stays whole until its chart reports
      // (whatever the report: the double buffer decides on the released row, a flip or the normal switch) or the bound
      // passes; then exactly the 'now' route. Woken by the report, never a poll. The bound counts from the first request
      // this chart left unshown (`startedAt`), so a press made during the hold is not held again.
      if (route === 'flip-wait') {
        let waiting = true
        let off = null
        const go = () => { if (!waiting) return; waiting = false; if (off) off(); clearTimeout(bound); commit() }
        const bound = setTimeout(go, Math.max(0, startedAt + FLIP_WAIT_MS - Date.now()))
        off = whenFlipReport(member, go)
        return () => { waiting = false; if (off) off(); clearTimeout(bound); leaveHold() }
      }

      let alive = true
      // PREPARE, AND COMMIT ON WHAT IT REPORTS — never on a stopwatch.
      //
      // ⛔⛔ THE PREVIOUS VERSION COMMITTED AFTER A FLAT 600ms REGARDLESS. That
      // handed StockChart a symbol with no data, fired the empty-bars teardown,
      // and put B's header over a black canvas — the original defect, postponed.
      // A timeout is not a result, so it can no longer stand in for one.
      //
      //   current / authoritative → a real chart exists → COMMIT (success)
      //   nodata / error          → COMMIT, but DEGRADED: the member clicked and
      //                             must not be silently pinned to the old chart;
      //                             the chart then shows its own honest state.
      //
      // ⭐ 'authoritative' is the halted / illiquid symbol: we asked with `since=`
      // and the server has nothing newer, so its cache IS the frontier. Without
      // this the handoff would wait forever for a bar that will never print.
      // The prepare is ABORTED when this request is LEFT before it committed (a newer symbol /
      // unmount): the store's prepare owns its key, so the abort really cancels its request (the
      // legacy prepare ignores it). Once committed the chart owns the key — never aborted then.
      const prepCtl = typeof AbortController !== 'undefined' ? new AbortController() : null
      let committed = false
      const commitHere = () => { committed = true; commit() }
      // ⭐ (2026-12-10: GEMQ 1m with 1 row, MUNJ 1m with 4, XVNV 60m with 251, each held to the 4 s hang guard) ...and once the
      // prepare has reported, a thin name's rows are shown when neither the server nor the lake has an older one
      // (prefetch nothingOlder): nothing is coming that the hold could wait for. paintsWholeNow's proof rule is unchanged.
      let reported = false
      // ⭐ (2026-12-10, the follow-up of #4554) A SWITCH HELD ONLY ON ITS NEWEST CLOSED BAR LOOKS AGAIN when that bar, or its proof,
      // is due (prefetch.recheckBehind: at most RECHECK_MAX small asks while the hold stands, 2026-12-15), instead of
      // waiting for its hang guard. ⛔ It only looks sooner: `settled` is the one rule that shows the chart.
      let recheckT = null
      let rechecks = 0
      // ⭐⭐ (2026-12-15, the live sweep's hangs: AGYS breadth 5m held `behind:unknown` to its 4 s guard) ...AND IT LOOKS AGAIN WHILE THE
      // HOLD STANDS, whatever held it: a rule of the clock can turn with no answer and no frame to wake the switch (a null reason,
      // a release that came due while another rule refused, a copy short of the view the ask was never for). A look is a read
      // of the store (`settled`, `releasable`), never a request: at most HOLD_LOOK_MS apart (sooner when the store names the
      // instant: recheckBehind `inMs`), none past the hang guard. Only an ASK needs the store's word (`ask`), the rows covering
      // the view (the tail re-ask brings the newest bar, never older rows) and the RECHECK_MAX budget.
      const recheckSoon = () => {
        if (recheckT != null || !reported || !alive || genRef.current !== gen || committed) return
        let next = null
        let covers = false
        try {
          covers = (storePrefetch.heldRows?.(requestedSym, fetchTf(tf), { ...sess, upTo: rv.need, answered: true }) ?? 0) >= rv.need
          next = storePrefetch.recheckBehind?.(requestedSym, fetchTf(tf), sess) ?? null
        } catch { next = null }
        const ask = !!next?.ask && covers && rechecks < RECHECK_MAX && next.inMs < hangIn()
        const inMs = ask ? next.inMs : Math.min(HOLD_LOOK_MS, Number.isFinite(next?.inMs) ? next.inMs : HOLD_LOOK_MS)
        if (inMs >= hangIn()) return
        next = { inMs, ask }
        recheckT = setTimeout(() => {
          // (left, or committed meanwhile and waiting for its linked group: nothing to look for, nothing asked)
          if (!alive || genRef.current !== gen || committed) return
          if (next.ask) rechecks++
          // TERM-033: recheckTail never rejects; should a store's ever do, the failure is logged and the look still runs (its
          // answer is never read: `settled` decides), so a rejected ask can never strand the switch until its hang guard.
          // An ABORT (the member switched away) is not a failure: null, and nothing logged.
          const asked = next.ask ? Promise.resolve(storePrefetch.recheckTail?.(requestedSym, fetchTf(tf), { ...sess, signal: prepCtl?.signal ?? null })).catch((e) => {
            if (e?.name === 'AbortError' || prepCtl?.signal?.aborted) return null
            try { console.warn(`[handoff] ${requestedSym} ${tf}: the tail re-ask failed (${e?.message || 'error'}); looking again anyway`) } catch { /* diagnostics only */ }
            return null
          }) : null
          const look = () => {
            recheckT = null
            if (!alive || genRef.current !== gen || committed) return
            if (settled()) { stopWatchI(); commitHere() } else if (releasable()) release(); else recheckSoon()
          }
          if (asked) asked.then(look); else look()
        }, next.inMs)
      }
      holdNow = () => holdReason(requestedSym, rv.tf, sess, rv.need, reported)
      // ⭐⭐ (2026-12-10, the extended-hours sweep's 4 s freezes: FTI, MOH, TAP, SF...) ...and a quiet name's answer that covers
      // the view is shown although the copy reads a bar behind the clock: the server proves "no trade" 30 s late, the
      // prepare has spent its own ask and its roll hold on that bar, and nothing else was due before the hang guard.
      const settled = () => paintsWholeNow(requestedSym, rv.tf, sess, rv.need) || (reported
        && (nothingOlder(requestedSym, rv.tf, sess) || coversButNewest(requestedSym, rv.tf, sess, rv.need)))
      // ⭐⭐ (2026-12-14, the extended-hours sweep: 13 of 16 hangs, `hold=short:<rows>/600` and `behind:open`) ...AND ONCE THE PREPARE
      // HAS REPORTED, ITS ROWS ARE HELD AT MOST REPORTED_HOLD_MAX_MS MORE when they are this page's answer, short of the view or
      // lacking only the session's opening bar (reportedShows, its trade-off). Every wake inside the bound still shows on
      // `settled` alone; past it, `released` is the only addition, and the hang guard stays for every other refusal.
      // ⭐ (2026-12-14, the live-market sweep of 12-14: 6 `released:short` switches, p50 1,114 ms) ...AND NOT EVEN THE BOUND once the
      // prepare's older window came back EMPTY (prefetch.olderWindowEmpty): nothing older is on its way, and the bound could only
      // end on the same rows. The same rule shows them (reportedShows); only the wait goes.
      let releaseDue = false
      let releaseT = null
      const releasable = () => (releaseDue || (reported && olderWindowEmpty(requestedSym, tf, sess))) && reportedShows(requestedSym, rv.tf, sess)
      const release = () => { released = true; stopWatchI(); commitHere() }
      const armRelease = () => {
        if (releaseT != null || releaseDue) return
        releaseT = setTimeout(() => {
          releaseT = null
          releaseDue = true
          if (!alive || genRef.current !== gen || committed || forced) return
          if (settled()) { stopWatchI(); commitHere() } else if (releasable()) release()
        }, Math.min(REPORTED_HOLD_MAX_MS, hangIn()))
      }
      P.prefetchBarsToIDB([requestedSym], fetchTf(tf), { priority: true, immediate: true, ...sess })
      // (B9) `need`: the rows this view draws, in the prepared key's rows (routeView): a local copy short of it is asked for
      P.prepareForDisplay(requestedSym, fetchTf(tf), { signal: prepCtl?.signal ?? null, ...sess, need: rv.need }).then((outcome) => {
        if (!alive || genRef.current !== gen || committed) return   // a newer request owns the screen
        lastOutcomeRef.current = outcome
        // ⭐⭐ (2026-11-27) NEVER A SHORT PAGE: a prepare that reports while the held rows are still short of the view
        // (its lake wait ran out first) does not commit; the watcher commits the moment they cover it, and the hang guard
        // below stays. A failure or an empty answer commits (the chart shows its own honest state).
        reported = true
        const failed = outcome === 'error' || outcome === 'nodata' || outcome === 'hang'
        // (zero rows counted: a source that cannot count them, so the report commits as before; and a key whose view
        // draws none of its rows, prefetch.viewDrawsNone: the server's report is in, and the chart shows that it has none)
        const uncounted = !(storePrefetch.heldRows?.(requestedSym, fetchTf(tf), sess) ?? 0)
        if (failed || uncounted || !BARSTORE || !INTRADAY.has(String(rv.tf)) || settled()) commitHere()
        else if (releasable()) release()
        else { recheckSoon(); armRelease() }
      }).catch(() => { if (alive && genRef.current === gen) commitHere() })

      // A poll alongside it, because the ±6 neighbour warmer may repair this
      // symbol from the shared queue before our own prepare resolves — committing
      // the moment the cache is good is strictly better than waiting for our
      // request to come back.
      // ⭐ (2026-11-21) with the device store on it is woken by prefetch.watch (a repair, a device copy, the
      // answer), never a POLL_MS poll; off (and under the legacy source) it keeps the poll (watchEntry).
      let timer = null
      let unwatchI = null
      // (2026-12-06) the key says "no data" now (noDataFor: the server's answer, or the build's proof reaching the page
      // while this switch waited): nothing more to wait for, and the commit is recorded as what it is
      const noData = () => { if (!noDataFor(requestedSym, rv.tf, sess)) return false; lastOutcomeRef.current = 'nodata'; return true }
      const stopWatchI = () => { const u = unwatchI; unwatchI = null; if (u) u() }   // (safe to call again: see stopWatch)
      const tick = () => {
        if (!alive || genRef.current !== gen) return
        seePre()
        if (noData() || settled()) { commitHere(); return }
        if (releasable()) { released = true; commitHere(); return }
        timer = setTimeout(tick, POLL_MS)
      }
      seePre()   // (the route was just decided on this entry: what the device rule said of it then)
      unwatchI = watchEntry(requestedSym, fetchTf(tf), sess, () => {
        if (!unwatchI || !alive || genRef.current !== gen || committed) return
        seePre()
        if (noData() || settled()) { stopWatchI(); commitHere() } else if (releasable()) release(); else recheckSoon()
      })
      if (!unwatchI) timer = setTimeout(tick, POLL_MS)
      // ⭐ (2026-12-11, the market-hours sweep's "roll hold": 15 typed 60m presses held 75-209 ms on the switch's own request)
      // ...AND ONE LOOK THE MOMENT IT LISTENS. The prepare's synchronous start (its urgent device read, prefetch `_deviceRead`)
      // can join a fresh device copy from the device's recently-read cache BEFORE this watcher subscribed: no change came
      // after it, so nothing looked until the switch's own answer landed. The same rule as every wake (`settled`).
      else if (!committed && (noData() || settled())) { stopWatchI(); commitHere() }

      // ⚠️ THE BACKSTOP IS A HANG GUARD, NOT A RESULT. `prepareForDisplay` resolves
      // on success AND on failure, so the only way to reach this is a request that
      // never settles at all. Committing is still the least-bad answer — a member
      // staring at the previous symbol forever is worse than a chart that says it
      // is loading — but it is recorded as degraded, exactly like 'error'.
      let deadline = setTimeout(function onDeadline(late) {
        if (!alive || genRef.current !== gen || forced) return
        // (#3034) a cut D/W/M tail whose cover never went out: asked now, and the guard waits for it once more
        if (late !== true && coverIfCut(requestedSym, fetchTf(tf), sess)) { deadline = setTimeout(() => onDeadline(true), HANG_COVER_GRACE_MS); return }
        lastOutcomeRef.current = forcedWhy()
        forced = true      // (a hold's own guard fires at the same bound: never a second hold after it)
        stopHold()
        commitHere()
      }, hangIn())

      return () => { alive = false; if (timer) clearTimeout(timer); clearTimeout(recheckT); clearTimeout(releaseT); stopWatchI(); clearTimeout(deadline); if (!committed) { try { prepCtl?.abort() } catch { /* ignore */ } } leaveHold() }
      // ⚠️ `displayedSym` IS A DEPENDENCY, NOT A REF READ DURING RENDER. Reading a
      // ref while rendering is unsafe under concurrent rendering (and the lint rule
      // says so). Depending on it re-runs this effect exactly once after a commit,
      // where the first guard immediately returns — so the extra pass costs one
      // comparison and correctly tears down the finished prepare.
    }
  }, [requestedSym, tf, enabled, displayedSym, showExtended, group, scope, scoped])

  return displayedSym
}

/** @internal test/harness seam: how the most recent commit was reached
 *  ('current' | 'authoritative' | 'nodata' | 'error' | 'hang' | null for the
 *  synchronous warm path). A harness must not count a degraded commit as a
 *  successful handoff, so it has to be able to tell them apart. */
export function lastHandoffOutcome(ref) { return ref?.current ?? null }

// Fast enough that a repair landing between ticks is not perceptible, slow
// enough that a long prepare costs a handful of cache reads, not hundreds.
const POLL_MS = 25
// How long a daily symbol not yet in memory may hold the previous chart.
export const DAILY_HOLD_MAX_MS = 400
// The hang guard's number lives in a leaf module (handoffBudget.js), shared with the timeframe hold.
export { HANDOFF_HANG_MS }
