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

import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from 'react'
import { createBoardVisibility, flushCurrentNow, hasPendingCurrent, runSyncPass, whenInputQuiet } from './boardVisibility'
import { flushSync } from 'react-dom'
import { getBarStore } from '../../data/barStore/index'
import { legacyBars } from '../../data/barStore/adapter'
import { keyOf } from '../../data/barStore/types'
import { customSpecOf, deriveCustomTf, deriveWmFromDaily } from './customTfRows'
import { baseBarsFor } from './timeframes'
import { BARSTORE } from './barStoreSwitch'
import { chartKeyFor, viewWindowOfDate } from './useBarSnapshotBars'
import { subscribeScanNeighbors, typedNextFor, typedNextAt, TYPED_NEXT_MS, hoverNextFor, derivedRowOf } from './neighborFrames'
import { recordPaint, viewNeed } from './paintLog'
import { setFlipProbe, setFlipFreshener } from './flipReady'
import { heldRows, lakePending, deepPending, deepUnavailable, historyComplete, deviceHold } from '../../data/barStore/prefetch'
import { afterPaint } from '../../utils/afterPaint'
import {
  noteFreshen, doubleBufferOn, acquireShadow, shadowTargetsFor, flipDecision, barsContentEqual, viewParity, tfViewParity, viewDetail, mirrorFrameFor, tfMirrorFrameFor, mirrorStillFits, noteDecision, noteRetarget,
  requestRetarget, retargetSettled, cancelRetarget,
  extFlipOn, sessionTf, settingsEqual, extViewParity, extMirrorFrameFor, sessionWanted, subscribeSessionUse, dateViewParity, dateLayerOn, ANCHOR_PRESENT } from './doubleBuffer'
import { sessionToggleWrite } from '../../utils/viewSession'
import { habitualTfs } from './tfHabit'

/** The bars array a chart of the reported symbol, timeframe and session hands the library NOW, by the chart's own
 *  path (useBarSnapshotBars): the base snapshot's rows (`adapter.legacyBars`, memoised per snapshot); for a CUSTOM
 *  timeframe, their filed resample (customTfRows.deriveCustomTf); for W / M whose own key is still empty, the filed
 *  resample of the held daily rows (deriveWmFromDaily) (review of #2922, N2). null: no store, no key, not held.
 *  Never creates a registry entry. */
export function barsNowFor(report) {
  if (!report || !report.sym || !_storeOn()) return null
  // (owner, 2026-11-27) under the cutoff the chart drew at: an intraday replay reads its own window (chartKeyFor)
  // (owner, 2026-11-27) and under the date box's anchor (`date|width`): an intraday chart's window at that date
  const key = chartKeyFor({ sym: report.sym, resolvedTf: report.tf, showExtended: !!report.ext, replayCutoff: report.cutoff || null, hasOverride: false, viewWindow: reportWindow(report) })
  if (!key) return null
  return _barsOf(key, report)
}
/** The window the reported chart read ({to}): an INTRADAY chart under a replay cutoff, or anchored at a date by the date
 *  box, reads the window ending at that date (chartKeyFor, the replay's own first); null on D/W/M, a custom timeframe, or
 *  at the present. */
export function reportWindow(report) {
  if (!report) return null
  if (report.cutoff) return viewWindowOfDate(report.cutoff, report.tf)
  return report.anchor ? viewWindowOfDate(String(report.anchor).split('|')[0], report.tf) : null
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
//   `ovl`:   what the hidden layers were set to SINCE that press (re-targets, drops, the pins' release): the only state
//            a transition writes. Stamped with the `gen` it was planned under; one planned under an earlier press is
//            ignored (its rows were the previous front's), and the press's own retarget follows.
// The widget reads the two as one (`withOverlay`); a press writes that whole reading back as the new `press`.
const OVL_NONE = Object.freeze({ gen: -1, hid: null, pinsOff: false })
/** `date|width` (the widget's anchor key) as the chart's own { date, width }, or null. */
export function anchorOfKey(key) {
  if (!key || key === ANCHOR_PRESENT) return null
  const [date, w] = String(key).split('|')
  const width = Number(w)
  return date && width > 0 ? { date, width } : null
}
/** A layer's forced date as the anchor its chart reports: ANCHOR_PRESENT draws (and reports) no date. */
export function anchKeyOf(v) { return v == null || v === ANCHOR_PRESENT ? null : v }
/**
 * ⛔ (merge of #3711/#3727 with the date layer) A HOLD ENDS ONLY ON A REPORT AT THE DATE IT WAS ISSUED FOR. A re-target
 * can move a layer to the same symbol and timeframe at another date (the date being typed, or back to the widget's): the
 * old chart's late pass names the same row and would make the layer flippable to the old date. Forced: the report names
 * that very date. Following the widget after a forced date: it names the widget's (`anchorNow`).
 * ⛔ (review of #3722, F1) `fromAnch` is the layer's RAW forced value: ANCHOR_PRESENT is a forced date (the present), not
 * "none". Folded to null, a layer held at the present and re-targeted to the same row at the date Go set took the old
 * chart's late pass at the present as the end of its hold.
 */
export function holdNamesAnchor(iss, r, anchorNow) {
  if (iss.anch != null) return (r.anchor || null) === anchKeyOf(iss.anch)
  if (iss.fromAnch == null) return true
  return (r.anchor || null) === (anchorNow || null)
}
/**
 * ⛔ (review of #3722, F2) A LAYER FORCED TO THE DATE THE WIDGET IS AT FOLLOWS THE WIDGET (null). The planner (`holds`) and
 * the press (`holdsAt`) compare the raw value: a layer left at D0 (or ANCHOR_PRESENT) once the widget is back at D0 (or at
 * the present) held no target, was re-targeted to the very props it had, ran no pass, and never reported again.
 * `widgetAnch`: the widget's date (null: the present).
 */
export function anchFollowing(v, widgetAnch) {
  if (v == null) return null
  return v === widgetAnch || (v === ANCHOR_PRESENT && widgetAnch == null) ? null : v
}
/** The layers as shown: `base` (the press state) with the hidden layers' overlay of the SAME press applied. */
export function withOverlay(base, o) {
  if (!o || o.gen !== base.gen || (!o.hid && !o.pinsOff)) return base
  let { syms, tfs, exts, anchs } = base
  if (o.hid) {
    syms = syms.slice(); tfs = tfs.slice(); exts = exts.slice(); anchs = (anchs || syms.map(() => null)).slice()
    for (const k of Object.keys(o.hid)) {
      const i = Number(k)
      if (i === base.front) continue   // the front is the press's alone
      syms[i] = o.hid[k].sym; tfs[i] = o.hid[k].tf; exts[i] = o.hid[k].ext; anchs[i] = anchFollowing(o.hid[k].anch ?? null, base.anch)
    }
  }
  return { ...base, syms, tfs, exts, anchs, pins: o.pinsOff ? base.pins.map(() => false) : base.pins }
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
      if (y.syms[i] !== base.syms[i] || y.tfs[i] !== base.tfs[i] || y.exts[i] !== base.exts[i] || (y.anchs?.[i] ?? null) !== (base.anchs?.[i] ?? null)) (hid ||= {})[i] = { sym: y.syms[i], tf: y.tfs[i], ext: y.exts[i], ...(y.anchs?.[i] != null ? { anch: y.anchs[i] } : null) }
    }
    return { gen, hid, pinsOff: base.pins.some(Boolean) && !y.pins.some(Boolean) }
  }
}
let _barsOf = _storeBars
let _storeOn = () => !!BARSTORE
/** Tests: the bar store's switch as this module reads it (null restores BARSTORE). */
export function __setDoubleBufferStoreForTests(v) { _storeOn = v === null || v === undefined ? () => !!BARSTORE : () => !!v }
/** Tests: what a key's bars are NOW (null restores the bar store). */
export function __setDoubleBufferBarsSourceForTests(fn) { _barsOf = typeof fn === 'function' ? fn : _storeBars }

/** ⭐ (review of #2934, L3) Is NOTHING MORE COMING for the reported key: D/W/M with no deep history due, intraday with no
 *  lake depth due and the server's answer of this life held? The switch's exemption for a set shorter than the view
 *  (useSymbolHandoff paintsWholeNow / dailyHoldNeeded): such a set is the whole chart. Unknown reads as false. */
export function shadowWhole(report) {
  try {
    if (!report || !report.sym) return false
    const tf = String(report.tf)
    const sess = { showExtended: !!report.ext }
    // ⛔ (re-review of #3381) a deep history that failed, was shed or answered partial is not whole: a short shadow on it is
    // refused ('shadow-short'), and the normal switch commits it at once with the chart's unavailable note
    if (tf === 'D' || tf === 'W' || tf === 'M') {
      if (deepPending(report.sym, tf, sess)) return false
      let gone = false
      try { gone = !!deepUnavailable(report.sym, tf, sess) } catch { gone = false }   // (a source without the read: unknown)
      return !gone
    }
    // (owner, 2026-11-27: charts at any date) an intraday chart at a past date drew the WINDOW ending there: the lake
    // never joins a window (historyFeed lakeSeriesOfKey), so it is whole once the server answered it in this life
    const viewWindow = reportWindow(report)
    if (viewWindow) return (heldRows(report.sym, tf, { ...sess, viewWindow, answered: true, upTo: 1 }) || 0) > 0
    return !lakePending(report.sym, tf, sess) && (heldRows(report.sym, tf, { ...sess, answered: true, upTo: 1 }) || 0) > 0
  } catch { return false }
}

/** Can this widget be double-buffered at all (the page's switch, the store, a deciding board, a layer or no parent)? */
export function doubleBufferEligible({ scope, color, parentVis }) {
  return doubleBufferOn() && _storeOn() && !!scope && !!color && (!parentVis || !!parentVis.layer)
}

const _ric = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 1000 }) : setTimeout(fn, 50))
const _cic = (h) => { try { if (typeof cancelIdleCallback === 'function') cancelIdleCallback(h); else clearTimeout(h) } catch { /* gone */ } }
const MIRROR_DEBOUNCE_MS = 120
/** (lane C) How long after a retarget the hidden layer's feed re-renders in its own task, not idle time
 *  (boardVisibility.forwardWhileCurrent `promptUntil`), unless its chart reports first. */
// (2026-12-02, 'shadow-unreported' 3-6 s after the re-target committed: B owner GNTX 2968 ms, ORGO 5875 ms) UNTIL THE LAYER
// REPORTS, in practice: the window was 1500 ms from the ISSUE, and a cold row's bars land later than that (the request,
// the deep join). From then on each of its updates waited for an idle period (500 ms timeout) and then for a transition,
// on a board whose main thread is never idle; and a layer that has not reported is a layer no press can flip to. The
// window ends when the layer's chart reports the row (the reporter zeroes it), so a longer bound costs nothing after
// the first pass; it is a bound only for a row that never draws (no data): its few updates stay in input-quiet tasks.
export const RETARGET_PROMPT_MS = 8000
/** (plan 2.4, the #2997 cloud A/B: zoomed-out 4h+2h typed p100 276 -> 1143 ms with three layers) a front HEAVY for the
 *  third layer: more than this many bars across, or a custom timeframe (4h / 2h / 45m: a resample of thousands of base
 *  rows per pane), where a second hidden pane competed with the front's own paint. */
export const THIRD_LAYER_MAX_SPAN = 1000
/** (P1) The measured fallback: a heavy front drops to ONE hidden pane (frontTooHeavyForThird). OFF: a heavy front keeps
 *  both (owner: memory is cheaper than slowness); turned on only if the cloud A/B (zoomed-out 4h/2h typed, cold tickers)
 *  regresses. */
export const HEAVY_FRONT_ONE_PANE = false
/** Is the front heavy enough for the fallback above? (its view's span, its timeframe) */
export function frontTooHeavyForThird(frontMeta, frontTf) {
  if (frontTf != null && customSpecOf(String(frontTf), false)) return true
  const fr = frontMeta && frontMeta.frame
  const span = fr && Number.isFinite(fr.fromRight) && Number.isFinite(fr.toRight) ? fr.fromRight - fr.toRight : null
  return span != null && span > THIRD_LAYER_MAX_SPAN
}
const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
/** The typed name's expiry re-plan waits this long past TYPED_NEXT_MS (typedNextFor reads `<=`: at the very ms it stands). */
export const TYPED_EXPIRY_PAD_MS = 20

/**
 * @param {object} o
 * @param {boolean} o.eligible        doubleBufferEligible(...) for this widget (stable for its life)
 * @param {string} o.sym              the symbol the widget shows now (useSymbolHandoff's)
 * @param {string|null} o.tf          (lane C, PR 2.1) the widget's timeframe now: a change of it alone is a TIMEFRAME press,
 *                                    which flips when the hidden layer holds this symbol at that timeframe
 * @param {string[]|null} o.tfBar     the codes on the chart's timeframe bar (the habitual timeframe is one of them)
 * @param {2|3|4} o.layers            the widget's layer count for its life (doubleBuffer.layerCount): 3 = two hidden panes, 4 = three
 * @param {object|null} o.settings    the pane's stored settings (identity)
 * @param {boolean|null} o.ext        (E1) the session the widget's settings resolve to NOW (resolveShowExtended over its canvas
 *                                    settings): a change of it alone is a SESSION press
 * @param {object|null} o.canvas      (E1) the settings the widget's canvas draws with (useChartSurfaceSettings `canvasCs`): the
 *                                    session layer is drawn with what the toggle would write over it (sessionToggleWrite)
 * @param {string|null} o.cutoff     the widget's replay cutoff (change-date mode), or null: a flip needs a hidden chart that
 *                                    drew under the same one
 * @param {string|null} o.anchor     the date the member went to (the date box, `date|width`), or null: likewise
 * @param {object} o.scope            the board's group store (the shadow budget's scope when there is no board handle)
 * @param {object|null} o.member      the identity the widget's chart paints under (PaintMemberContext)
 * @param {object|null} o.parentVis   the board's layer handle, or null
 * @param {() => object[]} o.panes    each layer's pane instance (ChartPane's imperative handle: getDateMeta, viewDo, focus)
 * @param {() => Element[]} o.layerEls each layer's wrapper element
 * @returns {{on: boolean, syms: (string|null)[], tfs: (string|null)[], front: number, handles: object[], reporters: Function[], viewChanged: Function, focusFront: Function}}
 */
export function useDoubleBuffer({ eligible, sym, tf = null, tfBar = null, layers = 2, settings, ext = null, canvas = null, cutoff = null, anchor = null, dateDraft = null, scope, member, parentVis, panes, layerEls }) {
  const [owner] = useState(() => ({}))
  const [slotOk, setSlotOk] = useState(false)
  // each layer's handle: NESTED in the board's and CURRENT, made once, disposed at unmount
  // (lane C, plan 2.4) the layer count is the widget's for its life: 2 (one hidden pane) or 3 (two) on a desktop that can
  // hold them (doubleBuffer.thirdLayerOn; ChartWidget decides it once)
  const [N] = useState(() => (layers === 3 || layers === 4 ? layers : 2))   // (2026-12-02) 4: three hidden panes (doubleBuffer.layerCount)
  // ⭐ (E1) THE SESSION FLIP, for the widget's life: three layers (the spare holds the front in the other session) and the
  // page's switch (doubleBuffer.extFlipOn). Off: every layer draws the widget's settings, exactly as before.
  const [extOn] = useState(() => !!eligible && N >= 3 && extFlipOn())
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
  // (E1) `exts`: each layer's FORCED session (null: the widget's); `ext`: the session the front was last set to (null with
  // the session flip off); `pins`: the hidden layers held on the settings they drew with until the paint after a session
  // flip (the press re-renders no hidden chart)
  // ⛔ TWO STATES (see `withOverlay`): `press` is written only while rendering; every transition writes `ovl`
  const [press, setPress] = useState(() => ({ syms: IDX.map((i) => (i ? null : sym || null)), tfs: IDX.map((i) => (i ? null : tf)), exts: IDX.map(() => null),
    // (2026-12-02, the date layer) `anchs`: each layer's FORCED date (`date|width`, ANCHOR_PRESENT, or null: the widget's);
    // `anch`: the date the front was last set to
    anchs: IDX.map(() => null), anch: anchor || null,
    ext: extOn ? !!ext : null, pins: IDX.map(() => false), front: 0, gen: 0 }))
  const [ovl, setOvl] = useState(OVL_NONE)
  const buf = useMemo(() => withOverlay(press, ovl), [press, ovl])
  // the press state as COMMITTED (what an overlay is planned under): written in the commit, before every other layout
  // effect of this hook, never while rendering: a press render React discards never names a press that did not happen
  const pressRef = useRef(press)
  useLayoutEffect(() => { pressRef.current = press }, [press])
  const bufRef = useRef(buf)
  bufRef.current = buf
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const reportsRef = useRef(IDX.map(() => null))   // each layer's chart's last committed pass (F3)
  const lastFrontRef = useRef(null)   // the layer that was the front before the last flip (planRetarget `last`)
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
        release = acquireShadow(key, owner)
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
  }, [eligible, scope, owner, parentVis])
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
        const syms = x.syms.map((v, i) => (i === x.front ? v : null))
        return { ...x, syms, exts: x.exts.map((v, i) => (i === x.front ? v : null)) }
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
  // (lane C, PR 2.1) `wantTf`: a TIMEFRAME press (the same symbol at the code pressed); null: a symbol press, asked at the
  // front chart's resolved timeframe. Both carry the date the member went to (#2947's anchor).
  // `asIfCurrent` (2026-11-28, review of #3082): decide as if the shadow's last pass held the store's CURRENT bars (the
  // freshener's probe: "would it flip once current?"); every other check runs as it would
  // (E1) `wantExt`: a SESSION press (the front's symbol and timeframe in that session), held only by a layer FORCED to it
  // `why` (review of #3702, F3): the PRESS asks what a refusal compared (the log's detail); the probes do not pay for it
  const decide = (want_sym, b, okSlot, set, cut, anch, wantTf = null, { asIfCurrent = false, wantExt = null, wantAnch = null, why = false } = {}) => {
    const f = b.front
    const fr = reportsRef.current[f]
    const tfPress = wantTf != null
    const extPress = wantExt != null
    // (the date layer) a DATE press (the front's symbol, timeframe and session at the date gone to), held only by a layer
    // FORCED to that very date; a layer forced to any date holds nothing else
    const datePress = wantAnch != null
    // (plan 2.4) the hidden layer that holds the press: one whose chart reported first, else any (its refusal says why)
    // (review of #3056) a SYMBOL press is held by a pane at the FRONT's timeframe: with three layers the front's own
    // symbol can sit in a pane at a habitual timeframe beside the row ahead, and that pane is not the switch's frame
    // (E1) a layer forced to a session holds only a session press, and a session press only such a layer
    const holdsAt = (i) => b.syms[i] === want_sym && String(b.tfs[i]) === String(tfPress ? wantTf : b.tfs[f])
      && (extPress ? b.exts[i] === !!wantExt : b.exts[i] == null)
      && (datePress ? b.anchs[i] === wantAnch : b.anchs[i] == null)
    const hid = hiddenOf(b)
    const s = hid.find((i) => holdsAt(i) && reportsRef.current[i]) ?? hid.find((i) => holdsAt(i)) ?? hid[0]
    // (E1) with the session flip on, each layer reports the settings IT drew with (`stores`): compared by their data
    const same = extOn ? { sameSettings: settingsEqual } : null
    const want = !fr ? null : tfPress ? { press: 'tf', sym: want_sym, tf: String(wantTf), ext: fr.ext, settings: set, cutoff: cut || null, anchor: anch || null, ...same }
      : extPress ? { press: 'ext', sym: want_sym, tf: fr.tf, ext: !!wantExt, settings: set, cutoff: cut || null, anchor: anch || null, ...same }
        : datePress ? { press: 'date', sym: want_sym, tf: fr.tf, ext: fr.ext, settings: set, cutoff: cut || null, anchor: wantAnch, ...same }
          : { sym: want_sym, tf: fr.tf, ext: fr.ext, settings: set, cutoff: cut || null, anchor: anch || null, ...same }
    const report = okSlot && holdsAt(s) ? reportsRef.current[s] : null
    let detail = null
    const view = () => {
      const p = panesNowRef.current ? panesNowRef.current() : []
      const fm = p[f]?.getDateMeta?.(), sm = p[s]?.getDateMeta?.()
      const vtf = tfPress ? String(wantTf) : fr?.tf
      const v = tfPress ? tfViewParity(fm, sm, { tf: vtf, fromTf: fr?.tf ?? null }) : extPress ? extViewParity(fm, sm)
        : datePress ? dateViewParity(fm, sm, anchorOfKey(wantAnch)) : viewParity(fm, sm, { tf: vtf })
      // (diagnostics, 2026-11-28) a view refusal logs what it compared (doubleBufferStats().log[].view): a symbol press
      // (#3025) and a timeframe press alike, each against the timeframe it was framed at
      if (v !== 'ok') { try { detail = viewDetail(fm, sm, { tf: vtf }) } catch { detail = null } }
      return v
    }
    let nowSeen = null   // the bars the decision read as current (byContent on the view-short path below)
    let d = flipDecision(want, report, asIfCurrent ? (r) => r?.bars ?? null : (r) => (nowSeen = barsNowFor(r)), view)
    if (why && !d.flip && d.why === 'stale' && !asIfCurrent) detail = { stale: refusedBarsDetail(report, hasPendingCurrent(handles[s])) }
    // ⭐ (2026-11-28, zoomed-out boards: 52 of 330 arrow presses refused 'view-short', p50 ~110 ms vs a flip's ~50) A
    // SHADOW SHORT OF ITS FRAME BECAUSE ITS SYMBOL HAS NO MORE HISTORY FLIPS. FVAV holds 828 1m rows under a 4,019-bar
    // zoomed lock: the normal switch frames the same lock on the same rows (from = lastIdx - anchorFrac x width, before
    // the first bar) and draws exactly what the hidden chart shows. Only when (1) its history is PROVED whole (the
    // store's historyComplete: a sealed deep join or a lake load that took every older piece; never a partial, failed or
    // pending read), (2) shortness was the ONLY difference (same locks, at the lock's frame, nothing overriding it), and (3) no date or replay frames the press (nor a timeframe press, once #3033 brings them back).
    // (2) needs no second check: viewParity answers its FIRST difference and 'view-short' is its LAST check on the
    // unanchored path (blocked views, locks, the lock's frame or the zoom are all decided before it), so a 'view-short'
    // there means every other part matched (doubleBuffer.test.js pins that order).
    // ⛔ (#3033) never for a timeframe press: a timeframe press is framed by its own rules (tfViewParity), and a hidden
    // chart short of its frame at another timeframe is not what the switch would draw (useDoubleBuffer.tfFlip T5e)
    // (E1) nor a session press: its frame is the front's own, never re-framed by a switch
    if (!d.flip && d.why === 'view-short' && report && !tfPress && !extPress && !datePress && !anch && !cut && BARSTORE) {
      try {
        if (historyComplete(report.sym, report.tf, { showExtended: !!report.ext })) d = nowSeen && report.bars && nowSeen !== report.bars ? { flip: true, why: 'flip', short: true, byContent: true } : { flip: true, why: 'flip', short: true }
      } catch { /* the refusal stands */ }
    }
    // ⭐⭐ (2026-11-27, review of #2934: a typed cold ticker flipped to a shadow painted from a short page, and the deep
    // history's join then rescaled both charts at 966 ms) A SHADOW IS FLIPPABLE ONLY WHEN ITS ROWS COVER THE VIEW: the
    // same rule as the switch (paintLog viewNeed, counted in the view's session by the store's heldRows). Short, the
    // press takes the normal switch, which holds for a covering page.
    // (owner, 2026-11-27: charts at any date) counted on the key the hidden chart DREW (reportWindow): an intraday chart
    // at a past date (the date box, a replay cutoff) reads the window ending there, and the plain key's newest rows are
    // another set (short of the view, a flip refused that was ready; covering, a short window let through)
    if (d.flip && BARSTORE && report) {
      // (2026-11-28) counted in the rows of the KEY the store holds: a custom timeframe's (4h, 2h) are its native base's
      // (heldRows reads that key), so the view's need is asked in base rows too (timeframes.baseBarsFor; native: unchanged)
      const need = baseBarsFor(String(report.tf), viewNeed(member, report.tf))   // (review of #3081) back through a member date (D/W/M)
      let rows = 0
      try { rows = heldRows(report.sym, report.tf, { showExtended: !!report.ext, viewWindow: reportWindow(report), upTo: need }) || 0 } catch { rows = 0 }
      // ...unless nothing more is coming for it (review of #2934, L3: the switch's own exemption, paintsWholeNow /
      // dailyHoldNeeded): a young listing's whole history is shorter than any view, and refusing it sent every press to
      // the normal switch for no gain
      if (rows && rows < need && !shadowWhole(report)) d = { flip: false, why: 'shadow-short' }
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
    // (2026-11-27, the live dry run) WHICH 'no-shadow': no budget, no hidden pane, the hidden pane on ANOTHER row (the
    // list's next row moved, the member reversed), or on this row with no committed pass yet (its chart still loading)
    if (d.why === 'no-shadow') {
      d = { flip: false, why: !okSlot ? 'no-slot' : hid.every((i) => b.syms[i] == null) ? 'no-shadow'
        : !hid.some((i) => b.syms[i] === want_sym) ? 'shadow-other-row'
          : tfPress && !hid.some((i) => holdsAt(i)) ? 'shadow-other-tf'
            : extPress && !hid.some((i) => holdsAt(i)) ? 'shadow-other-session'
              // (lead ruling 2026-12-02) the layer on the pressed row is HELD: a re-target issued for it was abandoned
              // (a press re-planned before it committed), and its chart may have rendered that other row
              : hid.some((i) => b.syms[i] === want_sym && issuedRef.current[i]?.abandoned) ? 'shadow-abandoned' : 'shadow-unreported' }
    }
    // (diagnostics, 2026-12-02) a refusal that is about WHICH ROW a layer holds logs the rows: the front's, each hidden
    // layer's, and what each last reported (a layer re-targeted but not yet drawn reports its old row)
    // (2026-12-02) EVERY refusal that is not about the view logs them (a view refusal logs what it compared, above)
    if (why && !d.flip && !asIfCurrent && !String(d.why).startsWith('view')) {
      const at = (i) => (b.syms[i] == null ? null : `${b.syms[i]}@${b.tfs[i]}${b.exts[i] == null ? '' : b.exts[i] ? '+ext' : '-ext'}`)
      const rep = (i) => { const r = reportsRef.current[i]; return r ? `${r.sym}@${r.tf}` : null }
      detail = { ...(detail || {}), rows: { want: want_sym, front: at(f), frontReported: rep(f), held: hid.map(at), reported: hid.map(rep), gen: b.gen } }
    }
    return { d, report, s, view: detail }
  }
  const slotOkRef = useRef(slotOk)
  slotOkRef.current = slotOk
  const cutoffRef = useRef(cutoff)
  cutoffRef.current = cutoff
  const anchorRef = useRef(anchor)
  anchorRef.current = anchor
  const dateDraftRef = useRef(dateDraft)
  dateDraftRef.current = dateDraft
  const eligibleRef = useRef(eligible)
  eligibleRef.current = eligible
  const decideRef = useRef(decide)
  decideRef.current = decide   // the probe asks THIS render's decision (its `member` and refs; never a stale closure)
  // the handoff's early question (flipReady.js): would a press to `s` flip now? (read off the refs of the last render)
  useLayoutEffect(() => {
    if (!member) return undefined
    setFlipProbe(member, (s) => {
      const b = bufRef.current
      if (!eligibleRef.current || !s || s === b.syms[b.front]) return false
      try { return decideRef.current(s, b, slotOkRef.current, settingsRef.current, cutoffRef.current, anchorRef.current).d.flip === true } catch { return false }
    })
    return () => setFlipProbe(member, null)
  }, [member])   // eslint-disable-line react-hooks/exhaustive-deps -- decide reads refs only
  // ⭐ (2026-11-28, the 'stale' refusal: MEM50 NXJ 137 ms) the press's own task, BEFORE it is decided (handoffGroups
  // beginGroupSwitch): a shadow that holds the row and is refused ONLY because the store moved on since its last pass
  // runs its waiting hidden re-render now (flushSync: committed, and reported, before this returns). The decision is
  // then the unchanged flipDecision: it flips only when the shadow's report holds the very bars array the store gives
  // the key now (what the normal switch would draw), and every other check still applies.
  // (review of #3082) TWO PHASES, so a freshen is never a loss: `would(sym)` answers, touching nothing, whether the press
  // is refused 'stale' now AND would flip were the shadow current (the same decision with the shadow's own bars taken as
  // current: a view or a short refusal after it says no); `run(sym)` freshens. The group freshens only when EVERY
  // member would (handoffGroups.freshenGroup): the group's decision is all-or-nothing.
  useLayoutEffect(() => {
    if (!member) return undefined
    const ask = (s, opts) => {
      const b = bufRef.current
      if (!eligibleRef.current || !s || s === b.syms[b.front]) return null
      try { return decideRef.current(s, b, slotOkRef.current, settingsRef.current, cutoffRef.current, anchorRef.current, null, opts).d } catch { return null }
    }
    // (P1) the hidden layer the press's decision reads (decide's own pick among the hidden layers), not "the other one"
    const shadowOf = (s) => {
      const b = bufRef.current
      try { return decideRef.current(s, b, slotOkRef.current, settingsRef.current, cutoffRef.current, anchorRef.current, null).s } catch { return hiddenOf(b)[0] }
    }
    setFlipFreshener(member, {
      // 'flip': it flips as it is; 'freshen': refused 'stale', a re-render is waiting, and it flips once current; false
      would: (s) => {
        const d = ask(s)
        if (d && d.flip) return 'flip'
        if (!d || d.why !== 'stale' || !hasPendingCurrent(handles[shadowOf(s)])) return false
        const c = ask(s, { asIfCurrent: true })
        return c && c.flip ? 'freshen' : false
      },
      run: (s) => {
        const shadow = handles[shadowOf(s)]
        let ran = 0
        // (review of #3141) a synchronous pass: the hidden chart applies every series and reports inside it, never split
        runSyncPass(() => flushSync(() => { ran = flushCurrentNow(shadow) }))
        const after = ran > 0 ? ask(s) : null
        noteFreshen(ran > 0, !!(after && after.flip), 'sym')
        return ran > 0
      },
    })
    return () => setFlipFreshener(member, null)
  }, [member])   // eslint-disable-line react-hooks/exhaustive-deps -- decide reads refs only
  const symPress = !!(eligible && sym && sym !== buf.syms[buf.front])
  // (lane C, PR 2.1) a TIMEFRAME press: the same symbol, another timeframe
  const tfMoved = tf != null && buf.tfs[buf.front] != null && String(tf) !== String(buf.tfs[buf.front])
  const tfPress = !!(eligible && sym && !symPress && tfMoved)
  // (E1) a SESSION press: the widget's session moved, its symbol and timeframe did not, on an intraday front
  const extNow = extOn ? !!ext : null
  const extMoved = extOn && buf.ext != null && ext != null && extNow !== buf.ext
  const extPress = !!(eligible && sym && !symPress && !tfMoved && extMoved && sessionTf(buf.tfs[buf.front]))
  // (the date layer) a DATE press: the widget's date moved, nothing else did, and a hidden layer is FORCED to that very
  // date (`date|width`: a draft typed at another zoom is another key, and is no press). Anything else about a date
  // change is today's path exactly: every layer following the widget takes it in this render.
  const anchNow = anchor || null
  const anchMoved = anchNow !== (buf.anch ?? null)
  const datePress = !!(eligible && sym && !symPress && !tfMoved && !extMoved && anchMoved && anchNow && !cutoff
    && hiddenOf(buf).some((i) => buf.anchs[i] === anchNow && buf.syms[i] === sym))
  let bufNow = buf   // (E1) the state this render commits: a press's own update, else the state
  // ⛔ the press state, written while rendering and nowhere else (see `withOverlay`). `x` is built from `buf`, the layers
  // as shown, so it takes in what the hidden layers were set to; `moved`: a press that moved a layer (a later overlay
  // planned under the press before it is the previous front's, and is ignored)
  // ⛔ (review of #3722, F2) a layer forced to the date the widget is now at follows it (anchFollowing): Latest soon after a
  // date flip, or a Go back to a date the others were held at, would otherwise leave them unflippable for good
  const setBufNow = (x0, moved = true) => { const x = { ...x0, anchs: x0.anchs.map((v) => anchFollowing(v, anchNow)), anch: anchNow }; bufNow = moved ? { ...x, gen: buf.gen + 1 } : x; setPress(bufNow) }
  if (symPress || tfPress) {
    const f = buf.front
    // a symbol AND a timeframe change in one render (a template, the agent): the normal switch of both
    const { d, report, s, view: viewSeen } = symPress && tfMoved ? { d: { flip: false, why: 'sym-and-tf' }, report: null, s: hiddenOf(buf)[0], view: null }
      : decide(sym, buf, slotOk, settings, cutoff, anchor, tfPress ? String(tf) : null, { why: true })
    // (the timeframe walk) the timeframe this press LEFT; a symbol press ends the walk (shadowTargetsFor `tfLeft`)
    const tfLeft = tfPress && buf.tfs[f] != null ? String(buf.tfs[f]) : null
    // ...and WHEN (Date.now(), the clock of neighborFrames' typed names): a typed name published before it is older intent
    const tfLeftAt = tfLeft ? Date.now() : null
    const now = _now()
    const t = timesRef.current
    pendingRef.current = {
      d, sym, from: f, tf: report?.tf ?? (tfPress ? String(tf) : undefined), bars: report?.bars?.length || 1, press: tfPress ? 'tf' : 'sym',
      pend: s != null && hasPendingCurrent(handles[s]),
      view: d.flip ? null : viewSeen, ...clocks(t, s, now),
    }
    t.press = now
    if (d.flip) {
      setBufNow({ ...buf, front: s, ext: extOn ? extNow : buf.ext, tfLeft, tfLeftAt })
    } else {
      const syms = buf.syms.slice()
      const tfs = buf.tfs.slice()
      const exts = buf.exts.slice()
      syms[f] = sym
      tfs[f] = tf
      exts[f] = null
      const anchs = buf.anchs.slice()
      anchs[f] = null
      reportsRef.current[f] = null   // the front's next pass reports the new symbol / timeframe
      // (the hidden layer follows in the retarget the front's new timeframe schedules; its chart's report names its own
      // timeframe, so it cannot be flipped to at the old one meanwhile)
      setBufNow({ ...buf, syms, tfs, exts, anchs, front: f, ext: extOn ? extNow : buf.ext, tfLeft, tfLeftAt })
    }
  } else if (extPress) {
    // ⭐ (E1) THE SESSION FLIP. The spare holds the front's symbol and timeframe in the session pressed, drawn with the very
    // settings the toggle wrote (sessionToggleWrite), its bars the store's NOW, at the front's frame: it is shown. The
    // layer it was is then the widget's (`exts` null: it follows the settings, which it already draws), the old front is
    // forced to the session it showed (the spare for the press back), and every hidden layer keeps the settings it drew
    // with until after the paint (`pins`): the press renders no chart. Anything else: today's path, exactly.
    const f = buf.front
    const { d, report, s, view: viewSeen } = decide(sym, buf, slotOk, settings, cutoff, anchor, null, { wantExt: extNow, why: true })
    const now = _now()
    const t = timesRef.current
    pendingRef.current = {
      d, sym, from: f, tf: report?.tf ?? String(buf.tfs[f]), bars: report?.bars?.length || 1, press: 'ext', ext: extNow,
      view: d.flip ? null : viewSeen, pinned: !!d.flip, ...clocks(t, s, now),
    }
    t.press = now
    if (d.flip) {
      const exts = buf.exts.slice()
      exts[s] = null
      exts[f] = buf.ext
      setBufNow({ ...buf, front: s, exts, ext: extNow, pins: IDX.map((i) => i !== s) })
    } else {
      // today's path: the front (and every layer following the settings) takes the new session in this render
      setBufNow({ ...buf, ext: extNow, pins: IDX.map(() => false) }, false)
    }
  } else if (datePress) {
    // ⭐ (2026-12-02) THE DATE FLIP. A hidden layer holds the front's symbol and timeframe AT the date Go set (it was
    // prepared while the member typed), its bars the store's NOW for the window it read, sitting at the frame its own
    // anchor gives: it is shown. It then follows the widget (`anchs` null: the widget's date IS its date, so no prop of
    // it moves). ⛔ Every OTHER layer keeps the date it drew at (forced to the previous one, ANCHOR_PRESENT for none):
    // the press renders no chart, and a layer so held flips to nothing until the planner re-targets it after the paint.
    const f = buf.front
    const { d, report, s, view: viewSeen } = decide(sym, buf, slotOk, settings, cutoff, anchor, null, { wantAnch: anchNow, why: true })
    const now = _now()
    const t = timesRef.current
    pendingRef.current = {
      d, sym, from: f, tf: report?.tf ?? String(buf.tfs[f]), bars: report?.bars?.length || 1, press: 'date',
      view: d.flip ? null : viewSeen, ...clocks(t, s, now),
    }
    t.press = now
    if (d.flip) {
      const was = buf.anch ?? ANCHOR_PRESENT
      // (a layer already forced to the date gone to, a Go back to D0, follows the widget: setBufNow's anchFollowing)
      setBufNow({ ...buf, front: s, anchs: buf.anchs.map((v, i) => (i === s ? null : v ?? was)) })
    } else {
      // today's path: the layers following the widget take the date in this render; the layer forced to it follows too
      setBufNow({ ...buf, anchs: buf.anchs.map((v) => (v === anchNow ? null : v)) })
    }
  } else if (extMoved && eligible) {
    // a session change on a D/W/M front (no session toggle there), or before a symbol: only noted
    setBufNow({ ...buf, ext: extNow }, false)
  } else if (anchMoved && eligible) {
    // a date change no layer was prepared for (or the date box off): only noted, exactly today's path
    setBufNow(buf, false)
  }

  // ── (E1) the settings each layer draws with. Off: the widget's, every layer (as before). On: a layer with a forced
  // session draws what the session toggle would write over the canvas (sessionToggleWrite), every other the widget's;
  // a pinned layer keeps what it drew with; and a layer keeps the very object it drew with while the new one is EQUAL to
  // it (settingsEqual), so a write that changes nothing a layer shows renders no chart there (StockChart's memo).
  // Computed from the state THIS render commits (`bufNow`: a press's own update), never from a pass React re-runs ──
  const storeMemoRef = useRef(IDX.map(() => null))   // per layer: {settings, canvas, ext, forced, pin, out}
  const storesRef = useRef(null)
  if (extOn) {
    const prev = storeMemoRef.current
    const next = IDX.map((i) => {
      const m = prev[i]
      const forced = bufNow.exts[i]
      const pin = !!bufNow.pins[i]
      if (m && m.settings === settings && m.canvas === canvas && m.ext === !!ext && m.forced === forced && m.pin === pin) return m
      let out
      if (pin && m) out = m.out
      else {
        const want = forced == null || forced === !!ext ? settings : sessionToggleWrite(canvas, forced)
        out = m && settingsEqual(m.out, want) ? m.out : want
      }
      return { settings, canvas, ext: !!ext, forced, pin, out }
    })
    storeMemoRef.current = next
    const was = storesRef.current
    if (!was || next.some((m, i) => m.out !== was[i])) storesRef.current = next.map((m) => m.out)
  }
  const stores = extOn ? storesRef.current : null
  const layerStoresRef = useRef(stores)   // read by the reporters (the settings each layer's last pass drew with)
  layerStoresRef.current = stores

  // ── (E1) the pins' release: after the paint of the session flip, once input is quiet, as a transition ──
  const pinRelRef = useRef(null)
  const releasePins = () => {
    if (pinRelRef.current) pinRelRef.current()
    const base = pressRef.current   // the session flip that pinned them
    let quiet = null
    const painted = afterPaint(() => {
      quiet = whenInputQuiet(() => {
        pinRelRef.current = null
        startTransition(() => setOvl(overlayWrite(base, (x) => (x.pins.some(Boolean) ? { ...x, pins: IDX.map(() => false) } : x))))
      }, { sync: true })
    })
    pinRelRef.current = () => { painted(); if (quiet) quiet() }
  }
  useEffect(() => () => { if (pinRelRef.current) pinRelRef.current() }, [])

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
    if (proved) {
      try {
        const r = reportsRef.current[f]
        const now = r && r.bars ? barsNowFor(r) : null
        proved = !!now && (now === r.bars || barsContentEqual(now, r.bars))
      } catch { proved = false }
    }
    if (proved) handles[f].showsCurrent = true
    try { handles[f].flip('visible') } finally { handles[f].showsCurrent = false }
    if (!p) return
    pendingRef.current = null
    noteDecision(p.d, p.press === 'tf' ? `${p.sym}@${p.tf ?? '?'}` : p.press === 'ext' ? `${p.sym}@${p.tf ?? '?'}${p.ext ? '+ext' : '-ext'}` : p.press === 'date' ? `${p.sym}@${p.tf ?? '?'}@date` : p.sym,
      { sinceSet: p.sinceSet, sinceReport: p.sinceReport, sinceAsk: p.sinceAsk, sinceSched: p.sinceSched, sincePress: p.sincePress, press: p.press, view: p.view, pend: !!p.pend })
    // (E1) the hidden layers held through a session flip take the widget's settings after its paint, once input is quiet,
    // as a transition (a press yields it)
    // ⛔ (review of #3702, F1) ...and a press that lands BEFORE that release took the pins into its own state (the release
    // planned under the session flip is then the press before's, ignored): asked again here, under this press, or the
    // hidden layers would keep the settings they drew with (every later press refused 'session' / 'settings')
    if (p.pinned || buf.pins.some(Boolean)) releasePins()
    if (!p.d.flip) return
    lastFrontRef.current = p.from
    recordPaint(p.sym, p.tf, p.bars, 'flip', member)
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
  // `only`: one hidden layer (mirrorSoon), else every one
  const mirrorNow = (only = null) => {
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
            // (E1) a session layer at another timeframe takes no view-lock frame (as before T1): it holds only a session press
            if (b.exts[i] != null) continue
            // ⭐ (T1, 2026-11-29) ...and under the front's VIEW LOCK it is prepared as the timeframe switch would leave the
            // front: the lock kept as it is, the frame the pin of the front's width (doubleBuffer.tfMirrorFrameFor). Only
            // a pane on the front's own symbol (the habitual timeframe): any other is no timeframe press's frame.
            if (b.syms[i] !== b.syms[b.front]) continue
            try { frame = tfMirrorFrameFor(fm, shadow.getDateMeta?.(), { tf: b.tfs[i], fromTf: b.tfs[b.front] }) } catch { frame = null }
          } else if (b.exts[i] != null) {
            // (E1) the session layer sits at the front's OWN frame (counted from the newest bar), as the toggle keeps it
            try { frame = extMirrorFrameFor(fm, shadow.getDateMeta?.()) } catch { frame = null }
          } else {
            try { frame = mirrorFrameFor(fm, shadow.getDateMeta?.(), { tf: reportsRef.current[b.front]?.tf }) } catch { frame = null }
          }
        // (N4) restoreView also writes the view lock under the pane's key, which both layers share
        // (`uct.charts.viewLock.<chartId>`): the frame carries the FRONT's locks, so the write stores the lock the front
        // holds; read again here, at the write, so a lock the member changed in between is never overwritten
          let fits = false
          try { fits = mirrorStillFits(frame, front.getDateMeta?.()) } catch { fits = false }
          if (frame && fits) { try { shadow.viewDo?.('restoreView', frame) } catch { /* a mirror is best effort */ } }
        }
  }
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
      try { const now = r.bars ? barsNowFor(r) : null; if (now && now !== r.bars) barsContentEqual(now, r.bars) } catch { /* the press walks it */ }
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
  const settleKickRef = useRef(null)     // ...the report that settled an issued re-target: the next one, if one is left
  /** The hold for a re-target of layer `i` to `tg`, issued under `b`: the issued row, whether the symbol moves, and the
   *  layer's report of the row it holds (its own, or the one an earlier hold kept). */
  const holdFor = (i, tg, b) => {
    const r = reportsRef.current[i]
    // (the date layer) `anch`: the date the re-target forces (null: the widget's); `fromAnch`: the one the layer held
    return { sym: tg.sym, tf: tg.tf, ext: tg.ext ?? null, anch: tg.anchor ?? null, fromAnch: b.anchs?.[i] ?? null, symMoved: String(b.syms[i] || '').toUpperCase() !== String(tg.sym || '').toUpperCase(),
      was: r ? { report: r, at: timesRef.current.report[i] } : (issuedRef.current[i]?.was ?? null) }
  }
  const [reporters] = useState(() => IDX.map((i) => (r) => {
    // (E1) with the session flip on, the settings THIS layer drew with (`stores`), not the widget's
    const st = layerStoresRef.current
    // ⛔⛔ (re-review of #3704) A RE-TARGET IS ISSUED AND PENDING FOR THIS LAYER: only a report of THAT row counts. The old
    // chart is still committed and still ticks; its late pass would write the old row's report back and make the layer
    // flippable to the old row while its component has already rendered the new one (the F1 hole, by another door).
    // The hold ends when the issued row is reported or the re-target commits; never by time, never by the plan's end.
    const iss = issuedRef.current[i]
    if (iss) {
      // (reviewer, Edge A) a chart reports its RESOLVED timeframe, which can differ from the code it was set to (an
      // economic series): when the re-target changed the SYMBOL, a report of the new symbol cannot be the old chart's
      const symOk = String(r.sym || '').toUpperCase() === String(iss.sym).toUpperCase()
      const names = symOk && (iss.symMoved || String(r.tf) === String(iss.tf)) && (iss.ext == null || !!r.ext === iss.ext)
        && holdNamesAnchor(iss, r, anchorRef.current)
      if (!names) {
        // the old chart's newest pass is kept: it is the layer's report again once the layer is rendered (below)
        iss.was = { report: { sym: r.sym, tf: r.tf, ext: !!r.ext, bars: r.bars, cutoff: r.cutoff || null, anchor: r.anchor || null, settings: st ? st[i] : settingsRef.current }, at: _now() }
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
    reportsRef.current[i] = { sym: r.sym, tf: r.tf, ext: !!r.ext, bars: r.bars, cutoff: r.cutoff || null, anchor: r.anchor || null, settings: st ? st[i] : settingsRef.current }
    timesRef.current.report[i] = _now()
    // (lane C) its first pass of the row is drawn: later updates go back to idle time
    // ⛔ (review of #3727) ...OF THE ROW THE LAYER IS SET TO. A split pass of the OLD row that straddles the re-target's
    // commit (the new row cold: no newer pass cancelled it) reports the old symbol after the hold ended; ending the
    // window on it sent the new row's first pass to idle time, the very wait the window exists to remove.
    // (review of #3722, F1) ...AT ITS DATE: a layer following the widget is at the widget's (a pass at the old date of a
    // layer re-targeted by a date alone names the same symbol and timeframe)
    if (reportNamesRow(r, bufRef.current, i, anchorRef.current)) handles[i].promptUntil = 0
    // the re-target that holds the lane is done once ITS layers report ITS rows (a pass of the row a layer held before is
    // not). (P1) one re-target can move more than one hidden layer: the lane is held until every one of them reported.
    const want = retargetWantRef.current
    let settled = false
    if (want) {
      const left = want.filter((w) => !(w.s === i && String(r.sym || '').toUpperCase() === String(w.sym).toUpperCase()
        && (w.tf == null || String(r.tf) === String(w.tf)) && (w.ext == null || !!r.ext === w.ext)
        // (review of #3722, F1) at ITS date: the one it forces, else the widget's (never "any date")
        && (r.anchor || null) === (w.anch != null ? anchKeyOf(w.anch) : (anchorRef.current || null))))
      if (left.length !== want.length) {
        retargetWantRef.current = left.length ? left : null
        if (!left.length) { retargetSettled(owner); settled = true }
      }
    }
    // (review of #2930, LOW-2) the mount's retarget waits for the FRONT's first pass: the shadow does not compete with
    // the board's first paint, and is still set long before the first press
    if (i === bufRef.current.front && waitFrontRef.current) { const w = waitFrontRef.current; waitFrontRef.current = null; w() }
    // ⭐ (2026-12-02, master planned 4 re-targets per press to issue 2) THE NEXT LAYER IS ISSUED BY THE REPORT THAT SETTLES
    // THE ONE ISSUED, and only when the run that issued it left a target for later (`settleKickRef`): a hidden layer's
    // every other pass (a base change, a tick) plans nothing
    if (i !== bufRef.current.front) { mirrorSoon(i); scheduleMirror(); if (N > 2 && settled) settleKickRef.current?.() }
  }))
  // each layer's view changed (its time range moved: a zoom, a pan, a range): the front's moves the shadow's
  const [viewChanged] = useState(() => (i) => { if (i === bufRef.current.front) { scheduleMirror(); if (N > 2) retargetKickRef.current?.() } })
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
  const lastTypedRef = useRef(null)   // (plan 2.4) the last typed candidate a pane was moved to
  const tfBarRef = useRef(tfBar)
  tfBarRef.current = tfBar
  useEffect(() => {
    if (!eligible || !slotOk || !frontSym) return undefined
    let alive = true
    let pending = null
    let nextTimer = 0   // (one layer at a time) the wait for the issued layer's report before the next is issued anyway
    let typedTimer = 0  // the re-plan at the expiry of the typed name the last plan was made under (one per widget)
    let more = false    // the last run left a target for the next one (its layer's report issues it: settleKickRef)
    // (returns true when it issued a re-target: it then holds the page's re-target lane until its layers report)
    const run = (urgent = false) => {
      if (!alive) return false
      const b = bufRef.current
      const base = pressRef.current   // the press this re-target is planned under (overlayWrite)
      const f = b.syms[b.front]
      const ftf = b.tfs[b.front]
      // (lane C, PR 2.1) the row ahead at the front's timeframe, or (no list) the front's symbol at its habitual next one
      // (review of #3008, F4) never in change-date mode: a timeframe press there never flips ('tf-replay')
      const habit = ftf != null && !cutoffRef.current ? habitualTfs(String(ftf), { k: 2, available: Array.isArray(tfBarRef.current) ? tfBarRef.current : null }) : []
      // (plan 2.4) the first N-1 targets; a TYPED retarget (urgent) moves ONE pane, and with three layers never the pane
      // holding the previous candidate: kept until the new one reports (its report kicks the full retarget)
      // ⭐ (P1, owner: memory is cheaper than slowness) a heavy front (zoomed out, a custom timeframe) KEEPS both hidden
      // panes: the third layer exists only on 8 GB+ desktops (thirdLayerOn), and the hidden passes run after the front's
      // paint (the retarget is scheduled afterPaint) in their own task (`promptUntil`). frontTooHeavyForThird stays as the
      // measured fallback's test (HEAVY_FRONT_ONE_PANE), off.
      let heavy = false
      if (N > 2 && HEAVY_FRONT_ONE_PANE) { try { heavy = frontTooHeavyForThird((panes ? panes() : [])[b.front]?.getDateMeta?.(), ftf) } catch { heavy = false } }
      const n = heavy ? 1 : N - 1
      // (E1) the front in the OTHER session, on an intraday front, never at a date or in replay
      // (review F2) and only for a member who uses the toggle (doubleBuffer.sessionWanted): else today's targets exactly
      const otherExt = extOn && sessionWanted() && b.ext != null && sessionTf(ftf) && !cutoffRef.current && !anchorRef.current ? !b.ext : null
      // (2026-12-02) the row the pointer rests on, only once its bars are HELD (as a typed ticker is named only on rows that
      // cover): a cold row is never rendered hidden for a pointer
      let hover = null
      try { const h = hoverNextFor(f); if (h && barsNowFor({ sym: h, tf: ftf, ext: !!b.ext })?.length) hover = h } catch { hover = null }
      // (the timeframe walk) never in change-date mode: no timeframe target is named there at all (`habit` above)
      // ⛔ (review of #3713, F1) A TYPED CANDIDATE ENDS THE WALK ORDER: the member is typing a symbol, and the typed name
      // must lead the targets (the urgent re-target below prepares it in the keystroke's task)
      const typed = typedLeadsFor(f, b)
      const typedSym = typed.sym
      // ⭐ (2026-12-02, rig 46990435020: B's first-lap 1h press refused 4 of 4, 920-1522 ms) ...BUT ONLY A NAME TYPED AFTER
      // THE WALK STARTED. A selection leaves its typed name standing for TYPED_NEXT_MS (ChartPane, re-check of #3723), so a
      // member who typed X on S, went to X and came back to S, then walked S's timeframes within 15 s, had the rows at the
      // current timeframe staged instead of the next timeframe. The timeframe press is the newer intent: with a name
      // published BEFORE the press that set `tfLeft` the walk order stands (the name is still the row ahead, after the
      // timeframes). A name published at or after it leads, as #3713 F1 rules (the same ms counts as after).
      // ⛔ (review of #3785) ONE RULE (typedLeadsFor), read here and by the publish gate below that runs the urgent re-target
      const typedAt = typed.at
      const typedLeads = typed.leads
      // ⭐ (2026-12-02) A TYPED NAME EXPIRES WITH NOTHING TO TELL: the plan made under it would stand until the next press or
      // publish. One re-plan at its expiry (one timer per widget: re-armed by each plan made under a standing name, cleared
      // by a plan made under none and by the effect's cleanup). The re-plan reads no name: the list or walk order.
      clearTimeout(typedTimer); typedTimer = 0
      if (typedAt != null) typedTimer = setTimeout(() => { typedTimer = 0; if (alive) schedule() }, Math.max(0, typedAt + TYPED_NEXT_MS - Date.now()) + TYPED_EXPIRY_PAD_MS)
      const listed = shadowTargetsFor(f, ftf, habit, n, otherExt, hover, cutoffRef.current || typedLeads ? null : b.tfLeft ?? null)
      // ⭐ (2026-12-02, the date layer) THE DATE BEING TYPED: the front's symbol and timeframe at that date, on a widget
      // with three hidden layers, first in line (Go is the press being made). Never in change-date mode, never for the
      // date the widget is already at, and (as the walk, #3713 F1) never while a typed name LEADS (typedLeadsFor: a name
      // older than the walk does not)
      const dd = dateDraftRef.current
      const dateT = dateLayerOn() && n >= 3 && !typedLeads && dd && !cutoffRef.current && dd !== (anchorRef.current || null) && anchorOfKey(dd) ? { sym: f, tf: ftf, anchor: dd } : null
      const full = dateT ? [dateT, ...listed.slice(0, n - 1)] : listed
      // (review of #3744) the layers HOLDING the first two targets are hot: their feed keeps the short gap
      // (boardVisibility `vis.hot`); a layer this run re-targets is marked below, by its target
      markHot(handles, b, full)
      if (heavy) {
        // keep the pane holding the one target (or the first holding anything); every other hidden pane goes
        const hid = hiddenOf(b)
        const holdsT = (i) => full[0] && b.syms[i] === full[0].sym && String(b.tfs[i]) === String(full[0].tf) && (b.exts[i] ?? null) === (full[0].ext ?? null) && (b.anchs[i] ?? null) === (full[0].anchor ?? null)
        const keep = hid.find(holdsT) ?? hid.find((i) => b.syms[i] != null)
        const drop = hid.filter((i) => b.syms[i] != null && i !== keep)
        if (drop.length) {
          for (const i of drop) reportsRef.current[i] = null
          startTransition(() => setOvl(overlayWrite(base, (x) => {
            if (x.front !== b.front) return x
            const syms = x.syms.slice()
            const exts = x.exts.slice()
            const anchs = x.anchs.slice()
            for (const i of drop) { syms[i] = null; exts[i] = null; anchs[i] = null }
            return { ...x, syms, exts, anchs }
          })))
        }
      }
      // (review of #3008, F4) under a replay cutoff a hidden pane still on the front's own symbol (a habitual timeframe
      // loaded before change-date mode) is dropped: it can never be flipped to there
      if (cutoffRef.current) {
        const own = hiddenOf(b).filter((i) => b.syms[i] != null && b.syms[i] === f)
        if (own.length) {
          for (const i of own) reportsRef.current[i] = null
          startTransition(() => setOvl(overlayWrite(base, (x) => {
            if (x.front !== b.front) return x
            const syms = x.syms.slice()
            const exts = x.exts.slice()
            const anchs = x.anchs.slice()
            for (const i of own) if (syms[i] === f) { syms[i] = null; exts[i] = null; anchs[i] = null }
            return { ...x, syms, exts, anchs }
          })))
        }
      }
      const avoid = urgent && N > 2 ? lastTypedRef.current : null
      // ⭐ (2026-12-02, owner ruling) ONE HIDDEN LAYER AT A TIME, the most likely press first: the first target no layer
      // holds (the row ahead after a press). Its chart's report kicks the next (retargetKickRef), so two hidden charts
      // never render in the same stretch after a press, and a layer already on a target (the old front: the row behind)
      // is never moved.
      const last = lastFrontRef.current
      // (review of #3713, F1) the urgent re-target moves a layer to THE TYPED SYMBOL and to nothing else: never to
      // whatever leads the targets (a timeframe of the front's own symbol would be rendered hidden in a keystroke's task,
      // outside the lane, and recorded as the typed candidate)
      const all = urgent ? null : planRetarget(b, full, avoid, full, last)
      const first = urgent ? full.filter((tg) => typedSym && tg.sym === typedSym).slice(0, 1) : all.slice(0, 1).map(([, tg]) => tg)
      // a target left for after this one's report (an urgent one is followed by the full re-target, as ever)
      more = urgent || all.length > 1
      const targets = first
      if (!targets.length) return false
      const plan = planRetarget(b, targets, avoid, full, last)
      if (!plan.length) return false
      if (urgent) lastTypedRef.current = targets[0].sym
      for (const [i, tg] of plan) {
        // ⛔⛔ (review of #3704, F1) THE LAYER'S REPORT GOES WHEN THE RE-TARGET IS ISSUED, never later. The report proves
        // what the canvas drew, not what the chart COMPONENT holds: the re-target is a transition, and React renders the
        // layer's chart with the NEW symbol before it commits (a render it may discard). StockChart and ChartPane write
        // refs while rendering (the live symbol, the tick handler, the drawings' symbol), and those survive a discarded
        // render. A press flipping to this layer as its OLD row would show the old row's candles while ticks, the
        // crosshair and drawings used the new row's refs. From here the layer is flippable to nothing until its chart
        // reports again.
        issuedRef.current[i] = holdFor(i, tg, b)
        reportsRef.current[i] = null
        timesRef.current.report[i] = null   // (its `set` time is stamped when the retarget COMMITS: LOW-4, below)
        timesRef.current.ask[i] = _now()
        // (lane C) the layer's FIRST pass of its new row is rendered in its own task, not left for idle time
        handles[i].promptUntil = _now() + RETARGET_PROMPT_MS
        handles[i].hot = hotTarget(full, tg)
      }
      retargetWantRef.current = plan.map(([i, tg]) => ({ s: i, sym: tg.sym, tf: tg.tf, ext: tg.ext ?? null, anch: tg.anchor ?? null }))
      noteRetarget()
      const set = () => setOvl(overlayWrite(base, (x) => {
        // the plan is made again on the state the write lands on: a layer it moves instead of the planned one is held
        // the same way. ⛔ A planned layer it no longer moves STAYS held: an earlier pass of this transition may have
        // rendered its chart with the issued row.
        const p2 = x.front !== b.front ? [] : planRetarget(x, targets, avoid, full, last)
        // (idempotent: a second run of this updater finds the hold it wrote and leaves it)
        // ⛔ (review of #3711, L1) ...but a hold found there that is HEALING (its layer's nonce render is on its way) is
        // this re-target's from here on: the nonce commit must not end it while this transition may render the layer with
        // the issued row (it ends, as any hold, on the issued row's report or this re-target's commit)
        for (const [j, tg] of p2) {
          if (plan.some(([i]) => i === j)) continue
          if (takeHold(issuedRef.current, j, tg, () => holdFor(j, tg, x))) { reportsRef.current[j] = null; timesRef.current.report[j] = null }
        }
        if (!p2.length) return x
        const syms = x.syms.slice()
        const tfs = x.tfs.slice()
        const exts = x.exts.slice()
        const anchs = x.anchs.slice()
        for (const [i, tg] of p2) { syms[i] = tg.sym; tfs[i] = tg.tf; exts[i] = tg.ext ?? null; anchs[i] = tg.anchor ?? null }
        return { ...x, syms, tfs, exts, anchs }
      }))
      // ⭐ (lane C, typed Enter: 'shadow-other-row' was most refusals with the data already in memory) a TYPED next symbol
      // retargets URGENTLY: not a transition the next keystroke's render abandons, not after another frame. The same
      // candidate published again holds already (no restart); only a new candidate moves the layer.
      // ⛔ (review of #3719, L2) the urgent write is no transition, and its updater may move NOTHING (the state it lands on
      // already differs): then neither `buf` nor `retPending` changes, and the hold issued above would wait for the next
      // press to be healed. The kick makes the heal effect look again in this same render batch.
      if (urgent) { set(); setHealKick((k) => k + 1) }
      else startRet(set)
      // ⛔ (2026-12-02) ONE AT A TIME NEVER MEANS NONE: the next target is issued by this layer's report, and a chart that
      // never reports (no bars, a slow first page) would keep the others empty. After RETARGET_NEXT_MS it is issued anyway.
      // (2026-12-02) only when a target is left: the last one's lost report leaves nothing to issue
      // ⛔ (#3753 review, 5) an URGENT (typed) run keeps a fallback already armed, or arms one: its own report may never
      // come either, and the full re-target that follows it is issued by that report (or by this timer)
      if (urgent) {
        if (N > 2 && !nextTimer) nextTimer = setTimeout(() => { nextTimer = 0; if (alive) schedule() }, RETARGET_NEXT_MS)
      } else {
        clearTimeout(nextTimer); nextTimer = 0
        if (N > 2 && more) nextTimer = setTimeout(() => { nextTimer = 0; if (alive) schedule() }, RETARGET_NEXT_MS)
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
    settleKickRef.current = () => { clearTimeout(nextTimer); nextTimer = 0; if (more) schedule() }
    // (review F2) the member's first toggle, or the pointer over the session control: retarget (the session layer)
    const offUse = extOn ? subscribeSessionUse(() => { if (sessionWanted()) schedule() }) : null
    if (!firstRetargetRef.current && !reportsRef.current[bufRef.current.front]) waitFrontRef.current = schedule
    else schedule()
    firstRetargetRef.current = true
    const offScan = subscribeScanNeighbors((c) => {
      if (c !== String(frontSym).toUpperCase()) return
      // a typed next symbol (publishTypedNext, each keystroke's top candidate): at once, in this task (outside the lane:
      // one layer, the press the member is typing); a list's rows: after the frame, through the lane, as before
      // ⛔ (review of #3785) only a typed name that LEADS (typedLeadsFor, the rule run() plans by): a name older than the
      // walk, still standing, is the row ahead after the timeframes, and a publish (a list republished, the pointer's
      // row) re-plans through the lane like any other, never issuing that name urgently ahead of the walk's timeframes
      if (typedLeadsFor(c, bufRef.current).leads && firstRetargetRef.current && reportsRef.current[bufRef.current.front]) {
        if (pending) pending()
        pending = null
        // (typed top-2) the TOP candidate at once, in this task, as before. The second one never here: it is issued by
        // the top one's report (retargetKickRef), or, when the top one is held already, by the ordinary schedule: after
        // the paint, the page input-quiet, through the lane. A keystroke never waits on it.
        if (!run(true)) schedule()
      } else schedule()
    })
    return () => {
      alive = false; clearTimeout(nextTimer); clearTimeout(typedTimer); typedTimer = 0; if (pending) pending(); pending = null; waitFrontRef.current = null; retargetKickRef.current = null; settleKickRef.current = null; offScan(); if (offUse) offUse()
      // ⛔⛔ (lead ruling 2026-12-02) THE HOLDS OUTLIVE THE RE-TARGET THAT ISSUED THEM. A press re-plans, and the re-target
      // it abandons never commits: its layer keeps the old row, its props never change, so its chart never re-renders,
      // yet React may already have rendered it with the issued row (refs written while rendering). Such a layer reports
      // nothing and flips to nothing ('shadow-abandoned') until it is re-targeted and that re-target commits.
      for (const h of issuedRef.current) if (h) h.abandoned = true
      retargetWantRef.current = null; cancelRetarget(owner)
    }
  }, [eligible, slotOk, frontSym, frontTf, cutoff, N, owner, buf.ext, extOn ? anchor : null, dateLayerOn() ? dateDraft : null, dateLayerOn() ? anchor : null])   // (F4) entering or leaving change-date mode retargets; (E1) so does the front's session (and, with the session flip, a date)

  // (review of #2930, LOW-4) a layer's `set` time is when its new row COMMITS (the retarget's transition), not when the
  // retarget asked for it
  const leftRowRef = useRef([])   // per hidden layer: the row its last committed re-target left
  const prevSymsRef = useRef(buf.syms)
  const prevTfsRef = useRef(buf.tfs)
  const prevExtsRef = useRef(buf.exts)
  const prevAnchsRef = useRef(buf.anchs)
  const prevAnchRef = useRef(buf.anch)
  useLayoutEffect(() => {
    const was = prevSymsRef.current
    prevSymsRef.current = buf.syms
    const wasTfs = prevTfsRef.current
    prevTfsRef.current = buf.tfs
    const wasExts = prevExtsRef.current
    prevExtsRef.current = buf.exts
    const wasAnchs = prevAnchsRef.current
    prevAnchsRef.current = buf.anchs
    const wasAnch = prevAnchRef.current
    prevAnchRef.current = buf.anch
    for (const i of IDX) {
      // (review of #3722, F2) a forced date that became null because the widget is AT it now (anchFollowing) moved nothing:
      // the layer's chart props are the same, so it renders nothing, and a hold issued for it must wait on a report
      const anchMovedI = buf.anchs[i] !== wasAnchs[i] && !(buf.anchs[i] == null && anchFollowing(wasAnchs[i], buf.anch) == null)
      const moved = buf.syms[i] !== was[i] || buf.tfs[i] !== wasTfs[i] || buf.exts[i] !== wasExts[i] || anchMovedI
      if (i !== buf.front && buf.syms[i] != null && moved) timesRef.current.set[i] = _now()
      // the re-target COMMITTED (or the layer is the front): from here the flip rule's own row checks refuse a late pass
      // of the old row ('sym' / 'tf' / 'session'), and the layer's chart reports the row it is set to
      if (moved || i === buf.front) issuedRef.current[i] = null
      // ⛔ (2026-12-02) ...AND A REPORT THAT IS NOT OF THE ROW IT IS NOW SET TO GOES WITH THE COMMIT. The issue cleared the
      // layer's report, but a hold that ended in between (the nonce heal, on a re-target that looked abandoned) gives the
      // layer its old row's report back, and this commit of the same re-target skipped the clear. The row it left is
      // remembered (the reporter drops that row's late passes), and the layer's prompt window starts again HERE: the
      // commit can come seconds after the issue, and the new row's first pass is drawn after the commit.
      if (moved && i !== buf.front) {
        // (merged with the date layer: dateHold H4) and the DATE it was drawn at (its forced one, else the widget's then):
        // a re-target to the same symbol and timeframe at another date left that row at the old date only
        leftRowRef.current[i] = was[i] != null ? { sym: was[i], tf: wasTfs[i], ext: wasExts[i] ?? null, anchor: wasAnchs[i] != null ? anchKeyOf(wasAnchs[i]) : (wasAnch ?? null) } : null
        if (buf.syms[i] != null) {
          const rep = reportsRef.current[i]
          // (Edge A, as the hold's own test) when the SYMBOL moved, a report of the new symbol is the new chart's whatever
          // timeframe it resolved (an economic series): the flip rule answers for the timeframe
          const symMoved = String(was[i] || '').toUpperCase() !== String(buf.syms[i]).toUpperCase()
          if (rep && !reportNamesRow(rep, buf, i, buf.anch ?? null, symMoved)) { reportsRef.current[i] = null; timesRef.current.report[i] = null }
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
      // (review of #3722) ...and at the date it is committed to (reportNamesRow: the forced one, else the widget's)
      if (w && !reportsRef.current[i] && reportNamesRow(w.report, buf, i, anchorRef.current)) { reportsRef.current[i] = w.report; timesRef.current.report[i] = w.at }
    }
    if (freed) { scheduleMirror(); retargetKickRef.current?.() }   // (reviewer, d) the passes dropped meanwhile skipped both
  }, [nonces])   // eslint-disable-line react-hooks/exhaustive-deps -- reads the commit's own buf

  // ⭐ (E1) A TICK AFTER THE SESSION LAYER WAS PREPARED: its feed is muted while hidden (a re-render waits in idle time),
  // so its report holds the bars the store gave BEFORE the tick, and the flip is refused ('stale'): never a frame missing
  // the latest tick. The widget calls this in the toggle's click, BEFORE the settings write: when the press would be
  // refused 'stale' only, and would flip were the layer current, the waiting re-render runs now (flushSync: committed and
  // reported before this returns); the press is then decided by the unchanged proof.
  // the settings the press will write (what the decision compares the session layer's with): the toggle's own write
  const canvasRef = useRef(canvas)
  canvasRef.current = canvas
  const [beforeSession] = useState(() => (nextExt) => {
    try {
      const b = bufRef.current
      if (!extOn || !eligibleRef.current || b.ext == null || !!nextExt === b.ext || !sessionTf(b.tfs[b.front])) return false
      const sym0 = b.syms[b.front]
      const ask = (o) => decideRef.current(sym0, b, slotOkRef.current, sessionToggleWrite(canvasRef.current, !!nextExt), cutoffRef.current, anchorRef.current, null, { wantExt: !!nextExt, ...o })
      const r = ask()
      if (r.d.flip || r.d.why !== 'stale' || !hasPendingCurrent(handles[r.s])) return false
      if (!ask({ asIfCurrent: true }).d.flip) return false
      let ran = 0
      runSyncPass(() => flushSync(() => { ran = flushCurrentNow(handles[r.s]) }))
      const after = ran > 0 ? ask() : null
      noteFreshen(ran > 0, !!(after && after.d.flip), 'ext')
      return ran > 0
    } catch { return false }
  })
  // ⭐ (review of #3744, F1) THE TIMEFRAME PRESS GETS THE SAME. It is decided while rendering and had no freshener: a
  // hidden timeframe layer holds the FRONT's (live) symbol, and one whose re-render waits was refused 'stale'. The
  // widget calls this in the press (the timeframe bar's click, the key), BEFORE the timeframe is written: refused
  // 'stale' only, a re-render waiting, and it would flip were the layer current: that re-render runs now (flushSync:
  // committed and reported before this returns), and the press is then decided by the unchanged proof.
  const [beforeTf] = useState(() => (nextTf) => {
    try {
      const b = bufRef.current
      if (!eligibleRef.current || nextTf == null || String(nextTf) === String(b.tfs[b.front])) return false
      const sym0 = b.syms[b.front]
      const ask = (o) => decideRef.current(sym0, b, slotOkRef.current, settingsRef.current, cutoffRef.current, anchorRef.current, String(nextTf), o)
      const r = ask()
      if (r.d.flip || r.d.why !== 'stale' || !hasPendingCurrent(handles[r.s])) return false
      if (!ask({ asIfCurrent: true }).d.flip) return false
      let ran = 0
      runSyncPass(() => flushSync(() => { ran = flushCurrentNow(handles[r.s]) }))
      const after = ran > 0 ? ask() : null
      noteFreshen(ran > 0, !!(after && after.d.flip), 'tf')
      return ran > 0
    } catch { return false }
  })

  return useMemo(() => ({ on: eligible, syms: buf.syms, tfs: buf.tfs, exts: buf.exts, anchs: buf.anchs, pins: buf.pins, stores, extOn, front: buf.front, layers: N, renderNonces: nonces, handles, reporters, viewChanged, focusFront, beforeSession, beforeTf }),
    [eligible, buf, stores, extOn, N, nonces, handles, reporters, viewChanged, focusFront, beforeSession, beforeTf])
}

/**
 * (review of #3711, L1) Layer `j` is re-targeted to `tg` by an overlay updater (which React may run twice). A hold it
 * already has for that very row is KEPT (the same object, its stashed report with it) and returns false; but it is no
 * longer `healing`: a nonce render on its way must not end a hold a live re-target now owns. Any other state: a new
 * hold from `make()`, true (the caller clears the layer's report).
 */
export function takeHold(holds, j, tg, make) {
  const h = holds[j]
  if (h && h.sym === tg.sym && String(h.tf) === String(tg.tf) && h.ext === (tg.ext ?? null) && (h.anch ?? null) === (tg.anchor ?? null)) { h.healing = false; h.issues = (h.issues || 0) + 1; return false }
  holds[j] = make()
  return true
}

/** Is `r` a pass of the row layer `i` LEFT at its last committed re-target (`left`, at the date `left.anchor` when it
 *  names one: null the present; absent, any date), and not of the row it is set to now (at the widget's date `anchorNow`:
 *  reportNamesRow)? */
export function reportOfLeftRow(r, left, b, i, anchorNow = null) {
  if (!r || !left || left.sym == null) return false
  const ofLeft = String(r.sym || '').toUpperCase() === String(left.sym).toUpperCase() && String(r.tf) === String(left.tf) && (left.ext == null || !!r.ext === left.ext)
    && (left.anchor === undefined || (r.anchor || null) === (left.anchor || null))
  return ofLeft && !reportNamesRow(r, b, i, anchorNow)
}
/** Does the report `r` name the row layer `i` is set to in `b` (its symbol, its timeframe, its forced session and its
 *  date: the forced one, ANCHOR_PRESENT reporting none, else the widget's `anchorNow`)? `anyTf`: any timeframe (a
 *  re-target that moved the symbol: the new chart's report whatever timeframe it resolved).
 *  ⛔ (review of #3722, F1) a layer following the widget is at the WIDGET's date, not at any date: the old chart's pass at
 *  the date it was held at, straddling a date-only re-target's commit, names the same symbol and timeframe. */
export function reportNamesRow(r, b, i, anchorNow = null, anyTf = false) {
  if (!r || !b || b.syms[i] == null) return false
  const v = b.anchs?.[i] ?? null
  return String(r.sym || '').toUpperCase() === String(b.syms[i]).toUpperCase() && (anyTf || String(r.tf) === String(b.tfs[i]))
    && (b.exts?.[i] == null || !!r.ext === b.exts[i])
    && (r.anchor || null) === (v != null ? anchKeyOf(v) : (anchorNow || null))
}

/** (one hidden layer at a time) how long the next target waits for the issued layer's report before it is issued anyway. */
export const RETARGET_NEXT_MS = 700

/** (2026-12-02) The press's stage clocks, ms before `now` (null: never): the hidden layer `s` last re-target issued (`sinceAsk`),
 *  committed (`sinceSet`), reported (`sinceReport`); the widget's re-target scheduled (`sinceSched`); the press before. */
/** ⭐ (2026-12-02, rig 46990435020; review of #3785: ONE rule, read by the plan AND by the publish gate) The typed name
 *  standing for front `f` (`sym`, published at `at`, Date.now clock) and whether it LEADS the plan: a name published BEFORE
 *  the timeframe press that set the walk (`tfLeftAt`) does not (the press is the newer intent); one published at or after
 *  it does (#3713 F1: the same ms counts as after); with no walk, any standing name leads. */
export function typedLeadsFor(f, b) {
  const sym = typedNextFor(f)
  if (!sym) return { sym: null, at: null, leads: false }
  const at = typedNextAt(f)
  return { sym, at, leads: !(b && b.tfLeft && b.tfLeftAt != null && at != null && at < b.tfLeftAt) }
}

function clocks(t, s, now) {
  const ms = (v) => (v != null ? Math.round(now - v) : null)
  return { sinceSet: ms(t.set[s]), sinceReport: ms(t.report[s]), sinceAsk: ms(t.ask[s]), sinceSched: ms(t.sched), sincePress: ms(t.press) }
}

/** (plan 2.4) Which hidden layers take which targets: `[[layer, target], ...]`, nothing for a layer already holding a
 *  target. The free layers are those holding none of `targets`, taken in this order: empty; holding nothing wanted; holding
 *  a lower-priority target of `full` (the whole list) before a higher one; holding `avoid` (the previous typed candidate,
 *  kept until the new one reports) last.
 *  `last` (review of #3704, F3): the layer that was the front before the last flip. Among free layers of EQUAL rank it is
 *  taken last: a re-target can run before the list has published the new centre's rows, and that layer is the row behind,
 *  fully drawn and free to keep. */
/** How many of the first targets make their layer HOT (the row ahead and the next most likely press). */
export const HOT_TARGETS = 2
// (the date layer, merged with #3744) a layer at another date holds another target: the anchor is part of it
const sameTarget = (a, b) => !!a && !!b && a.sym === b.sym && String(a.tf) === String(b.tf) && (a.ext ?? null) === (b.ext ?? null) && (a.anchor ?? null) === (b.anchor ?? null)
/** Is `tg` one of the first HOT_TARGETS of `full`? */
export function hotTarget(full, tg) { return (full || []).slice(0, HOT_TARGETS).some((x) => sameTarget(x, tg)) }
/** Mark every hidden layer's handle: hot when the row it holds is one of the first HOT_TARGETS. */
export function markHot(handles, b, full) {
  for (let i = 0; i < b.syms.length; i++) {
    if (!handles[i]) continue
    handles[i].hot = i !== b.front && b.syms[i] != null && hotTarget(full, { sym: b.syms[i], tf: b.tfs[i], ext: (b.exts && b.exts[i]) ?? null, anchor: (b.anchs && b.anchs[i]) ?? null })
  }
}

export function planRetarget(b, targets, avoid = null, full = targets, last = null) {
  const hidden = b.syms.map((_, i) => i).filter((i) => i !== b.front)
  // (E1) and the forced session (`b.exts`; a target's `ext`, absent: the widget's)
  // (the date layer) and the forced date (`b.anchs`; a target's `anchor`, absent: the widget's)
  const holds = (i, tg) => b.syms[i] === tg.sym && String(b.tfs[i]) === String(tg.tf) && ((b.exts && b.exts[i]) ?? null) === (tg.ext ?? null)
    && ((b.anchs && b.anchs[i]) ?? null) === (tg.anchor ?? null)
  const missing = targets.filter((tg) => !hidden.some((i) => holds(i, tg)))
  const rank = (i) => {
    if (b.syms[i] == null) return 0
    if (avoid && b.syms[i] === avoid) return 1000
    const k = full.findIndex((tg) => holds(i, tg))
    return k < 0 ? 1 : 10 + (full.length - k)
  }
  const free = hidden.filter((i) => !targets.some((tg) => holds(i, tg))).sort((x, y) => (rank(x) - rank(y)) || ((x === last ? 1 : 0) - (y === last ? 1 : 0)) || (x - y))
  const out = []
  for (let k = 0; k < missing.length && k < free.length; k++) out.push([free[k], missing[k]])
  return out
}
