// app/src/components/chart/useDoubleBuffer.js
//
// ─── ⭐⭐ THE CHART WIDGET'S TWO LAYERS (2026-11-27, the double-buffered next row; rules in doubleBuffer.js) ──────────
//
// A list-linked chart widget renders its pane TWICE, stacked: the FRONT (shown) and the SHADOW (laid out under it,
// visibility hidden, inert), each under its own layer handle: NESTED in the board's (hidden whenever the board is) and
// CURRENT (a hidden layer keeps its bar store BASE feed, re-rendered in idle tasks; boardVisibility.js), so the shadow's
// loops, keys, intervals, crosshair, debug handle and manifest slot are paused exactly like a hidden board's while its
// bars stay current. The two panes get the SAME props except `sym`.
//
//   • A press to the row the shadow holds, when the shadow's chart has REPORTED a pass of that symbol at the front
//     chart's timeframe, session and the widget's settings, holding the bars the store gives that key NOW (review of
//     #2922, F3), drawn under the widget's replay cutoff, with the two charts' views alike (F1: the view MODE): the
//     FLIP. The layers swap roles in the press's render (`front` is state); in its commit the handles swap QUIETLY (the
//     shown one's muted feeds catch up there, the live developing bar included), focus inside the old front moves to the
//     new one (F5), and the group member's paint is recorded as a 'flip' for the switch-speed instrument.
//   • Any other press: the NORMAL switch of the front pane, exactly today's path.
//   • After every change of the front's symbol: the hidden pane is set, in idle time (a transition), to the row ahead
//     in the direction of travel (doubleBuffer.nextShadowSym). After a change of the front's view, and after each pass
//     of the shadow, the shadow MIRRORS the front's view mode in idle time: its locks (a view lock: a range, a pan, a
//     zoom; a replay view lock) at the frame they give it, or its zoom width (doubleBuffer.mirrorFrameFor, F1). The
//     replay cutoff reaches both layers as a prop (owner, 2026-11-27: instant zoomed out and in change-date mode).
//   • (F2) The board's shadow budget is the BOARD SLOT's (its layer handle), and a widget on a board that is not shown
//     gives its shadow back (and drops the hidden pane) until the board is shown again.
//
// ⛔ A WIDGET THE BOARD CANNOT GIVE A SHADOW (MAX_SHADOWS taken), a host with no group scope, the <Activity> keep-alive
// (its handle is no layer), the store off, the touch tier: never double-buffered (`eligible` false), one pane as before.

import { flushSync } from 'react-dom'
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react'
import { createBoardVisibility, hasPendingCurrent, whenInputQuiet, pressPreRenderAllowed, timePressRender, flushCurrentNow, runSyncPass, pressRenderOverBudget } from './boardVisibility'
import { registerPressChart, pressPreRenderFits, enqueueRowPrep, dropRowPrep, stagedRowFor, noteRowDrawn, noteOwnDrawReady, ownDrawStats } from './pressBoard'
import { getBarStore } from '../../data/barStore/index'
import { legacyBars, newestBarIsFormingOf } from '../../data/barStore/adapter'
import { keyOf } from '../../data/barStore/types'
import { customSpecOf, deriveCustomTf, deriveWmFromDaily } from './customTfRows'
import { baseBarsFor } from './timeframes'
import { BARSTORE } from './barStoreSwitch'
import { chartKeyFor } from './useBarSnapshotBars'
// (2026-12-21) the flip's "nothing more is coming" rule and the window a report read live in ./shadowWhole, which the
// pane's typed device lane (pane/ChartPane `covers`) asks too: ONE rule for the lane that names and the flip that shows
import { shadowWhole, wholeWithoutJoin, intradayWhole, reportWindow } from './shadowWhole'
export { shadowWhole, reportWindow }
import { subscribeScanNeighbors, typedNextFor, typedNextAt, typedNextDecided, typedNextFromRow, TYPED_NEXT_MS, derivedRowOf } from './neighborFrames'
import { recordPaint, viewNeed, memberViewSpan, rowsLeftOfDate } from './paintLog'
import { setFlipProbe, flipAwaited, noteFlipReport, setFlipSwap, setFlipFreshen } from './flipReady'
import { pressTfShortOn, pressFreshenOn, pressHandScaleOn } from './pressSwitch'
import { samePictureRefusal } from './samePicture'
import { swapLayerDom, LAYER_REST_ATTR } from './boardLayer'
import { heldRows, historyComplete, deviceHold, savedHold } from '../../data/barStore/prefetch'
import { afterPaint } from '../../utils/afterPaint'
import {
  doubleBufferOn, acquireShadow, shadowTargetsFor, flipDecision, barsContentEqual, barsCurrentFor, barsCurrentButTail, viewParity, dateViewParity, rowsAtDate, ANCHOR_PRESENT, reportsBigMemory, tfViewParity, tfAtPin, viewDetail, mirrorFrameFor, tfMirrorFrameFor, mirrorStillFits, noteDecision, noteSwapLines, noteRetarget,
  requestRetarget, retargetSettled, cancelRetarget, lockedFlipPair, symbolSession, noteSplitFinished, noteRetargetIssued, noteRetargetStarved, retargetCommitsPlain, noteFreshen, noteFreshenHeld, noteFreshenThrew, freshenAllowed, doubleBufferStats } from './doubleBuffer'
import { habitualTfs } from './tfHabit'
import { ratioBarsNowFor } from './ratioSource'
import { isRatioSymbol } from '../../lib/ratioSymbol'

// (pressBoard's counts of `uct.press.ownDraw`, beside this module's own: window.__uctDoubleBuffer, where the rigs read)
doubleBufferStats().ownDraw = ownDrawStats()

/** The bars array a chart of the reported symbol, timeframe and session hands the library NOW, by the chart's own
 *  path (useBarSnapshotBars): the base snapshot's rows (`adapter.legacyBars`, memoised per snapshot); for a CUSTOM
 *  timeframe, their filed resample (customTfRows.deriveCustomTf); for W / M whose own key is still empty, the filed
 *  resample of the held daily rows (deriveWmFromDaily) (review of #2922, N2). null: no store, no key, not held.
 *  Never creates a registry entry. */
export function barsNowFor(report) {
  if (!report || !report.sym || !_storeOn()) return null
  // (a ratio: its symbols' rows combined, the very series its chart draws: ./ratioSource)
  if (isRatioSymbol(report.sym)) return ratioBarsNowFor(report.sym, report.tf, { showExtended: !!report.ext, replayCutoff: report.cutoff || null, windowTo: reportWindow(report)?.to ?? null })
  // (owner, 2026-11-27) under the cutoff the chart drew at: an intraday replay reads its own window (chartKeyFor)
  // (owner, 2026-11-27) and under the date box's anchor (`date|width`): an intraday chart's window at that date
  const key = chartKeyFor({ sym: report.sym, resolvedTf: report.tf, showExtended: !!report.ext, replayCutoff: report.cutoff || null, hasOverride: false, viewWindow: reportWindow(report) })
  if (!key) return null
  return _barsOf(key, report)
}
const _storeBars = (key, report) => {
  const store = getBarStore()
  const snap = store.registry.has(key) ? store.getBaseSnapshot(key) : null
  const all = snap ? legacyBars(snap) : null
  const tf = String(report?.tf ?? '')
  const spec = report ? customSpecOf(tf, !!report.ext) : null
  if (spec) return all?.length ? deriveCustomTf(all, spec) : null
  if ((tf === 'W' || tf === 'M') && !all?.length) {
    const d = store.peek ? store.peek(keyOf({ sym: report.sym, tf: 'D' })) : null
    const daily = d ? legacyBars(d) : null
    return daily?.length ? deriveWmFromDaily(daily, tf) : null
  }
  return all
}
/** The rows the view of `member`'s chart asks of timeframe `tf` (paintLog viewNeed; 0: a custom one's are not its own rows'). */
const needRows = (member, tf) => { try { const n = viewNeed(member, tf); return baseBarsFor(String(tf), n) === n ? n : 0 } catch { return 0 } }
/** ⚡ (2026-12-29) What chart/samePicture asks about an extended view, and about D / W / M: how many bars wide `member`'s view is, and
 *  does the store call the newest of that chart's bars forming (the server's word for that very bar; before one came, a bar
 *  still developing). */
function viewSeen(member, report) {
  if (!report || !(report.ext || ['D', 'W', 'M'].includes(String(report.tf)))) return null
  let forming = false
  try {
    const key = chartKeyFor({ sym: report.sym, resolvedTf: report.tf, showExtended: !!report.ext, replayCutoff: null, hasOverride: false, viewWindow: null })
    const store = getBarStore()
    const snap = key && store.registry.has(key) ? store.getBaseSnapshot(key) : null
    forming = snap ? newestBarIsFormingOf(snap) ?? !!snap.developing : false
  } catch { forming = false }
  return { span: memberViewSpan(member), forming }
}
/** ⚡ (2026-12-29) WHAT A SWAP WHOSE BARS ARE PROVED TELLS THE LAYER IT SHOWS (`showsCurrent`). true: a re-render it has waiting runs
 *  after the paint if nothing but the bars can have moved, else in the press. 'picture': the picture is proved too, by the very rule
 *  of the 'stale' presses (chart/samePicture: the chart reads nothing but the rows it draws, and those, its drawings, its
 *  studies' reach and the gold volume bar stand as they are): the marks a server's answer left on the snapshot may have moved as
 *  well (useBarSnapshot onlyAnswerMarksMoved). Asked only when a re-render waits; that rule's switch off: true, as before. */
function shownProof(vis, report, member) {
  if (!hasPendingCurrent(vis)) return true
  try { return samePictureRefusal(report, barsNowFor(report), needRows(member, report.tf), viewSeen(member, report)) === null ? 'picture' : true } catch { return true }
}
/** (diagnostics, 2026-12-02: 22 of 101 refusals on the cloud rig were 'stale' with NO hidden re-render waiting, so the
 *  freshener never ran) WHAT DIFFERED when a press was refused 'stale': is the store's base array the one the reported
 *  bars were made from (`base`: 'same' = the base did not move, so a DERIVED array was made again; 'moved' = a new base
 *  snapshot; 'none' = the key is not held), the two lengths, and whether the first and last bar agree. Read-only, and
 *  only on a refusal. doubleBufferStats().log[].view.stale */
export function refusedBarsDetail(report, pending = null) {
  try {
    if (!report || !report.sym || !_storeOn()) return { base: 'none' }
    const key = chartKeyFor({ sym: report.sym, resolvedTf: report.tf, showExtended: !!report.ext, replayCutoff: report.cutoff || null, hasOverride: false, viewWindow: reportWindow(report) })
    const store = getBarStore()
    const snap = key && store.registry.has(key) ? store.getBaseSnapshot(key) : null
    const all = snap ? legacyBars(snap) : null
    const was = report.bars || null
    const now = barsNowFor(report)
    const bar = (b) => (b ? `${b.t}|${b.o}|${b.h}|${b.l}|${b.c}|${b.v}` : '')
    return {
      tf: String(report.tf),
      base: !all ? 'none' : (was && (derivedRowOf(was) === all || was === all)) ? 'same' : 'moved',
      derived: !!(was && all && was !== all && derivedRowOf(was) !== was),
      n: [was ? was.length : null, now ? now.length : null, all ? all.length : null],
      first: !!(was && now && was.length && now.length && bar(was[0]) === bar(now[0])),
      last: !!(was && now && was.length && now.length && bar(was[was.length - 1]) === bar(now[now.length - 1])),
      pending,
    }
  } catch { return { base: 'error' } }
}
// ⭐⭐ (2026-12-02, flip misses on list walks: rig run 46852708995 logged up to three decisions for ONE press, and the
// press after it was refused 'no-front') THE WIDGET'S LAYERS ARE TWO STATES, NOT ONE.
// A press is a state update made while rendering. React keeps such an update in the hook's base state only when no
// earlier update of that hook is still waiting (ReactFiberHooks rerenderReducer: "Don't persist the state accumulated
// from the render phase updates to the base state unless the queue is empty"). The hidden layers' re-target is a
// TRANSITION, and it is still waiting exactly when its chart has not finished rendering. With both in one hook, the
// next render forgot the press and decided it again: one more decision counted, the front chart's report cleared again
// (it had drawn the symbol and reports no more: 'no-front' on the next press), and the old re-target then landed on a
// base that was still the previous front (the hidden layer took the row the front already showed).
//   `press`: the front, and every layer as the last press left it. Written ONLY while rendering. No transition ever
//            waits in its queue, so a press is kept. `gen` counts the presses that moved a layer.
//   `ovl`:   what the hidden layer was set to SINCE that press (re-targets, drops): the only state
//            a transition writes. Stamped with the `gen` it was planned under; one planned under an earlier press is
//            ignored (its rows were the previous front's), and the press's own retarget follows.
// The widget reads the two as one (`withOverlay`); a press writes that whole reading back as the new `press`.
const OVL_NONE = Object.freeze({ gen: -1, hid: null })
/** `date|width` (the widget's anchor key) as the chart's own { date, width }, or null. */
export function anchorOfKey(key) {
  if (!key) return null
  const [date, w] = String(key).split('|')
  const width = Number(w)
  return date && width > 0 ? { date, width } : null
}
// ⚡⚡ (2027-01-01, `uct.press.dateSwap`) A LAYER'S OWN DATE (`anchs[i]`): `date|width` while the layer is held at a date the widget
// is not at, ANCHOR_PRESENT while it is held at none, null (every layer, always, until a whole date is typed into the date box):
// it follows the widget's, as it did before this existed. The front's is always null.
const heldDate = (b, i) => b?.anchs?.[i] ?? null
/** The date layer `i` of `b` draws at, as its chart reports it: its own, else the widget's (`anchorNow`); null: none. */
export function layerAnchorOf(b, i, anchorNow) {
  const v = heldDate(b, i)
  return v == null ? anchorNow || null : v === ANCHOR_PRESENT ? null : v
}
/** The layers as shown: `base` (the press state) with the hidden layers' overlay of the SAME press applied. */
export function withOverlay(base, o) {
  if (!o || o.gen !== base.gen || !o.hid) return base
  let { syms, tfs } = base
  const anchs = base.syms.map((_, i) => heldDate(base, i))
  if (o.hid) {
    syms = syms.slice(); tfs = tfs.slice()
    for (const k of Object.keys(o.hid)) {
      const i = Number(k)
      if (i === base.front) continue   // the front is the press's alone
      syms[i] = o.hid[k].sym; tfs[i] = o.hid[k].tf; anchs[i] = o.hid[k].anch ?? null
    }
  }
  return { ...base, syms, tfs, anchs }
}
/** An overlay update: `fn(layers) -> layers` (the hidden layers' change, written as before), planned under `base`. A no-op
 *  once a later press holds the state. */
export function overlayWrite(base, fn) {
  const gen = base.gen
  return (o) => {
    if (o.gen > gen) return o
    const x = withOverlay(base, o.gen === gen ? o : OVL_NONE)
    const y = fn(x)
    if (y === x) return o
    let hid = null
    for (let i = 0; i < base.syms.length; i++) {
      if (i === base.front) continue
      const anch = heldDate(y, i)
      if (y.syms[i] !== base.syms[i] || y.tfs[i] !== base.tfs[i] || anch !== heldDate(base, i)) (hid ||= {})[i] = { sym: y.syms[i], tf: y.tfs[i], ...(anch != null ? { anch } : {}) }
    }
    return { gen, hid }
  }
}
let _barsOf = _storeBars
let _storeOn = () => !!BARSTORE
/** Tests: the bar store's switch as this module reads it (null restores BARSTORE). */
export function __setDoubleBufferStoreForTests(v) { _storeOn = v === null || v === undefined ? () => !!BARSTORE : () => !!v }
/** Tests: what a key's bars are NOW (null restores the bar store). */
export function __setDoubleBufferBarsSourceForTests(fn) { _barsOf = typeof fn === 'function' ? fn : _storeBars }

/** (2026-12-19) The layers `b` as an imperative swap `a` shows them: `a.front` in front, holding `a.sym` at `a.tf`. `b` itself
 *  when it already does. */
export function pinApplied(b, a) {
  if (b.front === a.front && b.syms[a.front] === a.sym && String(b.tfs[a.front]) === String(a.tf)) return b
  const syms = b.syms.slice()
  const tfs = b.tfs.slice()
  syms[a.front] = a.sym
  tfs[a.front] = a.tf
  return { ...b, syms, tfs, front: a.front }
}
const _swapStats = { applied: 0 }
/** (diagnostics, rails, the rig) imperative swaps made on this page (useDoubleBuffer `applySwap`). */
export function flipSwapStats() { return _swapStats }
export function __resetFlipSwapStatsForTests() { _swapStats.applied = 0 }
/** (2026-12-28, the freshener: see `freshenTarget`) How long no press on this page freshens a hidden layer after a freshen
 *  that did not end in a proved flip: that press paid for a hidden render AND a React switch. One press in this long may
 *  try again (a page that was only unlucky comes back; a board whose reports wait for the host worker stops paying). */
export const FRESHEN_LOST_BACKOFF_MS = 20000
let _freshenLostUntil = -Infinity
/** Tests: forget the page's last lost freshen. */
export function __resetFreshenForTests() { _freshenLostUntil = -Infinity }

// ⚡⚡ (2026-12-18, the slow-PC rig's production flips: the flip's proof was asked THREE times in a press's task, ~11 ms of a
// 62 ms flip: the key handler's question (handoffGroups decideGroupShow -> flipReady probe -> `decide`, 6.1 ms for two charts),
// the press's render (`decide` again, 2.4) and the commit's re-proof of the shown layer's bars (2.3)) ONE PROOF A PRESS.
// What the probe proved is taken by the render of the same press when NOTHING it read can have moved: the same task (no
// input, timer or frame ran between), the same layers object, the same reports, the same settings, cutoff and anchor, and
// the bar store's registry at the same revision (data/barStore/registry `rev`: any entry made, set or evicted moves it). The
// commit takes the render's proof on the same terms (the shown layer's report and the revision). Anything else is decided
// again exactly as before. Only a FLIP is carried: a refusal is decided again with its diagnostics (`why`).
/** The bar store's revision as this module's bars read it; null = unknown (a test's own bars source): never carried. */
let _revOf = () => { try { return getBarStore().registry.rev() } catch { return null } }
const _defaultRevOf = _revOf
let _revOverride = false
const _storeRev = () => {
  if (_revOverride) return _revOf()
  if (_barsOf !== _storeBars || !_storeOn()) return null
  const r = _revOf()
  return Number.isFinite(r) ? r : null
}
/** Tests: the revision the carried proof is checked against (`fn() -> number|null`; null restores the store's). */
export function __setDoubleBufferRevForTests(fn) { _revOverride = typeof fn === 'function'; _revOf = _revOverride ? fn : _defaultRevOf }
// THE TASK a proof was made in: one token per task, dropped by the task's own zero timer (a press's handler, its render and
// its commit run in one task; a proof is never carried into another)
let _task = null
function _taskNow() {
  if (_task) return _task
  const t = (_task = {})
  setTimeout(() => { if (_task === t) _task = null }, 0)
  return t
}
/** Tests: end the current task's token (as its zero timer would). */
export function __endProofTaskForTests() { _task = null }
const _proofStats = { probed: 0, carried: 0, commitCarried: 0 }
/** (diagnostics, rails) flips the probe proved, how many a press's render took from it, and commits that took the render's. */
export function flipProofStats() { return _proofStats }
export function __resetFlipProofStatsForTests() { _proofStats.probed = 0; _proofStats.carried = 0; _proofStats.commitCarried = 0 }

/** Can this widget be double-buffered at all (the page's switch, the store, a deciding board, a layer or no parent)? */
export function doubleBufferEligible({ scope, color, parentVis }) {
  return doubleBufferOn() && _storeOn() && !!scope && !!color && (!parentVis || !!parentVis.layer)
}

const _ric = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 1000 }) : setTimeout(fn, 50))
const _cic = (h) => { try { if (typeof cancelIdleCallback === 'function') cancelIdleCallback(h); else clearTimeout(h) } catch { /* gone */ } }
const MIRROR_DEBOUNCE_MS = 120
/** (2026-12-04) How long after a press, a resting mouse or a typed name re-targeted the hidden layers URGENTLY they stay
 *  its PRESS TARGET (boardVisibility.forwardWhileCurrent `pressUntil`): every store change of theirs is applied at once, in
 *  a task of its own. Covers a press's release (~100 ms), a rest then a click, and a typed name then Enter. */
export const PRESS_TARGET_MS = 1500
/** (lane C) How long after a retarget the hidden layer's feed re-renders in its own task, not idle time
 *  (boardVisibility.forwardWhileCurrent `promptUntil`), unless its chart reports first. */
// (2026-12-02, 'shadow-unreported' 3-6 s after the re-target committed: B owner GNTX 2968 ms, ORGO 5875 ms) UNTIL THE LAYER
// REPORTS, in practice: the window was 1500 ms from the ISSUE, and a cold row's bars land later than that (the request,
// the deep join). From then on each of its updates waited for an idle period (500 ms timeout) and then for a transition,
// on a board whose main thread is never idle; and a layer that has not reported is a layer no press can flip to. The
// window ends when the layer's chart reports the row (the reporter zeroes it), so a longer bound costs nothing after
// the first pass; it is a bound only for a row that never draws (no data): its few updates stay in input-quiet tasks.
export const RETARGET_PROMPT_MS = 8000
const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
// ⭐⭐ (2026-12-13, the low-end rig: 172 of 197 symbol presses refused 'shadow-other-row' with 1.8-5 s between presses, a
// normal PC flipping ~90%) A HIDDEN RE-TARGET THAT CANNOT COMMIT AS A TRANSITION COMMITS AS A PLAIN UPDATE. The lane's
// re-target is a transition: React renders it interruptibly and starts it again after every more urgent update of the
// root. On a slow CPU its render (the hidden pane, hundreds of ms) never got to its commit before the next lake join or
// live frame restarted it, so the layer stayed on the old row until React expired the transition (~5 s). A transition
// still uncommitted RETARGET_STARVE_MS after it was issued is committed again as a plain update (the typed name's urgent
// write, `set()`: React renders it without yielding, so nothing can restart it) in a task of its own once input is quiet,
// and while this page starves transitions REPEATEDLY (boardVisibility `transitionsStarve`: TRANSITION_STARVE_ON_COUNT
// starves within TRANSITION_STARVE_WINDOW_MS, off after TRANSITION_STARVE_QUIET_MS without one) every re-target commits
// that way from the start. ⛔ (2026-12-14) never after ONE starve: that latch made a fast PC's whole session plain.
// ⛔ Only the HIDDEN layer moves (the overlay `ovl`: the front's props do not change, its pane is memo'd), and the flip's
// proof (`decide` / flipDecision) is untouched: the layer is flippable only after its chart reports the row.
// (fast PC: the transition commits within the next task or two, long before RETARGET_STARVE_MS: nothing changes)
/** How long a re-target's transition may stay uncommitted before it is committed as a plain update. */
export const RETARGET_STARVE_MS = 250
/** The typed name's expiry re-plan waits this long past TYPED_NEXT_MS (typedNextFor reads `<=`: at the very ms it stands). */
export const TYPED_EXPIRY_PAD_MS = 20
/** (2026-12-03) How long a pressed timeframe button names its timeframe for the hidden layer (`prepareTf`): its click lands
 *  ~80-120 ms after the press; a press dragged off the button stops costing the row ahead after this. */
export const TF_INTENT_MS = 1500

/**
 * @param {object} o
 * @param {boolean} o.eligible        doubleBufferEligible(...) for this widget (stable for its life)
 * @param {string} o.sym              the symbol the widget shows now (useSymbolHandoff's)
 * @param {string|null} o.tf          (lane C, PR 2.1) the widget's timeframe now: a change of it alone is a TIMEFRAME press,
 *                                    which flips when the hidden layer holds this symbol at that timeframe
 * @param {string[]|null} o.tfBar     the codes on the chart's timeframe bar (the habitual timeframe is one of them)
 * @param {object|null} o.settings    the pane's stored settings (identity)
 * @param {string|null} o.cutoff     the widget's replay cutoff (change-date mode), or null: a flip needs a hidden chart that
 *                                    drew under the same one
 * @param {string|null} o.shown      (2027-01-02) the day the replay's step bar shows (null: the cutoff itself): likewise
 * @param {string|null} o.anchor     the date the member went to (the date box, `date|width`), or null: likewise
 * @param {string|null} o.dateDraft  (2027-01-01) the date typed into the date box and not gone to yet (`date|width`, its candles
 *                                    on the page), or null: the hidden chart takes the front's row at it, and Enter on it may swap
 * @param {object} o.scope            the board's group store (the shadow budget's scope when there is no board handle)
 * @param {object|null} o.member      the identity the widget's chart paints under (PaintMemberContext)
 * @param {object|null} o.parentVis   the board's layer handle, or null
 * @param {() => object[]} o.panes    each layer's pane instance (ChartPane's imperative handle: getDateMeta, viewDo, focus)
 * @param {() => Element[]} o.layerEls each layer's wrapper element
 * @param {(() => boolean)|null} o.swapOk (2026-12-19) may a press swap the layers imperatively now (`applySwap`)? false: the
 *                                    widget shows something of its symbol outside the layers; null: yes
 * @returns {{on: boolean, syms: (string|null)[], tfs: (string|null)[], front: number, handles: object[], reporters: Function[], viewChanged: Function, focusFront: Function}}
 */
export function useDoubleBuffer({ eligible, sym, tf = null, tfBar = null, settings, cutoff = null, shown = null, anchor = null, dateDraft = null, scope, member, parentVis, panes, layerEls, boardCharts = null, swapOk = null, choices = null }) {
  const [owner] = useState(() => ({}))
  const [slotOk, setSlotOk] = useState(false)
  // each layer's handle: NESTED in the board's and CURRENT, made once, disposed at unmount
  // ⭐ (2026-12-03, owner ruling) TWO LAYERS: the front and ONE hidden layer
  const N = 2
  const [IDX] = useState(() => Array.from({ length: N }, (_, i) => i))
  const hiddenOf = (b) => IDX.filter((i) => i !== b.front)
  const [handles] = useState(() => IDX.map((i) => {
    const h = createBoardVisibility({ layer: true, current: true, parent: parentVis })
    if (i > 0) h.state = 'hidden'   // before anything subscribes: no one to tell
    return h
  }))
  useEffect(() => () => { for (const h of handles) h.dispose() }, [handles])
  // (lane C, PR 2.1) each layer's own timeframe: the front's is the widget's; the hidden one's is the front's when it holds
  // the row ahead, or the habitual next timeframe when it holds the front's own symbol (doubleBuffer.shadowTargetFor)
  // ⛔ TWO STATES (see `withOverlay`): `press` is written only while rendering; every transition writes `ovl`
  const [press, setPress] = useState(() => ({ syms: IDX.map((i) => (i ? null : sym || null)), tfs: IDX.map((i) => (i ? null : tf)), anchs: IDX.map(() => null), front: 0, gen: 0 }))
  const [ovl, setOvl] = useState(OVL_NONE)
  const bufState = useMemo(() => withOverlay(press, ovl), [press, ovl])
  // ⚡⚡ (2026-12-19) THE IMPERATIVE SWAP THE SCREEN ALREADY SHOWS (`applySwap`): until React's state holds it, every render reads
  // the layers AS SHOWN (`pinApplied`: that front, its row), and the first render that runs makes it React's own (below)
  const appliedRef = useRef(null)
  const applied = appliedRef.current
  const buf = applied ? pinApplied(bufState, applied) : bufState
  // the press state as COMMITTED (what an overlay is planned under): written in the commit, before every other layout
  // effect of this hook, never while rendering: a press render React discards never names a press that did not happen
  const pressRef = useRef(press)
  useLayoutEffect(() => { pressRef.current = press }, [press])
  const bufRef = useRef(buf)
  bufRef.current = buf
  const settingsRef = useRef(settings)
  // the member's own session setting, as the front last reported it on a symbol that does not fix its session
  const memberExtRef = useRef(null)
  settingsRef.current = settings
  const reportsRef = useRef(IDX.map(() => null))   // each layer's chart's last committed pass (F3)
  // ⭐ (2026-12-03, the owner's D chart on production: after ONE refused arrow every next arrow was refused 'no-front',
  // the hidden layer holding the pressed row, reported, while the front was still drawing its own normal switch) THE
  // FRONT'S TIMEFRAME AND SESSION OUTLIVE ITS SYMBOL. A symbol press asks the shadow at the front's resolved timeframe
  // and session; a normal switch of the symbol alone keeps both, so until the front reports its new row, a symbol press
  // asks at the ones it last reported. `{ i, code, tf, ext }`: the layer, the timeframe code it was set to, and that
  // report's resolved timeframe and session. Taken only for the same layer at the same code; dropped when the front
  // reports or a flip moves it.
  const frontWasRef = useRef(null)
  const issuedRef = useRef([])        // per layer: the row of a re-target ISSUED and not yet committed or reported
  // ⭐ (2026-12-02, the abandoned re-target) A HELD LAYER IS MADE FLIPPABLE AGAIN BY RENDERING IT. `nonces[i]` is handed
  // to layer i's chart as a prop (ChartWidget `layerRenderNonce`): a new value renders the pane and its chart with the
  // row the layer is COMMITTED to, and that commit puts every ref written while rendering back on that row.
  const [nonces, setNonces] = useState(() => IDX.map(() => 0))
  // (review of #3719, L2) moved by an URGENT re-target: the heal below looks again (see there)
  const [healKick, setHealKick] = useState(0)
  const [retPending, startRet] = useTransition()   // the re-target transition: pending until it committed or was dropped
  const pendingRef = useRef(null)           // the press's decision, applied in its commit (F8: no side effect in render)
  const mirrorRef = useRef({ timer: 0, idle: 0 })
  const heldRef = useRef(false)             // the widget holds a shadow NOW (set in the board handle's own task)
  // when each layer was last set to a row / last reported; (2026-12-02, the stage clocks) `ask`: when its re-target was
  // issued; `sched`: when the re-target was scheduled (the press's commit, a list publishing); `press`: the last press
  const timesRef = useRef({ set: IDX.map(() => null), report: IDX.map(() => null), ask: IDX.map(() => null), sched: null, press: null })
  // (2026-12-13, the rig) per hidden layer: the log record of its last re-target ({ rec, at: issued }), stamped at its
  // commit (`toSet`) and at its chart's report of the row (`toReport`), ms after the issue (doubleBufferStats().retargetLog)
  const stageRef = useRef(IDX.map(() => null))
  // (`uct.press.dateSwap`) the date draft as committed and when it was named (Date.now), the widget's date as committed, and a date
  // press that was no swap, counted in its commit
  const draftRef = useRef(null)
  const draftAtRef = useRef(0)
  const anchorShownRef = useRef(anchor || null)
  const dateRefusedRef = useRef(null)
  const dateRunRef = useRef(null)
  const waitFrontRef = useRef(null)         // the mount's retarget, waiting for the front chart's first report (LOW-2)
  const firstRetargetRef = useRef(false)    // the widget's first retarget has been scheduled
  const retargetWantRef = useRef(null)      // [{s, sym, tf}]: the layers of the re-target holding the lane (doubleBuffer `requestRetarget`)

  // ── (F2) the budget: the board SLOT's, given back while the board is not shown ──
  // ⛔ (delta review of #2922, N1) A BOARD SWITCH RE-RENDERS NOTHING HERE. The workspace hides and shows boards in its
  // click handler, which tells this handle's subscribers synchronously: the budget moves there (a Set, nothing else),
  // and the widget's own state follows in a TRANSITION (never the click's commit); the hidden pane itself goes in idle
  // time (below), so the switch's commit unmounts no chart and renders no pane (#2901: a hide or a show re-renders
  // nothing).
  useLayoutEffect(() => {
    if (!eligible) return undefined
    const key = parentVis || scope
    let release = null
    const sync = (initial = false) => {
      // (delta 2, D2-1) the budget's truth at once, for the idle drop below (the state follows in a transition)
      // (2026-11-30) a board hidden because the whole workspace is away (the layer route keep) keeps its shadow: the return
      // shows the panes as they were instead of mounting them again (A/B 46528359243: +450 ms, long tasks 117 + 79 ms)
      const shown = !parentVis || parentVis.state === 'visible' || parentVis.away === true
      let next = null
      if (shown && !release) {
        release = acquireShadow(key, owner, { charts: Number.isInteger(boardCharts) ? boardCharts : null })
        next = !!release
      } else if (!shown && release) {
        release(); release = null
        next = false
      }
      if (next === null) return
      heldRef.current = next
      if (initial) setSlotOk(next)
      else startTransition(() => setSlotOk(next))
    }
    sync(true)
    const off = parentVis && typeof parentVis.subscribe === 'function' ? parentVis.subscribe(() => sync(false)) : null
    return () => { if (off) off(); if (release) release(); heldRef.current = false }
  // (2026-12-11) `boardCharts` too: a board whose charts change gives back and takes again under its new cap (every cleanup of
  // a commit runs before its effects, so the widgets the old cap held let go first, and the first ones under the new cap
  // keep theirs)
  }, [eligible, scope, owner, parentVis, boardCharts])
  // a widget without a shadow holds no hidden pane (its canvases go): in idle time, as a transition
  useEffect(() => {
    if (!eligible || slotOk) return undefined
    const idle = _ric(() => {
      if (heldRef.current) return   // (D2-1) the board was shown again and took the shadow back: keep the pane
      const b = bufRef.current
      if (hiddenOf(b).every((i) => b.syms[i] == null)) return
      for (const i of hiddenOf(b)) reportsRef.current[i] = null
      const base = pressRef.current
      startTransition(() => setOvl(overlayWrite(base, (x) => {
        if (hiddenOf(x).every((i) => x.syms[i] == null)) return x
        return { ...x, syms: x.syms.map((v, i) => (i === x.front ? v : null)) }
      })))
    })
    return () => _cic(idle)
  }, [eligible, slotOk, press.gen])   // (a press drops a drop still waiting: asked again under the new press)   // eslint-disable-line react-hooks/exhaustive-deps -- hiddenOf reads the fixed layer count

  // ── the press: flip, or switch the front. Decided in render (`front` is the one thing that moves); its side
  // effects (stats, the paint record, the focus) wait for the commit ──
  // ONE DECISION, ASKED TWICE: here at the press, and EARLIER by the handoff (flipReady.js), which shows at once a row the
  // shadow can flip to instead of holding it (the two can never disagree: the same function, the same refs)
  // (the panes accessor through a ref of its own, declared here: `decide` also runs from the probe, after this render)
  const panesNowRef = useRef(panes)
  panesNowRef.current = panes
  const layerElsRef = useRef(layerEls)
  layerElsRef.current = layerEls
  // (lane C, PR 2.1) `wantTf`: a TIMEFRAME press (the same symbol at the code pressed); null: a symbol press, asked at the
  // front chart's resolved timeframe. Both carry the date the member went to (#2947's anchor).
  // `why` (review of #3702, F3): the PRESS asks what a refusal compared (the log's detail); the probe does not pay for it
  // `asIfCurrent` (2026-11-28, review of #3082; restored 2026-12-28 with the freshener below): decide as if the hidden
  // layer's last pass held the store's CURRENT bars (the freshener's question, "would it flip once current?"); every other
  // check (the row, the session, the settings, the view, the cover, the device and saved-copy rules) runs as it would
  const decide = (want_sym, b, okSlot, set, cut, anch, wantTf = null, { why = false, asIfCurrent = false, date = false } = {}) => {
    const f = b.front
    const tfPress = wantTf != null
    // (2027-01-01) `date`: a DATE press, the front's own row at the date `anch`: only a layer held at that very date answers it,
    // and no other press takes a layer held at a date of its own
    const datePress = date && !!anch
    const atDate = (i) => heldDate(b, i) === (datePress ? anch : null)
    // (a symbol press while the front still draws its own switch: the timeframe and session it last reported, frontWasRef)
    const fw = frontWasRef.current
    const fr = reportsRef.current[f] ?? (!tfPress && !datePress && fw && fw.i === f && fw.code === String(b.tfs[f]) ? fw : null)
    // the hidden layer holds the press when it holds the symbol at the timeframe pressed (a symbol press: the FRONT's)
    const holdsAt = (i) => b.syms[i] === want_sym && String(b.tfs[i]) === String(tfPress ? wantTf : b.tfs[f]) && atDate(i)
    const hid = hiddenOf(b)
    const s = hid[0]
    // `need` (doubleBuffer barsCurrentFor): the rows the view draws, for a hidden chart whose rows are the store's newest; a
    // custom timeframe (its rows a resample of another key's) asks the whole array, as before (0)
    const needOf = (t) => needRows(member, t)
    const seen = (r) => viewSeen(member, r)
    // ⭐ (2026-12-06, measured: 20-24 of 100 warm presses refused 'session' on a list with a currency pair in it) THE
    // SESSION A SYMBOL PRESS ASKS IS THE ONE THE NEXT SYMBOL'S CHART DRAWS (doubleBuffer symbolSession): a pair's chart
    // shows every hour whatever the member's setting, so its layer and a stock's never agreed on `ext`.
    if (fr && !fr.forced) memberExtRef.current = !!fr.ext
    const symExt = !fr || tfPress ? null : symbolSession(fr, okSlot && holdsAt(s) ? reportsRef.current[s] : null, memberExtRef.current)
    const want = !fr ? null : tfPress ? { press: 'tf', sym: want_sym, tf: String(wantTf), ext: fr.ext, settings: set, cutoff: cut || null, anchor: anch || null, need: needOf(wantTf), seen }
      // (a date press takes no shorter proof of the candles: the whole array, or all of it but the candle being made)
      : datePress ? { press: 'date', sym: want_sym, tf: fr.tf, ext: fr.ext, settings: set, cutoff: cut || null, anchor: anch, need: 0, seen: null }
      // (2027-01-02) ...nor does a press in a replay: the shorter proofs compare the NEWEST rows of the two arrays, and a replay draws older ones
      : { sym: want_sym, tf: fr.tf, ext: symExt, settings: set, cutoff: cut || null, shown: cut ? shownRef.current || cut : null, anchor: anch || null, need: cut ? 0 : needOf(fr.tf), seen: cut ? null : seen }
    const report = okSlot && holdsAt(s) ? reportsRef.current[s] : null
    let detail = null
    let rowsToDate = 0   // (a date press) the rows the hidden chart holds at or before its date
    let tfShort = false   // (`uct.press.tfShort`) a timeframe press, refused as short alone, the hidden chart at the switch's own pin
    const view = () => {
      const p = panesNowRef.current ? panesNowRef.current() : []
      const fm = p[f]?.getDateMeta?.(), sm = p[s]?.getDateMeta?.()
      const vtf = tfPress ? String(wantTf) : fr?.tf
      if (datePress) rowsToDate = rowsAtDate(sm)
      const v = tfPress ? tfViewParity(fm, sm, { tf: vtf, fromTf: fr?.tf ?? null }) : datePress ? dateViewParity(fm, sm, anchorOfKey(anch)) : viewParity(fm, sm, { tf: vtf })
      // (diagnostics, 2026-11-28) a view refusal logs what it compared (doubleBufferStats().log[].view): a symbol press
      // (#3025) and a timeframe press alike, each against the timeframe it was framed at
      if (v !== 'ok') { try { detail = viewDetail(fm, sm, { tf: vtf }) } catch { detail = null } }
      if (tfPress && v === 'view-short') tfShort = pressTfShortOn() && tfAtPin(fm, sm)
      return v
    }
    let nowSeen = null   // the bars the decision read as current (byContent on the view-short path below)
    let d = flipDecision(want, report, asIfCurrent ? (r) => r?.bars ?? null : (r) => (nowSeen = barsNowFor(r)), view)
    const askedSame = d.same   // (chart/samePicture was asked; a rule below that answers instead keeps it: counted per press)
    if (why && !d.flip && d.why === 'stale' && !asIfCurrent) detail = { stale: refusedBarsDetail(report, hasPendingCurrent(handles[s])) }
    // ⭐ (2026-11-28, zoomed-out boards: 52 of 330 arrow presses refused 'view-short', p50 ~110 ms vs a flip's ~50) A
    // SHADOW SHORT OF ITS FRAME BECAUSE ITS SYMBOL HAS NO MORE HISTORY FLIPS. FVAV holds 828 1m rows under a 4,019-bar
    // zoomed lock: the normal switch frames the same lock on the same rows (from = lastIdx - anchorFrac x width, before
    // the first bar) and draws exactly what the hidden chart shows. Only when (1) its history is PROVED whole (the
    // store's historyComplete: a sealed deep join or a lake load that took every older piece; or, 2026-12-29, the normal
    // switch's proofs that no join is needed, ./shadowWhole wholeWithoutJoin; never a partial, failed or pending read), (2) shortness was the ONLY difference (same locks, at the lock's frame, nothing overriding it), and (3) no date or replay frames the press.
    // (2) needs no second check: viewParity answers its FIRST difference and 'view-short' is its LAST check on the
    // unanchored path (blocked views, locks, the lock's frame or the zoom are all decided before it), so a 'view-short'
    // there means every other part matched (doubleBuffer.test.js pins that order).
    // ⭐ (2027-01-01, `uct.press.tfShort`; until then never for a timeframe press, #3033, which was not measured) A TIMEFRAME PRESS TOO: the
    // ordinary switch keeps the width and pins the newest bar however few rows there are (StockChart, the `tfChanged` arm), and there the hidden
    // chart stands (tfAtPin; the real chart: StockChart.tfFlipLockedParity R10). 34 of 256 such presses on the slow PC met this, all 34 late.
    // (2027-01-01, `uct.press.dateSwap`) ...and a date press of a D/W/M chart: it reads the same rows at a date as at the present, so
    // the same proofs speak for it, and dateViewParity answers 'view-short' last too. Intraday reads a window there: refused.
    if (!d.flip && d.why === 'view-short' && report && (!tfPress || tfShort) && (!anch || (datePress && /^[DWM]$/.test(String(report.tf)))) && !cut && BARSTORE) {
      try {
        if (historyComplete(report.sym, report.tf, { showExtended: !!report.ext }) || wholeWithoutJoin(datePress ? { ...report, anchor: null } : report)) d = nowSeen && report.bars && nowSeen !== report.bars ? { flip: true, why: 'flip', short: true, byContent: true } : { flip: true, why: 'flip', short: true }
      } catch { /* the refusal stands */ }
    }
    // ⭐⭐ (2026-11-27, review of #2934: a typed cold ticker flipped to a shadow painted from a short page, and the deep
    // history's join then rescaled both charts at 966 ms) A SHADOW IS FLIPPABLE ONLY WHEN ITS ROWS COVER THE VIEW: the
    // same rule as the switch (paintLog viewNeed, counted in the view's session by the store's heldRows). Short, the
    // press takes the normal switch, which holds for a covering page.
    // (owner, 2026-11-27: charts at any date) counted on the key the hidden chart DREW (reportWindow): an intraday chart
    // at a past date (the date box, a replay cutoff) reads the window ending there, and the plain key's newest rows are
    // another set (short of the view, a flip refused that was ready; covering, a short window let through)
    // (a date press: the member's date is still the one left, so the rows are counted on the chart, back from the date typed: the
    // frame and the lookback its averages draw from, or a history with nothing older to come)
    if (d.flip && BARSTORE && report) {
      // (2026-11-28) counted in the rows of the KEY the store holds: a custom timeframe's (4h, 2h) are its native base's
      // (heldRows reads that key), so the view's need is asked in base rows too (timeframes.baseBarsFor; native: unchanged)
      const need = datePress ? rowsLeftOfDate(anchorOfKey(anch)?.width) : baseBarsFor(String(report.tf), viewNeed(member, report.tf))   // (review of #3081) back through a member date (D/W/M)
      let rows = rowsToDate
      if (!datePress) try { rows = heldRows(report.sym, report.tf, { showExtended: !!report.ext, viewWindow: reportWindow(report), upTo: need }) || 0 } catch { rows = 0 }
      // ...unless nothing more is coming for it (review of #2934, L3: the switch's own exemption, paintsWholeNow /
      // dailyHoldNeeded): a young listing's whole history is shorter than any view, and refusing it sent every press to
      // the normal switch for no gain (intradayWhole: the rows reach the series' first one, so the lake still
      // due for it can bring nothing older)
      if (rows && rows < need && !shadowWhole(report) && !intradayWhole(report)) d = { flip: false, why: 'shadow-short' }
    }
    // ⛔⛔ (2026-12-02) THE DEVICE RULE THE SWITCH ASKS RIGHT BEFORE IT SHOWS A CHART (hooks/useSymbolHandoff `refusedNow`,
    // prefetch.deviceHold). The bars proof above says the hidden chart drew the store's bars of NOW; it does not say
    // those bars may still be shown. A hidden intraday chart that painted this browser's DEVICE copy, and whose own
    // request has not answered, keeps that copy; once the copy is behind (2 minutes in the session, or its bucket
    // rolled) the chart's own rule exempts it (it has shown the key: useBarSnapshotBars `_devicePaintedRef`), the
    // store's bars have not moved, and a press would flip to a copy the switch holds back. So the flip asks the same
    // rule, on the key the hidden chart read, and a held copy is the normal switch (which holds A, asks, and waits).
    // null for a key with no device rows, a server answer, a window key (a date, a replay) and D/W/M.
    // `peekOnly`: a read of the entry as it stands (this runs while rendering the press): no re-read, no dispatch.
    if (d.flip && BARSTORE && report) {
      let hold = null
      try { hold = deviceHold(report.sym, report.tf, { showExtended: !!report.ext, viewWindow: reportWindow(report), peekOnly: true }) } catch { hold = null }
      if (hold) d = { flip: false, why: 'device-hold' }
    }
    // ⛔⛔ (2026-12-10) ...AND OF A SAVED COPY NO SERVER ANSWER HAS CONFIRMED (prefetch.savedHold): one behind the clock is the
    // normal switch, which asks first; flipped to, its newer bars came in after the paint.
    if (d.flip && BARSTORE && report) {
      let hold = null
      try { hold = savedHold(report.sym, report.tf, { showExtended: !!report.ext, viewWindow: reportWindow(report) }) } catch { hold = null }
      if (hold) d = { flip: false, why: 'saved-hold' }
    }
    // ⛔⛔ (2026-12-29, ./widgetChoices) ...AND ONLY WITH EVERY CHOICE THE MEMBER MADE ON THIS WIDGET DRAWN ON IT (the toolbar
    // hidden, the indicators hidden, the magnet, the risk %...), and nothing of its last ticker still in hand. Each value was
    // handed over when it was set; a press that comes before the hidden layer has drawn it is the normal switch.
    if (d.flip && choices) {
      const c = choices.behind(s) ?? (datePress && choices.holds(f) ? 'in-hand' : null)   // (a date moves neither ticker nor timeframe: one chart keeps the tool)
      if (c) { d = { flip: false, why: c === 'open-panel' ? c : 'view-choice' }; detail = { choice: c } }
    }
    // (2026-11-27, the live dry run) WHICH 'no-shadow': no budget, no hidden pane, the hidden pane on ANOTHER row (the
    // list's next row moved, the member reversed), or on this row with no committed pass yet (its chart still loading)
    if (d.why === 'no-shadow') {
      d = { flip: false, why: !okSlot ? 'no-slot' : hid.every((i) => b.syms[i] == null) ? 'no-shadow'
        : !hid.some((i) => b.syms[i] === want_sym && atDate(i)) ? 'shadow-other-row'
          : tfPress && !hid.some((i) => holdsAt(i)) ? 'shadow-other-tf'
            // (lead ruling 2026-12-02) the layer on the pressed row is HELD: a re-target issued for it was abandoned
            // (a press re-planned before it committed), and its chart may have rendered that other row
            : hid.some((i) => b.syms[i] === want_sym && issuedRef.current[i]?.abandoned) ? 'shadow-abandoned' : 'shadow-unreported' }
    }
    if (askedSame && !d.same) d = { ...d, same: d.flip ? true : 'after' }
    // (diagnostics, 2026-12-02) a refusal that is about WHICH ROW a layer holds logs the rows: the front's, each hidden
    // layer's, and what each last reported (a layer re-targeted but not yet drawn reports its old row)
    // (2026-12-02) EVERY refusal that is not about the view logs them (a view refusal logs what it compared, above)
    if (why && !d.flip && !String(d.why).startsWith('view')) {
      const at = (i) => (b.syms[i] == null ? null : `${b.syms[i]}@${b.tfs[i]}`)
      const rep = (i) => { const r = reportsRef.current[i]; return r ? `${r.sym}@${r.tf}` : null }
      detail = { ...(detail || {}), rows: { want: want_sym, front: at(f), frontReported: rep(f), held: hid.map(at), reported: hid.map(rep), gen: b.gen } }
    }
    return { d, report, s, view: detail }
  }
  const slotOkRef = useRef(slotOk)
  slotOkRef.current = slotOk
  const memberRef = useRef(member)
  memberRef.current = member
  const flipWakeRef = useRef(0)   // the task that tells a waiting handoff of a hidden layer's report (see the reporter)
  useEffect(() => () => clearTimeout(flipWakeRef.current), [])
  const cutoffRef = useRef(cutoff)
  cutoffRef.current = cutoff
  const shownRef = useRef(shown)
  shownRef.current = shown
  const anchorRef = useRef(anchor)
  anchorRef.current = anchor
  const eligibleRef = useRef(eligible)
  eligibleRef.current = eligible
  const swapOkRef = useRef(swapOk)
  swapOkRef.current = swapOk
  const decideRef = useRef(decide)
  decideRef.current = decide   // the probe asks THIS render's decision (its `member` and refs; never a stale closure)
  // (2026-12-18, ONE PROOF A PRESS: see `_storeRev`) the probe's last FLIP and everything it was decided on
  const probedRef = useRef(null)
  // (2026-12-28, the freshener below) what `would` last answered 'freshen' on ({ tok, sym, b, h }), and the freshen that RAN
  // in this task ({ tok, sym }): the press it belongs to says so in its log entry (`fresh`: swapped, or React-rendered after all)
  const wouldRef = useRef(null)
  const freshRef = useRef(null)
  // (the mirror, defined below the probe's effect: `mirrorNow` of the render that last committed; read when a freshen runs)
  const mirrorNowRef = useRef(null)
  const freshenedNow = (s) => { const fr = freshRef.current; return !!(fr && fr.tok === _task && fr.sym === s) }
  const carriedFor = (want_sym, b, okSlot, set, cut, anch) => {
    const m = probedRef.current
    if (!m || m.tok !== _task || m.sym !== want_sym || m.b !== b || m.ok !== okSlot || m.set !== set || m.cut !== cut || m.day !== shownRef.current || m.anch !== anch) return null
    const r = reportsRef.current
    if (m.r0 !== r[0] || m.r1 !== r[1] || m.fw !== frontWasRef.current || m.rev == null || m.rev !== _storeRev()) return null
    return m.out
  }
  // the handoff's early question (flipReady.js): would a press to `s` flip now? (read off the refs of the last render)
  useLayoutEffect(() => {
    if (!member) return undefined
    const probe = (s) => {
      const b = bufRef.current
      if (!eligibleRef.current || !s || s === b.syms[b.front]) return false
      // ⭐ (2026-12-06) the hidden layer is SET to this row at the front's timeframe and has not reported: if its pass is
      // only waiting to set its last series (StockChart finishSplit), they are set here, in the press's task, and its
      // report is in before the decision below reads it. A layer whose pass has not started has nothing to finish.
      const h = IDX.find((i) => i !== b.front)
      if (h != null && b.syms[h] === s && String(b.tfs[h]) === String(b.tfs[b.front]) && !reportsRef.current[h]) {
        try { if (panesNowRef.current?.()?.[h]?.finishSplit?.() === true) noteSplitFinished() } catch { /* a pane mid-unmount: the decision refuses as before */ }
      }
      try {
        const ok = slotOkRef.current, set = settingsRef.current, cut = cutoffRef.current, anch = anchorRef.current
        const rev = _storeRev()   // (read BEFORE the decision: one that moves the store itself is never carried)
        const out = decideRef.current(s, b, ok, set, cut, anch)
        if (out.d.flip !== true) return false
        const r = reportsRef.current
        probedRef.current = { tok: _taskNow(), sym: s, b, ok, set, cut, day: shownRef.current, anch, r0: r[0], r1: r[1], fw: frontWasRef.current, rev, out }
        _proofStats.probed += 1
        return true
      } catch { return false }
    }
    // ⚡⚡ (2026-12-19) THE IMPERATIVE SWAP (chart/flipReady setFlipSwap; hooks/handoffGroups decideGroupShow `swap`). The probe's
    // flip of `s`, proved IN THIS TASK on the layers as shown (`proved`: its memo), shown here: the layers' wrappers swapped in
    // the DOM exactly as React renders them (boardLayer swapLayerDom), their handles flipped QUIETLY as the commit flips them
    // (the shown one's muted feeds catch up, after the paint when its bars are proved the store's), the paint recorded, the focus
    // carried. React's state follows when the board's deferred write of the symbol renders this widget (`appliedRef`).
    // ⛔ Only what React would render the same way: no replay cutoff and no date anchor (the layers' props differ on those).
    const proved = (s) => {
      const m = probedRef.current
      if (!m || m.tok !== _task || m.sym !== s || m.out?.d?.flip !== true || m.b !== bufRef.current) return null
      if (m.ok !== slotOkRef.current || m.set !== settingsRef.current || m.cut !== cutoffRef.current || m.anch !== anchorRef.current) return null
      const r = reportsRef.current
      if (m.r0 !== r[0] || m.r1 !== r[1] || m.rev == null || m.rev !== _storeRev()) return null
      return m
    }
    const swapTarget = (s) => {
      if (!eligibleRef.current || cutoffRef.current || anchorRef.current || !s) return null
      try { if (typeof swapOkRef.current === 'function' && swapOkRef.current() !== true) return null } catch { return null }
      const m = proved(s) || (probe(s) ? proved(s) : null)
      if (!m) return null
      const b = bufRef.current
      const f = b.front
      const h = IDX.find((i) => i !== f)
      if (h == null || b.syms[h] !== s) return null
      let els = null
      try { els = layerElsRef.current ? layerElsRef.current() : null } catch { els = null }
      if (!els || !els[f] || !els[h] || !els[f].isConnected || !els[h].isConnected) return null
      return { m, b, f, h, els }
    }
    // ⚡⚡ (2026-12-28, the press profile, design A: at normal speed 22 of the 33 charts that refused a swap were refused 'stale',
    // a re-render of the layer waiting in 22 of 22: the layer had DRAWN the row, the store took the server's first answer
    // between the hover and the click, and the press threw the layer away and rendered both widgets through React, three
    // commits, handler p50 25 ms against a swap's 4) FRESHEN, THEN SWAP (chart/flipReady setFlipFreshen; hooks/handoffGroups
    // decideGroupShow). The two-phase freshener of #3082, which 8b8813ddd3 deleted on 12-02 because it was followed by a
    // React-rendered flip; the swap that needs no render came on 12-19.
    //   `would(s)`, rendering nothing: 'swap' when the layers swap as they are; 'freshen' when the press is refused 'stale'
    //     NOW, a re-render of that layer is WAITING (boardVisibility hasPendingCurrent), and the very same decision with the
    //     layer's own bars taken as current would flip (`asIfCurrent`): so the row, the session, the settings, the view
    //     parity, the cover ('shadow-short') and the device and saved-copy rules have all said yes BEFORE anything is
    //     rendered, and so has everything the swap itself asks (`swapTarget`: no cutoff, no anchor, `swapOk`, a store that
    //     names a revision, both layers in the document). Anything else (a 'view-*' refusal, 'shadow-other-row',
    //     'shadow-unreported', 'device-hold', 'saved-hold', 'shadow-short', nothing waiting): false, and the press is today's.
    //   `run(s)`: that waiting re-render, now, as a SYNCHRONOUS pass (runSyncPass: the hidden chart applies every series
    //     and reports inside it, never split; flushSync: committed before it returns), then the UNCHANGED probe: the flip is
    //     proved again on the layer's new report by the same `decide` (flipDecision, the view, the cover, the device rules),
    //     and the swap carries that proof. Nothing here decides a flip.
    // ⛔ Not on a page whose FRESHENS are over budget (doubleBuffer freshenAllowed: the freshen's own measured cost, with
    // a re-probe; a hidden draw that slow does not belong in a press), and not for FRESHEN_LOST_BACKOFF_MS after a freshen
    // that did not end in a proved flip (a layer whose report waits for the host worker, a view the new rows moved): the
    // press it cost was a freshen AND a React switch, and one of those is enough to stop asking on this page for a while.
    // ⛔ What draws a hidden layer, and when, is untouched: this runs only on the branch "a member cannot swap", in the
    // press, for a re-render that was already waiting.
    const freshenTarget = (s) => {
      if (!pressFreshenOn() || !eligibleRef.current || cutoffRef.current || anchorRef.current || !s) return null
      const b = bufRef.current
      const f = b.front
      const h = IDX.find((i) => i !== f)
      if (h == null || b.syms[h] !== s || s === b.syms[f] || _storeRev() == null) return null
      // (the review of #6671, 9) the two free questions first: a re-render WAITING on a layer that has reported. A press
      // with nothing to freshen asks nothing else (it paid two more decisions before it took the React switch).
      if (!hasPendingCurrent(handles[h]) || !reportsRef.current[h]) return null
      // ⛔ THE FRESHEN'S OWN BUDGET (doubleBuffer freshenAllowed: its measured cost on this page, one re-probe per
      // FRESHEN_REPROBE_MS; the press pre-render's verdict only until it has samples of its own), then the stop after a
      // freshen that did not end in a swap. Both counted (`freshenHeld`): this press had something to freshen.
      const at = _now()
      if (!freshenAllowed(at, pressRenderOverBudget())) { noteFreshenHeld('budget'); return null }
      if (at < _freshenLostUntil) { noteFreshenHeld('backoff'); return null }
      try { if (typeof swapOkRef.current === 'function' && swapOkRef.current() !== true) return null } catch { return null }
      let els = null
      try { els = layerElsRef.current ? layerElsRef.current() : null } catch { els = null }
      if (!els || !els[f] || !els[h] || !els[f].isConnected || !els[h].isConnected) return null
      try {
        const ok = slotOkRef.current, set = settingsRef.current, cut = cutoffRef.current, anch = anchorRef.current
        const now = decideRef.current(s, b, ok, set, cut, anch)
        if (now.d.flip || now.d.why !== 'stale' || now.s !== h) return null
        if (decideRef.current(s, b, ok, set, cut, anch, null, { asIfCurrent: true }).d.flip !== true) return null
        return { tok: _taskNow(), sym: s, b, h }
      } catch { return null }
    }
    setFlipFreshen(member, {
      would: (s) => {
        wouldRef.current = null
        if (!pressFreshenOn()) return false
        if (swapTarget(s)) return 'swap'
        const t = freshenTarget(s)
        wouldRef.current = t
        return t ? 'freshen' : false
      },
      run: (s) => {
        // (the answer `would` just gave, in this task, on these layers; anything else is asked again)
        const w = wouldRef.current
        wouldRef.current = null
        const t = w && w.tok === _task && w.sym === s && w.b === bufRef.current && hasPendingCurrent(handles[w.h]) ? w : freshenTarget(s)
        // (nothing to freshen any more: a sibling's synchronous render already ran this layer's; the swap's own answer stands)
        if (!t) return !!swapTarget(s)
        const t0 = _now()
        let ran = 0
        try { runSyncPass(() => flushSync(() => { ran = flushCurrentNow(handles[t.h]) })) } catch { ran = 0; noteFreshenThrew() }
        // ⭐ (2026-12-28, the review of #6671, finding 2) THE FRESHENED LAYER IS FRAMED HERE, AS ITS REPORT WOULD HAVE FRAMED IT.
        // Every hidden pass is re-pinned in the next quiet task after its report (`mirrorSoon`); that task skips a layer that
        // has become the front, and this layer is the front before any task runs. Its pass moves the pin: the answer brings
        // the bar the copy lacked, the reserve the layer was pinned with goes (`pinReserve`), and the pass states its view
        // again as the distance from the newest bar it HAD, for the library's next draw. With no lock the proof compares
        // widths alone, so the swap showed the newest bar a reserve's width left of where a React switch pins it, and
        // nothing moved it afterwards (measured on the real chart: StockChart.freshenPass.test.jsx R3). The mirror's own
        // frame (mirrorFrameFor: the front's width at the pin the layer's reserve gives NOW, or the front's lock) is stated
        // here, after the pass and before the proof, and the library draws it in the swap's frame. ⛔ RESTATED even when
        // the layer reads at its pin: before the library's draw it always does (the pass's own frame is not applied yet).
        if (ran > 0) { try { mirrorNowRef.current?.(t.h, true) } catch { /* a mirror is best effort: the proof below still decides */ } }
        const swaps = probe(s)
        freshRef.current = ran > 0 ? { tok: _taskNow(), sym: s } : null
        const t1 = _now()
        noteFreshen(ran > 0, swaps, 'sym', t1 - t0, t1)
        if (ran > 0 && !swaps) _freshenLostUntil = _now() + FRESHEN_LOST_BACKOFF_MS
        return swaps
      },
    })
    setFlipSwap(member, {
      can: (s) => !!swapTarget(s),
      apply: (s) => {
        const t = swapTarget(s)
        if (!t) return false
        const { m, b, f, h, els } = t
        const report = m.out.report
        let carry = false
        try { const a = els[f].ownerDocument.activeElement; carry = !!(a && els[f].contains(a)) } catch { carry = false }
        const rested = swapLayerDom(els[f], els[h])
        handles[f].flip('hidden')
        const shows = m.out.d.short ? false : (m.out.d.tail ? 'tail' : shownProof(handles[h], report, member))
        if (shows) handles[h].showsCurrent = shows
        try { handles[h].flip('visible') } finally { handles[h].showsCurrent = false }
        choices?.shown(h)
        // what React will render next: the layers as shown, every symbol React may still be handed for this widget until its
        // handoff adopts `s` (`stale`: the front React committed, and any swap before this one) mapped onto `s`
        const was = appliedRef.current
        const committed = pressRef.current
        const stale = [...new Set([...(was ? was.stale : []), ...(was ? [was.sym] : []), committed.syms[committed.front], b.syms[f]].filter((x) => x && x !== s))]
        appliedRef.current = { sym: s, front: h, tf: b.tfs[h], stale }
        // ...a swap back onto the very layers React committed (a press back to its front's row) leaves nothing to catch up
        if (committed.front === h && committed.syms[h] === s) appliedRef.current = null
        bufRef.current = pinApplied(b, { sym: s, front: h, tf: b.tfs[h] })
        frontWasRef.current = null
        const now = _now()
        const tm = timesRef.current
        noteDecision(m.out.d, s, { ...clocks(tm, h, now), press: 'sym', view: null, pend: hasPendingCurrent(handles[h]), swap: true, fresh: freshenedNow(s) })
        noteSwapLines(report)
        if (handles[h].ownDrawn) { handles[h].ownDrawn = false; noteOwnDrawReady() }
        tm.press = now
        recordPaint(s, report?.tf, report?.bars?.length || 1, 'flip', member, false, rested)
        _swapStats.applied += 1
        if (carry) {
          queueMicrotask(() => {
            if (bufRef.current.front !== h) return
            try { panesNowRef.current?.()?.[h]?.focus?.() } catch { /* focus is best effort */ }
          })
        }
        return true
      },
    })
    setFlipProbe(member, probe, (s) => {
      // ⚡ (2026-12-04, flipReady.js FLIP_WAIT_MS) the handoff's other question: is the hidden layer SET to `s` at the
      // front's timeframe, its chart yet to report, and is that the ONLY thing between a press to `s` and a flip? The
      // decision's own answer ('shadow-unreported': a slot, a front that reported, a layer on the row, no abandoned
      // re-target), never a copy of its rules. Only a layer set within PRESS_TARGET_MS: one that has not reported long
      // after is not about to, and a hold for it would only delay every press.
      const b = bufRef.current
      if (!eligibleRef.current || !s || s === b.syms[b.front]) return false
      const h = IDX.find((i) => i !== b.front)
      if (h == null || b.syms[h] !== s || String(b.tfs[h]) !== String(b.tfs[b.front]) || reportsRef.current[h] || heldDate(b, h) != null) return false
      const setAt = timesRef.current.set[h]
      if (setAt == null || _now() - setAt > PRESS_TARGET_MS) return false
      try { return decideRef.current(s, b, slotOkRef.current, settingsRef.current, cutoffRef.current, anchorRef.current).d.why === 'shadow-unreported' } catch { return false }
    })
    return () => { setFlipProbe(member, null); setFlipSwap(member, null); setFlipFreshen(member, null) }
  }, [member])   // eslint-disable-line react-hooks/exhaustive-deps -- decide reads refs only
  // ⚡⚡ (2026-12-19) THE IMPERATIVE SWAP BECOMES REACT'S STATE in the first render after it (any render: the board's deferred
  // write of the symbol, a live frame): the layers as shown, under a new `gen` (an overlay planned before it is the old front's
  // and is ignored). A symbol React still hands this widget from before the swap (`stale`: its handoff has not adopted the swapped
  // one yet) is no press: the widget shows what was swapped to.
  if (applied && (press.front !== applied.front || press.syms[applied.front] !== applied.sym)) setPress({ ...buf, gen: buf.gen + 1 })
  const pressSym = applied && applied.stale.includes(sym) ? applied.sym : sym
  const symPress = !!(eligible && pressSym && pressSym !== buf.syms[buf.front])
  // (lane C, PR 2.1) a TIMEFRAME press: the same symbol, another timeframe
  const tfMoved = tf != null && buf.tfs[buf.front] != null && String(tf) !== String(buf.tfs[buf.front])
  const tfPress = !!(eligible && sym && !symPress && tfMoved)
  // ⛔ the press state, written while rendering and nowhere else (see `withOverlay`). `x` is built from `buf`, the layers
  // as shown, so it takes in what the hidden layer was set to; every press moves `gen` (a later overlay planned under the
  // press before it is the previous front's, and is ignored)
  const setBufNow = (x) => { setPress({ ...x, gen: buf.gen + 1 }) }
  // ⚡⚡ (2027-01-01, `uct.press.dateSwap`: a jump to a date on a wide view drew the whole chart in Enter's own task, 60 ms and more)
  // A DATE PRESS: the widget's date became the very one that was typed (`draftRef`: the draft as COMMITTED, so never with an
  // empty date box, a step button, a pan or "Latest"). Shown by a swap when the hidden chart is proved to be that date, that
  // width and the store's candles; anything less is the jump as it was: nothing of the layers is written, only the reason logged.
  const draft = dateDraft && dateDraft !== anchor ? dateDraft : null
  const datePress = !!(eligible && anchor && !symPress && !tfMoved && !cutoff && !applied && draftRef.current === anchor && buf.syms[buf.front] != null)
  // (the swap written below renders this hook again at once, the date still the one typed: decided already, `to` is the front)
  if (datePress && !(pendingRef.current?.press === 'date' && pendingRef.current.to === buf.front)) {
    const f = buf.front
    const rev = _storeRev()
    const { d, report, s, view: viewSeenAs } = decide(buf.syms[f], buf, slotOk, settings, cutoff, anchor, null, { why: true, date: true })
    const now = _now()
    const t = timesRef.current
    const p = {
      d, sym: buf.syms[f], from: f, to: s, tf: report?.tf ?? String(buf.tfs[f]), bars: report?.bars?.length || 1, press: 'date',
      pend: s != null && hasPendingCurrent(handles[s]), fresh: false, view: d.flip ? null : viewSeenAs, ...clocks(t, s, now),
      proof: d.flip && report && rev != null ? { rep: report, rev, tok: _taskNow() } : null,
    }
    if (d.flip) {
      t.press = now
      pendingRef.current = p
      frontWasRef.current = null
      // the layer shown follows the widget (its own date IS the widget's now: no prop of it moves); the one hidden stays at the
      // date it drew until the next ticker takes it after the paint, so the press renders no chart at all
      const left = anchorShownRef.current ?? ANCHOR_PRESENT
      setBufNow({ ...buf, front: s, anchs: IDX.map((i) => (i === s ? null : left)) })
    } else dateRefusedRef.current = p
  }
  if (symPress || tfPress) {
    const f = buf.front
    // a symbol AND a timeframe change in one render (a template, the agent): the normal switch of both
    // (2026-12-18) a symbol press the key handler's probe already proved a flip, in this task, on what this render reads
    const carried = symPress && !tfMoved ? carriedFor(pressSym, buf, slotOk, settings, cutoff, anchor) : null
    if (carried) _proofStats.carried += 1
    const rev = _storeRev()
    const { d, report, s, view: viewSeen } = symPress && tfMoved ? { d: { flip: false, why: 'sym-and-tf' }, report: null, s: hiddenOf(buf)[0], view: null }
      : carried || decide(pressSym, buf, slotOk, settings, cutoff, anchor, tfPress ? String(tf) : null, { why: true })
    const now = _now()
    const t = timesRef.current
    pendingRef.current = {
      d, sym: pressSym, from: f, tf: report?.tf ?? (tfPress ? String(tf) : undefined), bars: report?.bars?.length || 1, press: tfPress ? 'tf' : 'sym',
      pend: s != null && hasPendingCurrent(handles[s]),
      // (2026-12-28) this press freshened the layer in its own task and is React-rendered all the same (`freshenLost`)
      fresh: symPress && freshenedNow(pressSym),
      view: d.flip ? null : viewSeen, ...clocks(t, s, now),
      // the bars proof the commit may take as it is (see the commit): a flip of the bars proof alone (not the history-whole
      // exemption of a short layer, `short`), the report it read, the store's revision and the task
      proof: d.flip && !d.short && report && rev != null ? { rep: report, rev, tok: _taskNow() } : null,
    }
    t.press = now
    if (d.flip) {
      frontWasRef.current = null
      setBufNow({ ...buf, front: s })
    } else {
      const syms = buf.syms.slice()
      const tfs = buf.tfs.slice()
      syms[f] = pressSym
      tfs[f] = tf
      // (frontWasRef) a symbol switch at the same code carries the front's timeframe and session: its last report's, or the
      // one an earlier switch still drawing carried
      const was = reportsRef.current[f]
      const code = String(tf)
      const carry = was ? { i: f, code: String(buf.tfs[f]), tf: was.tf, ext: !!was.ext, forced: !!was.forced } : frontWasRef.current
      frontWasRef.current = symPress && carry && carry.i === f && carry.code === code ? carry : null
      reportsRef.current[f] = null   // the front's next pass reports the new symbol / timeframe
      // (the hidden layer follows in the retarget the front's new timeframe schedules; its chart's report names its own
      // timeframe, so it cannot be flipped to at the old one meanwhile)
      setBufNow({ ...buf, syms, tfs, front: f })
    }
  }


  // (`uct.press.dateSwap`) the draft and the widget's date as committed; a date press that was no swap is counted here
  const dated = reportsBigMemory() ? anchor : null   // (elsewhere no date is ever typed ahead, and a jump runs nothing of this)
  useLayoutEffect(() => {
    draftRef.current = draft
    anchorShownRef.current = anchor || null
    const p = dateRefusedRef.current
    dateRefusedRef.current = null
    if (p) notePress(p)
  }, [draft, dated])   // eslint-disable-line react-hooks/exhaustive-deps -- `dated` is `anchor` where it is read

  // (2026-12-19) the imperative swap is React's own once the widget is handed its symbol, or a newer one (a later press)
  useLayoutEffect(() => {
    const ap = appliedRef.current
    if (ap && !ap.stale.includes(sym)) appliedRef.current = null
  }, [sym])

  // ── the commit: the handles follow `front` QUIETLY; a flip records its paint and carries the focus (F5) ──
  useLayoutEffect(() => {
    if (!eligible) return
    const f = buf.front
    for (const i of IDX) if (i !== f) handles[i].flip('hidden')
    const p = pendingRef.current
    // ⭐ (2026-12-02, the flip's key task) the layer a FLIP shows drew the store's bars (flipDecision's proof, by array or
    // by content): a re-render it has waiting runs after the paint, not in this commit (boardVisibility `showsCurrent`)
    // ⛔ (#3753 review, F1-b) ...proved AGAIN here, in the commit: the bars the shown layer's chart reported are still the
    // store's of now (the array, or by content: barsContentEqual's memo answers the press's own walk at once). Anything
    // else (the store moved between the press's decision and this commit): the catch-up runs now, as before.
    let proved = !!(p && p.d && p.d.flip)
    // (2026-12-18, ONE PROOF A PRESS) the render's proof stands when nothing it read can have moved: this task, the shown
    // layer's report the one it proved, the store at the revision it read. The same answer the walk below gives then:
    // `barsCurrentFor` held (a flip) or only `barsCurrentButTail` did (a tail flip, `tail`)
    const q = proved ? p.proof : null
    if (q && q.tok === _task && reportsRef.current[f] === q.rep && q.rev === _storeRev()) {
      proved = p.d.tail ? 'tail' : true
      _proofStats.commitCarried += 1
    } else if (proved) {
      try {
        const r = reportsRef.current[f]
        const now = r && r.bars ? barsNowFor(r) : null
        // (barsCurrentFor: the same rule as the decision, the newest rows covering the view included)
        const need = needRows(member, r?.tf)
        // ⚡ (2026-12-04) a TAIL flip (doubleBuffer barsCurrentButTail): proved current but the developing bar
        // ⚡ (2026-12-29) ...or a flip that stands on the picture (chart/samePicture), caught up after the paint as a tail's is
        proved = !!now && (barsCurrentFor(now, r.bars, need) ? true
          : p.d.tail && (barsCurrentButTail(now, r.bars, need) || (p.d.same === true && samePictureRefusal(r, now, need, viewSeen(member, r)) === null)) ? 'tail' : false)
      } catch { proved = false }
    }
    if (proved === true) proved = shownProof(handles[f], reportsRef.current[f], member)
    if (proved) handles[f].showsCurrent = proved
    try { handles[f].flip('visible') } finally { handles[f].showsCurrent = false }
    choices?.shown(f)
    if (!p) return
    pendingRef.current = null
    notePress(p)
    if (!p.d.flip) return
    noteSwapLines(reportsRef.current[f])
    if (handles[f].ownDrawn) { handles[f].ownDrawn = false; noteOwnDrawReady() }
    // (2026-12-29) was the layer this flip shows at rest? Read here: useLayerRest's own effect, later in this commit, takes
    // the mark off it
    let rested = false
    try { rested = !!layerEls?.()?.[f]?.hasAttribute(LAYER_REST_ATTR) } catch { /* a measurement only */ }
    recordPaint(p.sym, p.tf, p.bars, 'flip', member, false, rested)
    // ⚡ (2026-12-01, the 9-chart board's arrow press: `focus()` was 17 ms of every flip's key task, native, FORCED style and
    // layout of the whole board in the middle of the commit, which the commit's later layout effects then dirtied again for
    // the frame) THE FOCUS IS DECIDED HERE AND MOVED AFTER THE COMMIT, in a microtask of the same task: every DOM write of
    // the switch is in by then, so its style and layout are the ones the frame needs anyway (computed once), and no input
    // can be handled between the commit and the move (an input is another task). Decided here: the old front is still the
    // element that holds the focus (a hidden, inert layer can lose it at the next style update).
    let carry = false
    try {
      const els = layerEls ? layerEls() : []
      const was = els[p.from]
      // ⛔ the layer's OWN document: a popped-out desk's focus is not the main window's (boardLayer.js activeIn)
      const active = was ? was.ownerDocument.activeElement : null
      carry = !!(was && active && was.contains(active))
    } catch { /* focus is best effort */ }
    if (carry) {
      queueMicrotask(() => {
        // the layer is still the front (a later commit of the same task may have flipped again: that one carries it)
        if (bufRef.current.front !== f) return
        try { panes?.()?.[f]?.focus?.() } catch { /* focus is best effort */ }
      })
    }
  }, [eligible, buf, handles, member])   // eslint-disable-line react-hooks/exhaustive-deps -- panes / layerEls / IDX are read when it runs

  // ── (F1) the shadow mirrors the front's zoom, in idle time, debounced ──
  // `only`: one hidden layer (mirrorSoon), else every one. `restate` (the press's freshener): the frame is written even
  // when the layer reads as already there (doubleBuffer mirrorFrameFor `restate`: its pass has stated a frame of its own
  // that the library has not drawn yet)
  const mirrorNow = (only = null, restate = false) => {
        const b = bufRef.current
        const p = panes ? panes() : []
        const front = p[b.front]
        if (!front) return
        for (const i of IDX) {   // (plan 2.4) every hidden pane
          const shadow = p[i]
          if (i === b.front || !shadow || !b.syms[i] || (only != null && i !== only)) continue
          let frame = null
          // (review of #3008, F5) a hidden chart at ANOTHER timeframe never takes a replay view lock (its bars are the front
          // timeframe's, and a timeframe switch clears it)
          const fm = front.getDateMeta?.()
          const otherTf = String(b.tfs[i]) !== String(b.tfs[b.front])
          if (otherTf && fm && fm.replayLock) continue
          if (otherTf && fm && fm.frame && fm.frame.locked && fm.frame.lock) {
            // ⭐ (T1, 2026-11-29) ...and under the front's VIEW LOCK it is prepared as the timeframe switch would leave the
            // front: the lock kept as it is, the frame the pin of the front's width (doubleBuffer.tfMirrorFrameFor). Only
            // a pane on the front's own symbol (the habitual timeframe): any other is no timeframe press's frame.
            if (b.syms[i] !== b.syms[b.front]) continue
            try { frame = tfMirrorFrameFor(fm, shadow.getDateMeta?.(), { tf: b.tfs[i], fromTf: b.tfs[b.front] }) } catch { frame = null }
          } else {
            try { frame = mirrorFrameFor(fm, shadow.getDateMeta?.(), { tf: reportsRef.current[b.front]?.tf, restate }) } catch { frame = null }
          }
        // (N4) restoreView also writes the view lock under the pane's key, which both layers share
        // (`uct.charts.viewLock.<chartId>`): the frame carries the FRONT's locks, so the write stores the lock the front
        // holds; read again here, at the write, so a lock the member changed in between is never overwritten
          let fits = false
          try { fits = mirrorStillFits(frame, front.getDateMeta?.()) } catch { fits = false }
          if (frame && fits) { try { shadow.viewDo?.('restoreView', frame) } catch { /* a mirror is best effort */ } }
        }
  }
  mirrorNowRef.current = mirrorNow
  const scheduleMirror = () => {
    const m = mirrorRef.current
    if (m.timer) clearTimeout(m.timer)
    m.timer = setTimeout(() => {
      m.timer = 0
      if (m.idle) return
      m.idle = _ric(() => { m.idle = 0; mirrorNow() })
    }, MIRROR_DEBOUNCE_MS)
  }
  // ⭐ (2026-12-02, PR 4: 'view-short' with the hidden chart's view left at the OLDEST end of its rows, the press 580 and
  // 741 ms after the layer's report) A HIDDEN LAYER THAT REPORTED IS FRAMED IN THE NEXT TASK, not after the 120 ms debounce
  // and an idle callback (up to 1 s more): a pass can move its view (a history page joined in front of its rows), and a
  // press can arrive first. One layer, one `restoreView`; the front's own zooms and pans keep the debounced path, which
  // also runs after this one (a frame it finds in place is written again, as before).
  // (the rows a press of timeframe `tf` will ask of the shown layer, as the decision counts them)
  const needAt = (tf) => needRows(memberRef.current, tf)
  const mirrorSoon = (i) => {
    const m = mirrorRef.current
    if (!m.soon) m.soon = new Map()
    if (m.soon.has(i)) return
    // ⛔ (2026-12-02, the flipped press's key-to-content) in an INPUT-QUIET task, never in the one after a key: a
    // `restoreView` invalidates the hidden chart, which then redraws in the press's own frame
    m.soon.set(i, whenInputQuiet(() => {
      m.soon.delete(i)
      // (review of #3707) between the report and this task the layer can have become the front (a flip: mirrorNow never
      // frames the front) or been re-targeted (its report cleared at the issue: it is framed after its next report)
      const r = reportsRef.current[i]
      if (!r || i === bufRef.current.front) return
      mirrorNow(i)
      // ⭐ (review of #3707, F1) ...and the pair a press would compare is proved HERE, off the press: when the store's
      // array of now is already another array than the one this pass drew, the walk (at most BARS_EQUAL_MAX rows, well
      // under a millisecond) runs in this task and the press reads the memo
      try { const now = r.bars ? barsNowFor(r) : null; if (now && now !== r.bars && !barsContentEqual(now, r.bars)) samePictureRefusal(r, now, needAt(r.tf), viewSeen(memberRef.current, r)) } catch { /* the press walks it */ }
    }))
  }
  useEffect(() => () => {
    const m = mirrorRef.current
    if (m.timer) clearTimeout(m.timer)
    if (m.idle) _cic(m.idle)
    if (m.soon) { for (const c of m.soon.values()) c(); m.soon.clear() }
  }, [])

  // each layer's chart reports its passes here (LayerPaintContext), with the widget's settings at that commit
  const retargetKickRef = useRef(null)   // (plan 2.4) a hidden pane reported: the others take what is left
  /** The hold for a re-target of layer `i` to `tg`, issued under `b`: the issued row, whether the symbol moves, and the
   *  layer's report of the row it holds (its own, or the one an earlier hold kept). */
  const holdFor = (i, tg, b) => {
    const r = reportsRef.current[i]
    return { sym: tg.sym, tf: tg.tf, ...(tg.anch != null || heldDate(b, i) != null ? { anch: tg.anch ?? null, dated: true } : {}), symMoved: String(b.syms[i] || '').toUpperCase() !== String(tg.sym || '').toUpperCase(),
      was: r ? { report: r, at: timesRef.current.report[i] } : (issuedRef.current[i]?.was ?? null) }
  }
  const [reporters] = useState(() => IDX.map((i) => Object.assign((r) => {
    // ⛔⛔ (re-review of #3704) A RE-TARGET IS ISSUED AND PENDING FOR THIS LAYER: only a report of THAT row counts. The old
    // chart is still committed and still ticks; its late pass would write the old row's report back and make the layer
    // flippable to the old row while its component has already rendered the new one (the F1 hole, by another door).
    // The hold ends when the issued row is reported or the re-target commits; never by time, never by the plan's end.
    // (one copy of what it said, whichever it is kept as: a field left out of one of two is a press refused for nothing)
    const said = { sym: r.sym, tf: r.tf, ext: !!r.ext, forced: !!r.forced, bars: r.bars, rowsBack: r.rowsBack ?? null, drawingsFrom: r.drawingsFrom ?? null, labelRows: r.labelRows ?? null, heldRows: r.heldRows ?? null, panesStand: r.panesStand ?? null, prevDayStands: r.prevDayStands ?? null, prevDayLate: r.prevDayLate ?? null, cutoff: r.cutoff || null, shown: r.shown || null, anchor: r.anchor || null, settings: settingsRef.current }
    const iss = issuedRef.current[i]
    if (iss) {
      // (reviewer, Edge A) a chart reports its RESOLVED timeframe, which can differ from the code it was set to (an
      // economic series): when the re-target changed the SYMBOL, a report of the new symbol cannot be the old chart's
      const symOk = String(r.sym || '').toUpperCase() === String(iss.sym).toUpperCase()
      // (...and, to or from a date of the layer's own, at the date it was issued for: the old chart has the same symbol)
      const names = symOk && (iss.symMoved || String(r.tf) === String(iss.tf))
        && (!iss.dated || (r.anchor || null) === layerAnchorOf({ anchs: [iss.anch] }, 0, anchorRef.current))
      if (!names) {
        // the old chart's newest pass is kept: it is the layer's report again once the layer is rendered (below)
        iss.was = { report: said, at: _now() }
        return
      }
      issuedRef.current[i] = null
    }
    // ⛔ (2026-12-02, 4 of 72 timeframe presses refused with the layer set to the pressed row 1.5-2.7 s earlier and
    // carrying a report of the OLD row, no hold in force) A PASS OF THE ROW THE LAYER LEFT IS NOT THIS LAYER'S REPORT. The
    // old chart's split pass can straddle the re-target's commit and report afterwards: stored, it replaced the new
    // row's own report (the layer then refuses until its chart happens to pass again) or stood in for it (the lane took
    // the layer for reported). Hidden layers only; a layer set back to that row takes its report again.
    if (i !== bufRef.current.front && reportOfLeftRow(r, leftRowRef.current[i], bufRef.current, i, anchorRef.current)) return
    reportsRef.current[i] = said
    timesRef.current.report[i] = _now()
    // ⭐ (2026-12-29, `uct.press.ownDraw`: pressBoard) a hidden layer a list row aimed drew, in this very task: the frame it
    // makes is the row's own preparation, not a late page; and was this the answer's re-render that rule let through?
    if (i !== bufRef.current.front) {
      if (_now() < handles[i].rowAimUntil) noteRowDrawn(bufRef.current.syms[bufRef.current.front])
      if (handles[i].ownLet) { handles[i].ownLet = false; handles[i].ownDrawn = true }
    }
    if (frontWasRef.current?.i === i) frontWasRef.current = null   // (the layer's own report answers from here)
    // (lane C) its first pass of the row is drawn: later updates go back to idle time
    // ⛔ (review of #3727) ...OF THE ROW THE LAYER IS SET TO. A split pass of the OLD row that straddles the re-target's
    // commit (the new row cold: no newer pass cancelled it) reports the old symbol after the hold ended; ending the
    // window on it sent the new row's first pass to idle time, the very wait the window exists to remove.
    // ...at the widget's date
    if (reportNamesRow(r, bufRef.current, i, anchorRef.current)) {
      handles[i].promptUntil = 0
      const st = stageRef.current[i]
      if (st && i !== bufRef.current.front && String(r.sym || '').toUpperCase() === String(st.rec.sym).toUpperCase()) { st.rec.toReport = Math.round(_now() - st.at); stageRef.current[i] = null }
    }
    // the re-target that holds the lane is done once ITS layers report ITS rows (a pass of the row a layer held before is
    // not). (P1) one re-target can move more than one hidden layer: the lane is held until every one of them reported.
    const want = retargetWantRef.current
    if (want) {
      const left = want.filter((w) => !(w.s === i && String(r.sym || '').toUpperCase() === String(w.sym).toUpperCase()
        && (w.tf == null || String(r.tf) === String(w.tf)) && (r.anchor || null) === layerAnchorOf({ anchs: [w.anch] }, 0, anchorRef.current)))
      if (left.length !== want.length) {
        retargetWantRef.current = left.length ? left : null
        if (!left.length) retargetSettled(owner)
      }
    }
    // (review of #2930, LOW-2) the mount's retarget waits for the FRONT's first pass: the shadow does not compete with
    // the board's first paint, and is still set long before the first press
    if (i === bufRef.current.front && waitFrontRef.current) { const w = waitFrontRef.current; waitFrontRef.current = null; w() }
    // ⚡ (2026-12-03, the owner's 30m chart under a view lock: pressed timeframes refused 'view-frame') A LAYER PREPARED FOR
    // A PRESSED TIMEFRAME BUTTON (prepareTf) is framed in the NEXT task, not once the page is input-quiet: the press itself
    // is input, so the quiet frame came after the click it was prepared for. The press's hold is the window for it.
    if (i !== bufRef.current.front) {
      const ti = tfIntentRef.current
      // ⚡ (2026-12-04, flipReady.js FLIP_WAIT_MS) A HANDOFF HOLDS A ROW FOR THIS REPORT: the layer is framed and the
      // handoff told in the NEXT task (the report is made inside the chart's pass, before the pass frames it), never once
      // the page is input-quiet: the press it holds is the last input. The handoff releases the row; the press decides.
      if (flipAwaited(memberRef.current)) {
        clearTimeout(flipWakeRef.current)
        flipWakeRef.current = setTimeout(() => {
          flipWakeRef.current = 0
          if (i !== bufRef.current.front && reportsRef.current[i]) mirrorNow(i)
          noteFlipReport(memberRef.current)
        }, 0)
      } else if (ti && _now() - ti.at <= TF_INTENT_MS && String(r.sym || '').toUpperCase() === String(ti.sym).toUpperCase() && String(r.tf) === String(ti.tf)) setTimeout(() => { if (i !== bufRef.current.front && reportsRef.current[i]) mirrorNow(i) }, 0)
      else mirrorSoon(i)
      scheduleMirror()
    }
  }, {
    // (2027-01-02, `uct.press.handScale`) the chart says that the view it KEEPS changed (StockChart persistViewLock: a dragged price scale, a
    // double click on it, a reset): only the front's counts, as of a zoom (`viewChanged`)
    viewKept: () => { if (i === bufRef.current.front && pressHandScaleOn()) scheduleMirror() },
  })))
  // each layer's view changed (its time range moved: a zoom, a pan, a range): the front's moves the shadow's
  const [viewChanged] = useState(() => (i) => { if (i === bufRef.current.front) scheduleMirror() })
  // (review of #2932) the pane shown NOW takes the focus: ChartPane's refocus after a typed Enter calls this when its own
  // pane is the inert old front (the Enter FLIPPED), so the keys go on reaching the chart (chart/layerPaint.js)
  const panesRef = useRef(panes)
  panesRef.current = panes
  const [focusFront] = useState(() => () => {
    try { panesRef.current?.()?.[bufRef.current.front]?.focus?.() } catch { /* a pane mid-unmount: nothing to focus */ }
  })

  // ── the retarget: after the front's symbol changed (or the list publishes), the hidden pane takes the next row ──
  // ⭐ (2026-11-27, the live dry run: 1 s presses found the hidden pane not on the row ahead yet) RIGHT AFTER THE FRAME,
  // not in idle time: a page busy with streams and history landing gave `requestIdleCallback` no idle period for most of
  // a second. The retarget is a transition (React yields to any press), scheduled after the paint of the frame that
  // showed the press (utils/afterPaint); at mount after the FRONT chart's first pass (review of #2930, LOW-2), so the
  // FIRST press finds it too. ONE pending schedule at a time (LOW-1): a live-sorted list republishes its neighbours often.
  const frontSym = buf.syms[buf.front]
  const frontTf = buf.tfs[buf.front]
  const tfBarRef = useRef(tfBar)
  tfBarRef.current = tfBar
  // ⚡ (2026-12-03, the owner's board: a list-linked chart's timeframe press was a full redraw, 45-60 ms) A MOUSE PRESS ON A
  // TIMEFRAME BUTTON NAMES ITS TIMEFRAME (`prepareTf`, ChartTfBar's pointerdown): the hidden layer takes the front's own
  // symbol at it, in the press's task, ahead of the row ahead, and the click that follows flips. { sym, tf, at } or null.
  const tfIntentRef = useRef(null)
  const tfIntentRunRef = useRef(null)
  useEffect(() => {
    if (!eligible || !slotOk || !frontSym) return undefined
    let alive = true
    // ⛔ (2026-12-13, pressBoard PRESS_RENDER_MAX_CHARTS) this chart is one a press on a row of its list pre-renders
    // (the typed door below re-targets it in the press's task): counted while it holds its shadow on a shown board
    // (its `mark`: a press on a staged board's row aims this chart's hidden layer again, as a republished name would; only a
    // layer that holds the row: an unprepared one aimed would draw its old row's changes between the press and the click)
    const offPress = registerPressChart(() => (alive && heldRef.current && handles[bufRef.current.front]?.state === 'visible' ? frontSym : null),
      (s) => {
        if (!alive) return
        const b = bufRef.current
        if (hiddenOf(b).some((i) => b.syms[i] != null && String(b.syms[i]).toUpperCase() === s)) markPressTarget()
      })
    let pending = null
    let typedTimer = 0  // the re-plan at the expiry of the typed name the last plan was made under (one per widget)
    let starve = null   // the cancel of the starved re-target's plain commit (RETARGET_STARVE_MS), one per widget
    // (returns true when it issued a re-target: it then holds the page's re-target lane until its layer reports)
    const run = (urgent = false) => {
      if (!alive) return false
      const b = bufRef.current
      const base = pressRef.current   // the press this re-target is planned under (overlayWrite)
      const f = b.syms[b.front]
      const ftf = b.tfs[b.front]
      // (lane C, PR 2.1) the row ahead at the front's timeframe, or (no list) the front's symbol at its habitual next one
      // (review of #3008, F4) never in change-date mode: a timeframe press there never flips ('tf-replay')
      const habit = ftf != null && !cutoffRef.current ? habitualTfs(String(ftf), { k: 1, available: Array.isArray(tfBarRef.current) ? tfBarRef.current : null }) : []
      // a typed name (the search's top candidate) leads: the row ahead is the one the member is typing
      const typedSym = typedNextFor(f)
      const typedAt = typedSym ? typedNextAt(f) : null
      // ⭐ (2026-12-02) A TYPED NAME EXPIRES WITH NOTHING TO TELL: the plan made under it would stand until the next press or
      // publish. One re-plan at its expiry (one timer per widget: re-armed by each plan made under a standing name, cleared
      // by a plan made under none and by the effect's cleanup). The re-plan reads no name: the list's row.
      clearTimeout(typedTimer); typedTimer = 0
      if (typedAt != null) typedTimer = setTimeout(() => { typedTimer = 0; if (alive) schedule() }, Math.max(0, typedAt + TYPED_NEXT_MS - Date.now()) + TYPED_EXPIRY_PAD_MS)
      const ti = tfIntentRef.current
      const namedTf = ti && ti.sym === f && ftf != null && String(ti.tf) !== String(ftf) && _now() - ti.at <= TF_INTENT_MS && !cutoffRef.current ? String(ti.tf) : null
      // (2027-01-01) a whole date stands in the date box, its candles on the page: the front's own row at it, until the date is gone
      // to or the box is left. A name told after it was typed (a row under the mouse) leads, as the newer wish.
      const dd = draftRef.current
      const dated = dd && ftf != null && !cutoffRef.current && !(typedAt != null && typedAt > draftAtRef.current) ? { sym: f, tf: ftf, anch: dd } : null
      const full = namedTf ? [{ sym: f, tf: namedTf }] : dated ? [dated] : shadowTargetsFor(f, ftf, habit)
      // (review of #3744) the layer HOLDING the target is hot: its feed keeps the short gap (boardVisibility `vis.hot`)
      markHot(handles, b, full)
      // (review of #3008, F4) under a replay cutoff a hidden pane still on the front's own symbol (a habitual timeframe
      // loaded before change-date mode) is dropped: it can never be flipped to there
      if (cutoffRef.current) {
        const own = hiddenOf(b).filter((i) => b.syms[i] != null && b.syms[i] === f)
        if (own.length) {
          for (const i of own) reportsRef.current[i] = null
          startTransition(() => setOvl(overlayWrite(base, (x) => {
            if (x.front !== b.front) return x
            return { ...x, syms: x.syms.map((v, i) => (own.includes(i) && v === f ? null : v)) }
          })))
        }
      }
      // (review of #3713, F1) the urgent re-target moves the layer to THE TYPED SYMBOL and to nothing else
      const targets = urgent ? full.filter((tg) => tg === dated || (typedSym && tg.sym === typedSym) || (namedTf && tg.sym === f && String(tg.tf) === namedTf)) : full
      if (!targets.length) return false
      const plan = planRetarget(b, targets)
      if (!plan.length) return false
      // (a new re-target supersedes the last one's starve watch: it is planned on the state that one left)
      if (starve) { starve(); starve = null }
      // (RETARGET_STARVE_MS) how this re-target commits: the typed name's and a starved page's as a plain update
      const plain = urgent || retargetCommitsPlain()
      // (2027-01-02) does this target prepare a SYMBOL press: another symbol at the front's own timeframe? That press keeps the front's view,
      // whatever timeframe the chart held before (StockChart `_tfPin`). The aim marks below do not say it of every name: one that is never
      // decided (MS, GOOG) and one that a pause in the typing aimed carry none.
      const symAim = (tg) => tg.sym !== f && ftf != null && String(tg.tf) === String(ftf)
      const holds = []
      for (const [i, tg] of plan) {
        // ⛔⛔ (review of #3704, F1) THE LAYER'S REPORT GOES WHEN THE RE-TARGET IS ISSUED, never later. The report proves
        // what the canvas drew, not what the chart COMPONENT holds: the re-target is a transition, and React renders the
        // layer's chart with the NEW symbol before it commits (a render it may discard). StockChart and ChartPane write
        // refs while rendering (the live symbol, the tick handler, the drawings' symbol), and those survive a discarded
        // render. A press flipping to this layer as its OLD row would show the old row's candles while ticks, the
        // crosshair and drawings used the new row's refs. From here the layer is flippable to nothing until its chart
        // reports again.
        issuedRef.current[i] = holdFor(i, tg, b)
        holds.push([i, issuedRef.current[i]])
        reportsRef.current[i] = null
        timesRef.current.report[i] = null   // (its `set` time is stamped when the retarget COMMITS: LOW-4, below)
        timesRef.current.ask[i] = _now()
        // (the rig) this re-target's own stage clocks: issued -> committed -> reported (doubleBufferStats().retargetLog)
        stageRef.current[i] = { rec: noteRetargetIssued({ sym: tg.sym, tf: tg.tf, mode: urgent ? 'urgent' : plain ? 'plain' : 'transition',
          sinceSched: timesRef.current.sched != null ? Math.round(_now() - timesRef.current.sched) : null }), at: _now() }
        // (lane C) the layer's FIRST pass of its new row is rendered in its own task, not left for idle time
        handles[i].promptUntil = _now() + RETARGET_PROMPT_MS
        handles[i].symAim = symAim(tg)
        handles[i].ownLet = false; handles[i].ownDrawn = false   // (another row: pressBoard `uct.press.ownDraw`)
        handles[i].hot = hotTarget(full, tg)
      }
      retargetWantRef.current = plan.map(([i, tg]) => ({ s: i, sym: tg.sym, tf: tg.tf, anch: tg.anch ?? null }))
      noteRetarget()
      const set = () => setOvl(overlayWrite(base, (x) => {
        // the plan is made again on the state the write lands on (idempotent: a second run of this updater finds the hold
        // it wrote and leaves it)
        // ⛔ (review of #3711, L1) ...but a hold found there that is HEALING (its layer's nonce render is on its way) is
        // this re-target's from here on: the nonce commit must not end it while this transition may render the layer with
        // the issued row (it ends, as any hold, on the issued row's report or this re-target's commit)
        const p2 = x.front !== b.front ? [] : planRetarget(x, targets)
        for (const [j, tg] of p2) {
          if (plan.some(([i]) => i === j)) continue
          if (takeHold(issuedRef.current, j, tg, () => holdFor(j, tg, x))) { reportsRef.current[j] = null; timesRef.current.report[j] = null; handles[j].symAim = symAim(tg) }
        }
        if (!p2.length) return x
        const syms = x.syms.slice()
        const tfs = x.tfs.slice()
        const anchs = x.syms.map((_, i) => heldDate(x, i))
        for (const [i, tg] of p2) { syms[i] = tg.sym; tfs[i] = tg.tf; anchs[i] = tg.anch ?? null }
        return { ...x, syms, tfs, anchs }
      }))
      // ⭐ (lane C, typed Enter: 'shadow-other-row' was most refusals with the data already in memory) a TYPED next symbol
      // retargets URGENTLY: not a transition the next keystroke's render abandons, not after another frame. The same
      // candidate published again holds already (no restart); only a new candidate moves the layer.
      // ⛔ (review of #3719, L2) the urgent write is no transition, and its updater may move NOTHING (the state it lands on
      // already differs): then neither `buf` nor `retPending` changes, and the hold issued above would wait for the next
      // press to be healed. The kick makes the heal effect look again in this same render batch.
      const commitPlain = () => { set(); setHealKick((k) => k + 1) }
      if (plain) commitPlain()
      else {
        startRet(set)
        // ⭐⭐ (RETARGET_STARVE_MS) a transition still uncommitted then is committed as a plain update, once input is quiet,
        // and counted in the page's starve rate (plain from the start only while it starves repeatedly). "Uncommitted": a layer still holds THIS re-target's own
        // hold object (its commit, or its row's report, takes it away; a press re-plans and drops this watch) and the
        // COMMITTED layers (prevSymsRef / prevTfsRef, written in the commit) do not hold its row: a hold left on a row the
        // layer already shows is the heal's (below), not a starved transition.
        const starving = () => alive && holds.some(([i, h]) => issuedRef.current[i] === h
          && !(prevSymsRef.current[i] === h.sym && String(prevTfsRef.current[i]) === String(h.tf) && heldDate({ anchs: prevAnchsRef.current }, i) === (h.anch ?? null)))
        let quiet = null
        const timer = setTimeout(() => {
          if (!starving()) return
          noteRetargetStarved()   // (doubleBuffer -> boardVisibility: one more starve in the page's rolling window)
          for (const [i] of holds) { const st = stageRef.current[i]; if (st) st.rec.starved = true }
          quiet = whenInputQuiet(() => { quiet = null; if (starving()) commitPlain() })
        }, RETARGET_STARVE_MS)
        starve = () => { clearTimeout(timer); if (quiet) quiet() }
      }
      return true
    }
    // ⭐ (2026-11-28) through the page's re-target lane: two widgets of a group never re-target in the same task
    const schedule = () => {
      if (!alive) return
      if (pending) pending()
      else timesRef.current.sched = _now()   // (a re-schedule while one waits keeps the first one's clock)
      // ⭐ (2026-11-29) ...and once the page is input-quiet (boardVisibility.whenInputQuiet): the hidden layer's first pass of
      // the row ahead is one long task, never started in front of a press made 60-220 ms after this one
      let quiet = null
      const painted = afterPaint(() => {
        quiet = whenInputQuiet(() => { pending = null; requestRetarget(owner, run) }, { sync: true })
      })
      pending = () => { painted(); if (quiet) quiet() }
    }
    retargetKickRef.current = schedule
    // ⚡ (2026-12-04, the owner's board: a click's 5m layer refused 'stale', the server's answer having re-stated middle
    // rows of the copy it drew while the catch-up waited for input quiet behind the press) THE HIDDEN LAYERS A PRESS, A
    // RESTING MOUSE OR A TYPED NAME JUST AIMED ARE ITS TARGET for PRESS_TARGET_MS: their store changes are applied at once
    // (boardVisibility `pressUntil`), so the click or the Enter finds them current. Only these, only that long: every other
    // hidden layer keeps the input-quiet rule.
    const markPressTarget = () => { const until = _now() + PRESS_TARGET_MS; for (const i of hiddenOf(bufRef.current)) handles[i].pressUntil = until }
    // ⭐ (2026-12-17, the slow-PC typed sweeps) A DECIDED TYPED NAME's layers (typedLocal typedDecided: nothing the member can still
    // type makes another ticker of the text) draw a store change at once ON A BUSY PAGE TOO (boardVisibility `typedAimUntil`):
    // the only press left is Enter, and it flips onto exactly this draw. A busy page held it for input quiet, past Enter.
    const markTypedAim = () => { const until = _now() + PRESS_TARGET_MS; for (const i of hiddenOf(bufRef.current)) handles[i].typedAimUntil = until }
    // ⭐ (2026-12-18, the slow-PC rig: a row named by a resting mouse reported 217 ms p50 after its re-target, 144 ms of that between
    // the layer's first pass and its report, while the click came 90-300 ms after the name) A ROW'S LAYERS (`rowAimUntil`) DRAW
    // THEIR PASS UNSPLIT (StockChart `_split`): the split's later series and the report each waited in its own posted-message task
    // behind the page's frames and timers, and the press that follows the name is the click on exactly this layer.
    const markRowAim = () => { const until = _now() + PRESS_TARGET_MS; for (const i of hiddenOf(bufRef.current)) handles[i].rowAimUntil = until }
    // (2026-12-03) a pressed timeframe button: at once, in the press's task (as a typed name), once the front has reported
    let tfIntentTimer = 0
    tfIntentRunRef.current = () => {
      clearTimeout(tfIntentTimer)
      tfIntentTimer = setTimeout(() => { tfIntentTimer = 0; if (alive) schedule() }, TF_INTENT_MS + TYPED_EXPIRY_PAD_MS)
      if (!firstRetargetRef.current || !reportsRef.current[bufRef.current.front]) return
      if (pending) pending()
      pending = null
      if (!run(true)) schedule()
      markPressTarget()
    }
    // (`uct.press.dateSwap`) the date typed: drawn as a decided typed name's row is (unsplit, its store changes at once): the only
    // press left is Enter, and it swaps onto exactly this draw
    dateRunRef.current = () => {
      if (!firstRetargetRef.current || !reportsRef.current[bufRef.current.front]) { schedule(); return }
      if (pending) pending()
      pending = null
      markTypedAim()
      if (!run(true)) schedule()
      markPressTarget()
    }
    if (!firstRetargetRef.current && !reportsRef.current[bufRef.current.front]) waitFrontRef.current = schedule
    else schedule()
    firstRetargetRef.current = true
    // the typed door's urgent re-target (a typed name, a row named on a small board): at once, in the caller's task
    const typedNow = () => {
      if (pending) pending()
      pending = null
      if (!run(true)) schedule()
      markPressTarget()
    }
    // ⭐⭐ (2026-12-13, pressBoard: the staged preparation) the rank of this chart's step: the chart holding the focus, then a
    // shown one, the biggest first (lower first)
    const prepRank = () => {
      const f = bufRef.current.front
      let tier = handles[f]?.state === 'visible' ? 1 : 2
      let area = 0
      try {
        const el = layerElsRef.current?.()?.[f]
        const a = el?.ownerDocument?.activeElement
        if (el && a && a !== el.ownerDocument.body && el.contains(a)) tier = 0
        const r = el?.getBoundingClientRect?.()
        area = r ? Math.max(0, Math.min(1e8, (r.width || 0) * (r.height || 0))) : 0
      } catch { /* the tier alone */ }
      return tier * 1e9 - area
    }
    const offScan = subscribeScanNeighbors((c) => {
      if (c !== String(frontSym).toUpperCase()) return
      // a typed next symbol (publishTypedNext, each keystroke's top candidate): at once, in this task (outside the lane:
      // one layer, the press the member is typing); a list's rows: after the frame, through the lane, as before
      const typed = typedNextFor(c)
      if (typed && firstRetargetRef.current && reportsRef.current[bufRef.current.front]) {
        if (typedNextDecided(c)) markTypedAim()
        if (typedNextFromRow(c)) markRowAim()
        // ⭐⭐ (2026-12-13, the normal-PC sweep: one row named on a linked board of 4-8 charts re-targeted every chart's hidden
        // layer in ONE task, 85-439 ms) A ROW STAGED FOR A BIG BOARD (pressBoard stageRowPrep) IS QUEUED, not drawn here: the
        // queue runs this chart's urgent re-target in a task of its own (rendered there: flushSync), one chart per task
        if (stagedRowFor(c) === typed && enqueueRowPrep(owner, c, () => { if (alive) flushSync(typedNow) }, prepRank)) return
        dropRowPrep(owner)
        // ⚡ (2026-12-17, the slow-PC typed sweeps: a decided name's re-target waited 20-70 ms for React's scheduler after it was
        // issued, behind whatever the page had queued, and its layer then drew p50 15 ms before Enter) A DECIDED NAME's
        // re-target is RENDERED HERE, at once (flushSync), as the big board's queue renders its own: the only press left is
        // Enter, and it flips onto this draw. In a microtask of this task: a name told from inside React's own work (a
        // keystroke's effect that found the copy in the device's cache) is rendered right after that work, never nested in it.
        if (typedNextDecided(c)) { queueMicrotask(() => { if (alive && typedNextFor(c) === typed) flushSync(typedNow) }) }
        else typedNow()
      } else { dropRowPrep(owner); schedule() }
    })
    return () => {
      alive = false; offPress(); dropRowPrep(owner); clearTimeout(typedTimer); typedTimer = 0; starve?.(); starve = null; clearTimeout(tfIntentTimer); tfIntentRunRef.current = null; dateRunRef.current = null; if (pending) pending(); pending = null; waitFrontRef.current = null; retargetKickRef.current = null; offScan()
      // ⛔⛔ (lead ruling 2026-12-02) THE HOLDS OUTLIVE THE RE-TARGET THAT ISSUED THEM. A press re-plans, and the re-target
      // it abandons never commits: its layer keeps the old row, its props never change, so its chart never re-renders,
      // yet React may already have rendered it with the issued row (refs written while rendering). Such a layer reports
      // nothing and flips to nothing ('shadow-abandoned') until it is re-targeted and that re-target commits.
      for (const h of issuedRef.current) if (h) h.abandoned = true
      retargetWantRef.current = null; cancelRetarget(owner)
    }
  }, [eligible, slotOk, frontSym, frontTf, cutoff, owner])   // (F4) entering or leaving change-date mode retargets

  // (2027-01-01, `uct.press.dateSwap`) THE DATE TYPED IS DRAWN ON THE HIDDEN CHART, in a task of its own (the widget named it after the
  // keystroke's paint); the draft gone (Enter, a blur, Escape, another text), the layer goes back to the next ticker as after any
  // press. Nothing here runs while the date box is empty.
  const hadDraftRef = useRef(false)
  useEffect(() => {
    if (!draft) {
      if (hadDraftRef.current) { hadDraftRef.current = false; retargetKickRef.current?.() }
      return undefined
    }
    hadDraftRef.current = true
    draftAtRef.current = Date.now()
    const t = setTimeout(() => flushSync(() => { dateRunRef.current?.() }), 0)
    return () => clearTimeout(t)
  }, [draft])

  // (review of #2930, LOW-4) a layer's `set` time is when its new row COMMITS (the retarget's transition), not when the
  // retarget asked for it
  const leftRowRef = useRef([])   // per hidden layer: the row its last committed re-target left
  const prevSymsRef = useRef(buf.syms)
  const prevTfsRef = useRef(buf.tfs)
  const prevAnchsRef = useRef(buf.anchs)
  const prevFrontRef = useRef(buf.front)
  useLayoutEffect(() => {
    const was = prevSymsRef.current
    prevSymsRef.current = buf.syms
    const wasTfs = prevTfsRef.current
    prevTfsRef.current = buf.tfs
    const wasAnchs = prevAnchsRef.current
    prevAnchsRef.current = buf.anchs
    const wasFront = prevFrontRef.current
    prevFrontRef.current = buf.front
    for (const i of IDX) {
      // (a date of the layer's own given or taken is a re-target too; not the one a date press leaves the chart it hides at: that
      // chart stays as it was drawn)
      const moved = buf.syms[i] !== was[i] || buf.tfs[i] !== wasTfs[i] || (i !== wasFront && heldDate(buf, i) !== heldDate({ anchs: wasAnchs }, i))
      if (i !== buf.front && buf.syms[i] != null && moved) {
        timesRef.current.set[i] = _now()
        const st = stageRef.current[i]
        if (st && st.rec.toSet == null && st.rec.sym === buf.syms[i]) st.rec.toSet = Math.round(_now() - st.at)
      }
      // the re-target COMMITTED (or the layer is the front): from here the flip rule's own row checks refuse a late pass
      // of the old row ('sym' / 'tf' / 'session'), and the layer's chart reports the row it is set to
      if (moved || i === buf.front) issuedRef.current[i] = null
      // ⛔ (2026-12-02) ...AND A REPORT THAT IS NOT OF THE ROW IT IS NOW SET TO GOES WITH THE COMMIT. The issue cleared the
      // layer's report, but a hold that ended in between (the nonce heal, on a re-target that looked abandoned) gives the
      // layer its old row's report back, and this commit of the same re-target skipped the clear. The row it left is
      // remembered (the reporter drops that row's late passes), and the layer's prompt window starts again HERE: the
      // commit can come seconds after the issue, and the new row's first pass is drawn after the commit.
      if (moved && i !== buf.front) {
        leftRowRef.current[i] = was[i] != null ? { sym: was[i], tf: wasTfs[i] } : null
        if (buf.syms[i] != null) {
          const rep = reportsRef.current[i]
          // (Edge A, as the hold's own test) when the SYMBOL moved, a report of the new symbol is the new chart's whatever
          // timeframe it resolved (an economic series): the flip rule answers for the timeframe
          const symMoved = String(was[i] || '').toUpperCase() !== String(buf.syms[i]).toUpperCase()
          if (rep && !reportNamesRow(rep, buf, i, anchorRef.current, symMoved)) { reportsRef.current[i] = null; timesRef.current.report[i] = null }
          if (!reportsRef.current[i]) handles[i].promptUntil = _now() + RETARGET_PROMPT_MS
        }
      }
    }
  }, [buf])   // eslint-disable-line react-hooks/exhaustive-deps -- IDX is fixed for the widget's life

  // ⭐ (2026-12-02) THE HELD LAYER IS RENDERED AGAIN. No re-target transition is pending, yet a layer is still held on a
  // row it is not committed to: its re-target was abandoned (a press re-planned) or landed on another layer. Its chart
  // may have rendered the issued row and will not render again by itself (its props did not change). Its nonce moves,
  // in a transition; the commit of that render ends the hold (the layout effect below).
  // ⛔ (review of #3711, L2) NEVER IN FRONT OF A PRESS: the render it asks for is one whole chart body (one fiber, not
  // interruptible), and the abandoning press is usually followed by another 60-220 ms later. Asked after the paint and
  // once the page is input-quiet (boardVisibility.whenInputQuiet), exactly as a re-target is (`schedule`); a press
  // meanwhile changes `buf`, which drops the wait and asks again under the new press.
  useEffect(() => {
    if (retPending || !eligible) return undefined
    const stuckNow = () => { const b = bufRef.current; return IDX.filter((i) => { const h = issuedRef.current[i]; return h && !h.healing && i !== b.front && b.syms[i] != null }) }
    if (!stuckNow().length) return undefined
    // ⛔ (review of #3711, hardening) ONLY THE HOLDS THAT WERE STUCK WHEN THIS EFFECT ARMED ARE HEALED, by identity: a
    // re-target issued by run() while this waits puts a NEW hold object on its layer, and that hold is the re-target's
    // own (its commit ends it); marking it `healing` would let a nonce render end a hold a live re-target owns.
    // (takeHold keeps the same object for the same row, and counts the re-issue: `issues`)
    const armed = issuedRef.current.map((h) => (h ? { h, issues: h.issues || 0 } : null))
    let quiet = null
    const painted = afterPaint(() => {
      quiet = whenInputQuiet(() => {
        const stuck = stuckNow().filter((i) => armed[i] && issuedRef.current[i] === armed[i].h && (armed[i].h.issues || 0) === armed[i].issues)
        if (!stuck.length) return
        for (const i of stuck) issuedRef.current[i].healing = true
        startRet(() => setNonces((n) => n.map((v, i) => (stuck.includes(i) ? v + 1 : v))))
      }, { sync: true })
    })
    return () => { painted(); if (quiet) quiet() }
  }, [retPending, buf, eligible, healKick])   // eslint-disable-line react-hooks/exhaustive-deps -- IDX is fixed for the widget's life
  const prevNoncesRef = useRef(nonces)
  useLayoutEffect(() => {
    const was = prevNoncesRef.current
    prevNoncesRef.current = nonces
    let freed = false
    for (const i of IDX) {
      if (nonces[i] === was[i]) continue
      const h = issuedRef.current[i]
      if (!h || !h.healing) continue   // re-targeted since: that re-target's own hold stands
      // this commit rendered layer i's chart with the row the layer is committed to: its refs name that row again
      issuedRef.current[i] = null
      freed = true
      const w = h.was
      // its canvas never left that row: the newest pass it reported there is its report again (the flip rule still
      // checks those bars against the store's of now, and the view)
      // (review of #3722) ...and at the widget's date
      if (w && !reportsRef.current[i] && reportNamesRow(w.report, buf, i, anchorRef.current)) { reportsRef.current[i] = w.report; timesRef.current.report[i] = w.at }
    }
    if (freed) { scheduleMirror(); retargetKickRef.current?.() }   // (reviewer, d) the passes dropped meanwhile skipped both
  }, [nonces])   // eslint-disable-line react-hooks/exhaustive-deps -- reads the commit's own buf

  // (2026-12-03) `prepareTf(code)`: a mouse press on a timeframe button of THIS widget (ChartTfBar `onTfIntent`)
  // ⚡ (2026-12-04, the owner's board: the press's own task drew the hidden layer, Event Timing counts the press) the
  // preparation runs in a task of its own right after the press (see prepareTf)
  const tfPrepCancelRef = useRef(null)
  useEffect(() => () => { tfPrepCancelRef.current?.() }, [])
  const [prepareTf] = useState(() => (code) => {
    const b = bufRef.current
    const f = b.syms[b.front]
    if (!f || code == null || String(code) === String(b.tfs[b.front])) return
    // ⛔ (2026-12-03, the owner's PC: the press's retarget rendered ~100 ms inside the pointerdown) NOT WHERE THE FLIP IS
    // REFUSED BY DESIGN: a replay or a date, or a front under a view lock with either timeframe outside the proved intraday
    // pairs (doubleBuffer.lockedFlipPair; tfViewParity -> 'view-dwm'). There the preparation only delayed the click.
    if (cutoffRef.current || anchorRef.current) return
    let fm = null
    try { const p = panesNowRef.current ? panesNowRef.current() : []; fm = p[b.front]?.getDateMeta?.() || null } catch { fm = null }
    if (fm && fm.frame && fm.frame.locked && fm.frame.lock && !lockedFlipPair({ tf: code, fromTf: b.tfs[b.front] })) return
    // ⛔ (2026-12-13, boardVisibility PRESS_RENDER_BUDGET_MS) nor on a page whose press draws run past the release: the click
    // is the normal timeframe switch at once, never one that waits behind this draw
    tfPrepCancelRef.current?.()
    tfPrepCancelRef.current = null
    // (2026-12-13, pressBoard) ...nor right after a long frame (one chart: the board's size does not count here)
    if (!pressPreRenderFits() || !pressPreRenderAllowed()) return
    tfIntentRef.current = { sym: f, tf: String(code), at: _now() }
    // ⚡ (2026-12-04) NOT IN THE PRESS'S TASK: the urgent re-target draws the layer where it runs, and a draw inside the
    // pointerdown held every paint until it finished (Event Timing counts the press). Its own task, right after: the draw is
    // done well before the release (a click that came first finds the intent spent: the run re-plans as the front stands).
    // ⚡ (2026-12-04, production, the test account's board, trusted presses: a zero timer ran BEFORE the press's frame, so
    // the pointerdown of an unprepared pick still painted 64-72 ms later) AFTER THE PRESS'S PAINT (utils/afterPaint: the
    // frame, then a task of its own; at once on a hidden page, 250 ms at most with no frame). The release (~100 ms after
    // the press) still finds the layer drawn, or waits out the rest of its draw and flips.
    // (review of #3842) the urgent re-target rendered in that task (flushSync), never left at a timer's default priority
    // (timed: the budget's sample)
    tfPrepCancelRef.current = afterPaint(() => { tfPrepCancelRef.current = null; timePressRender(() => flushSync(() => { tfIntentRunRef.current?.() })) })
  })
  return useMemo(() => ({ on: eligible, syms: buf.syms, tfs: buf.tfs, anchs: buf.anchs, front: buf.front, layers: N, renderNonces: nonces, handles, reporters, viewChanged, focusFront, prepareTf }),
    [eligible, buf, nonces, handles, reporters, viewChanged, focusFront, prepareTf])
}

/**
 * (review of #3711, L1) Layer `j` is re-targeted to `tg` by an overlay updater (which React may run twice). A hold it
 * already has for that very row is KEPT (the same object, its stashed report with it) and returns false; but it is no
 * longer `healing`: a nonce render on its way must not end a hold a live re-target now owns. Any other state: a new
 * hold from `make()`, true (the caller clears the layer's report).
 */
export function takeHold(holds, j, tg, make) {
  const h = holds[j]
  if (h && h.sym === tg.sym && String(h.tf) === String(tg.tf) && (h.anch ?? null) === (tg.anch ?? null)) { h.healing = false; h.issues = (h.issues || 0) + 1; return false }
  holds[j] = make()
  return true
}

/** Is `r` a pass of the row layer `i` LEFT at its last committed re-target (`left`), and not of the row it is set to now
 *  (at the widget's date `anchorNow`: reportNamesRow)? */
export function reportOfLeftRow(r, left, b, i, anchorNow = null) {
  if (!r || !left || left.sym == null) return false
  const ofLeft = String(r.sym || '').toUpperCase() === String(left.sym).toUpperCase() && String(r.tf) === String(left.tf)
  return ofLeft && !reportNamesRow(r, b, i, anchorNow)
}
/** Does the report `r` name the row layer `i` is set to in `b` (its symbol and timeframe, at the widget's date
 *  `anchorNow`)? `anyTf`: any timeframe (a re-target that moved the symbol: the new chart's report whatever timeframe it
 *  resolved). */
export function reportNamesRow(r, b, i, anchorNow = null, anyTf = false) {
  if (!r || !b || b.syms[i] == null) return false
  return String(r.sym || '').toUpperCase() === String(b.syms[i]).toUpperCase() && (anyTf || String(r.tf) === String(b.tfs[i]))
    && (r.anchor || null) === layerAnchorOf(b, i, anchorNow)
}

/** (2026-12-02) The press's stage clocks, ms before `now` (null: never): the hidden layer `s` last re-target issued (`sinceAsk`),
 *  committed (`sinceSet`), reported (`sinceReport`); the widget's re-target scheduled (`sinceSched`); the press before. */
function clocks(t, s, now) {
  const ms = (v) => (v != null ? Math.round(now - v) : null)
  return { sinceSet: ms(t.set[s]), sinceReport: ms(t.report[s]), sinceAsk: ms(t.ask[s]), sinceSched: ms(t.sched), sincePress: ms(t.press) }
}

/** A press's decision, counted and logged in its commit (a timeframe press under `symbol@timeframe`; `press` says which kind). */
function notePress(p) {
  noteDecision(p.d, p.press === 'tf' ? `${p.sym}@${p.tf ?? '?'}` : p.sym,
    { sinceSet: p.sinceSet, sinceReport: p.sinceReport, sinceAsk: p.sinceAsk, sinceSched: p.sinceSched, sincePress: p.sincePress, press: p.press, view: p.view, pend: !!p.pend, fresh: !!p.fresh })
}

/** How many of the first targets make their layer HOT. */
export const HOT_TARGETS = 1
const sameTarget = (a, b) => !!a && !!b && a.sym === b.sym && String(a.tf) === String(b.tf) && (a.anch ?? null) === (b.anch ?? null)
/** Is `tg` one of the first HOT_TARGETS of `full`? */
export function hotTarget(full, tg) { return (full || []).slice(0, HOT_TARGETS).some((x) => sameTarget(x, tg)) }
/** Mark every hidden layer's handle: hot when the row it holds is one of the first HOT_TARGETS. */
export function markHot(handles, b, full) {
  for (let i = 0; i < b.syms.length; i++) {
    if (!handles[i]) continue
    handles[i].hot = i !== b.front && b.syms[i] != null && hotTarget(full, { sym: b.syms[i], tf: b.tfs[i], anch: heldDate(b, i) })
  }
}

/** Which hidden layer takes which target: `[[layer, target], ...]`, nothing for a layer already holding one. */
export function planRetarget(b, targets) {
  const hidden = b.syms.map((_, i) => i).filter((i) => i !== b.front)
  const holds = (i, tg) => b.syms[i] === tg.sym && String(b.tfs[i]) === String(tg.tf) && heldDate(b, i) === (tg.anch ?? null)
  const missing = targets.filter((tg) => !hidden.some((i) => holds(i, tg)))
  const free = hidden.filter((i) => !targets.some((tg) => holds(i, tg)))
  const out = []
  for (let k = 0; k < missing.length && k < free.length; k++) out.push([free[k], missing[k]])
  return out
}
