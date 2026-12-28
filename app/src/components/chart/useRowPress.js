// app/src/components/chart/useRowPress.js
//
// ⭐⭐ (2026-12-28, the chart-speed sprint, lane 5 "Every chart screen") THE PRESS PATH OF A LIST'S ROW, ONE FOR EVERY LIST. A row
// click is instant only when the charts' hidden layer already holds that row (chart/useDoubleBuffer), and it can hold only a row
// somebody NAMED before the press. The watchlist names the row a mouse rests on and the row a press goes down on, with the
// guards its measurements earned; the code lived inside pages/Watchlists.jsx, so the Charts page and the breadth drill had it and
// no other list did (live, 2026-12-28: the screener board's 15 graded row presses, none flipped, 'shadow-other-row' on each; the
// Themes widget's clicks 92 ms against 32 for its arrows). Moved here as it was; the watchlist, the Themes widget and the
// screener's Results list call it.
//
// WHAT IT COSTS. A row the pointer rests on: one prepared chart per linked chart (the hidden layers there already, re-aimed; none
// is made), and the row's hover warm (barsWarm prefetchBarOnIntent: at most one bars read per linked timeframe, none for a row
// the device holds). A pointer crossing rows names none. The watchlist's rows ask for the bars of every row crossed, as they
// did; a list heard by `useListPointer` asks only for a row the pointer stayed on.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { flushSync } from 'react-dom'
import { pressPreRenderAllowed, timePressRender } from './boardVisibility'
import { pressChartsFor, pressPreRenderFits, PRESS_RENDER_MAX_CHARTS, pressStepFits, stageRowPrep, stagedRowFor, cancelRowPrep, runRowPrepStep, markPressTargets, slowPressDevice, noteRowRest } from './pressBoard'
import { publishTypedNext, typedNextFor } from './neighborFrames'
import { prefetchBarOnIntent } from '../../utils/barsWarm'
import { afterPaint } from '../../utils/afterPaint'
import { lastPress, ensurePressClock, PRESS } from '../../lib/pressClock'

/** (onRowHoverRest) how long a mouse rests on a row before it names that row the charts' next symbol; and how long after
 *  a key no rest does (an arrow walk scrolls rows under a still pointer). */
export const ROW_HOVER_REST_MS = 80
export const ROW_HOVER_KEY_QUIET_MS = 1000
/** (onRowHoverRest, a measured slow device: pressBoard.slowPressDevice, or a big board: pressBoard PRESS_RENDER_MAX_CHARTS) a
 *  mouse STILL on a row this long names it (each move of
 *  ROW_HOVER_STILL_PX or more starts it again); the plain rest (ROW_HOVER_REST_MS from entering) stands behind it. */
export const ROW_HOVER_STILL_MS = 25
export const ROW_HOVER_STILL_PX = 4
/** (onRowPress) the row's warm at a press: no debounce (barsWarm prefetchBarOnIntent; a hover's wait still pending is taken
 *  over, never run twice). */
export const ROW_PRESS_INTENT = Object.freeze({ delay: 0 })
/** (useListPointer) how long a mouse is on a row before its bars are asked for: the hover's own debounce (prefetchBarOnIntent),
 *  held here instead, where leaving the row ends it. */
export const ROW_HOVER_WARM_MS = 120
// the page's one press clock (lib/pressClock.js: a key, a pointer press or the wheel), never a listener of this module's
// own (keyListenerCensus.test.js). A wheel scroll moves rows under a still pointer exactly as an arrow walk does.
ensurePressClock()
// (onRowPress, an overdue rest) the presses that make the key-quiet window, less the pointer press being handled now
const PRESS_BUT_POINTER = PRESS.filter((t) => t !== 'pointerdown')

/**
 * The row handlers of one list. `center()`: the symbol the list's charts show now. `tfs()`: the timeframes they show (each
 * row's bars are warmed on every one). Both are read when the pointer moves or presses, never in a render. `shown`: the charts'
 * symbol as this render saw it, for a host that has no store to follow it by (a row's name is withdrawn once it changes);
 * undefined: the host runs `dropRowName` itself.
 * Every function returned is stable for the list's life. `clickCame()`: call it first in the row's click.
 */
export function useRowPress({ center, tfs, shown = undefined }) {
  const io = useRef({ center, tfs })
  useLayoutEffect(() => { io.current = { center, tfs } })
  // (onRowPress) the cancel of a press's pre-render still waiting for the press's paint; (onRowHoverRest) the rest's timer and
  // the row the mouse is on ({ sym, at, movedAt, slow, x, y })
  const pressNameRef = useRef(null)
  const hoverRestRef = useRef(0)
  const hoverRef = useRef(null)
  const clickCame = useCallback(() => {
    // ⭐ (2026-12-14, the low-end rig's CPU profiles: the press's after-paint pre-render ran INSIDE the click's window, 8.6-12.4
    // ms of work after the click had arrived) THE CLICK HAS COME: a press pre-render still waiting for the press's paint is
    // dropped here, whether or not the switch has committed yet (`hubSym` may still read the old centre). The click is the
    // switch: flipped or normal, nothing drawn for the press can help it now.
    if (pressNameRef.current?.() === true) noteRowRest('clickDrop')
    pressNameRef.current = null
  }, [])
  // (the pointer MOVING over a row, `x` given, names nothing: only the row's intent warms its bars)
  const onRowIntent = useCallback((sym, x) => {
    if (!sym || x !== undefined) return
    for (const tf of io.current.tfs()) prefetchBarOnIntent(sym, tf)
  }, [])
  // ⚡ (2026-12-04, the owner's board: a click's flip was followed IN ITS OWN FRAME by a full draw of another row, frame
  // 24-31 ms -> 45-57 ms) A NAME A ROW PUBLISHED IS CONSUMED WHEN THE CHARTS LEAVE ITS CENTRE. A press (or a resting mouse)
  // names its row the next symbol of the symbol shown (`publishTypedNext`, the typed door), and that name stood
  // TYPED_NEXT_MS (15 s): when the old centre came back to the front inside it, the stale name took the hidden layer to
  // the row pressed seconds ago through the typed door's URGENT path, in the click's own task (useDoubleBuffer: a list
  // publish with a typed name standing re-targets at once), instead of the list's rows after the paint. So once the
  // charts' symbol is no longer the centre a row named from, that name is withdrawn (only if it is still the one standing:
  // a typed search may have named another since).
  const rowNamedRef = useRef(null)   // { center, sym }: the last name a row published
  // ⭐⭐ (2026-12-13, pressBoard stageRowPrep) `staged`: a board of more than PRESS_RENDER_MAX_CHARTS linked charts prepares
  // the row ONE CHART PER TASK (each chart queues its re-target), never all of them in the publishing task
  const nameRowNext = useCallback((center, sym, { staged = false, prompt = false } = {}) => {
    stageRowPrep(center, staged ? sym : null, { prompt })
    publishTypedNext(center, sym, { row: true })
    rowNamedRef.current = { center, sym }
  }, [])
  // run when the charts' symbol changes: by a child that follows the list's hub (Watchlists: <SelectionEffect store={hub}
  // run={dropRowName}>), or here for a host that hands its charts' symbol (`shown`)
  const dropRowName = useCallback(() => {
    const n = rowNamedRef.current
    if (!n) return   // (runs on a change of the charts' symbol: they have left the centre the name was published from)
    rowNamedRef.current = null
    cancelRowPrep()   // (a staged preparation for that centre: moot from here)
    if (typedNextFor(n.center) === String(n.sym).toUpperCase()) publishTypedNext(n.center, null)
  }, [])
  useEffect(() => { if (shown !== undefined) dropRowName() }, [shown, dropRowName])
  // A mouse press on a row names that row the next symbol of the charts on the symbol they show now
  // (neighborFrames.publishTypedNext, the typed ticker's door): their hidden layer moves to it in the press's own task,
  // and the click that follows ~80-120 ms later flips to it instead of drawing it in the click.
  // ⚡ (2026-12-04, the owner's board, real clicks: the pointerdown's own task ran 25-66 ms, the browser's interaction
  // 64-128 ms however fast the click's flip) THE NAMING RUNS IN A TASK OF ITS OWN, right after the press: the hidden
  // layer's urgent re-target (useDoubleBuffer: a typed name re-targets in the publishing task) drew the row INSIDE the
  // pointerdown, so nothing could paint until it was done, and Event Timing counts the press. Now the press's task only
  // schedules; the draw (~35 ms) is done well before a member's release (~100 ms). A press whose click already switched
  // the charts names nothing (the centre moved: the name would be a stale one).
  // ⚡ (2026-12-06, per-press CPU profiles, 37 presses: the zero timer ran BEFORE the pointerdown's frame, its draw took
  // up to 34 ms, and the pointerdown's own interaction read 64 ms with a handler of 0 ms) AFTER THE PRESS'S PAINT
  // (utils/afterPaint: the frame, then a task of its own), as the timeframe buttons' preparation does (useDoubleBuffer
  // prepareTf). A click that arrives while the hidden layer's split is still running finishes it (finishSplit, #4059).
  useEffect(() => () => { pressNameRef.current?.() }, [])
  const onRowPress = useCallback((sym) => {
    // ⭐⭐ (2026-12-17, the slow-PC sweep with the rest counters: 'shadow-other-row' clicks on which the resting mouse decided
    // NOTHING, neither named nor refused, though the pointer had rested 200 ms; the press's after-paint naming was dropped by the
    // click on each) A REST THAT WAS DUE BEFORE THE PRESS IS NAMED BY THE PRESS, IN ITS OWN TASK. On a busy page the rest's timer
    // (ROW_HOVER_STILL_MS) is still queued behind a long task when the pointer goes down, and the browser runs the press (an
    // input) before any timer: the press cleared the timer, and its own naming waited for a frame that came after the click.
    // The rest's own rules decide (the key-quiet window as it stood before this press), drawn here (flushSync on a slow device).
    const h = hoverRef.current
    const overdue = !!(h && hoverRestRef.current && h.sym === sym && Number.isFinite(h.dueAt) && Date.now() >= h.dueAt)
    clearTimeout(hoverRestRef.current); hoverRestRef.current = 0; hoverRef.current = null
    const cur = io.current.center()
    if (!sym || !cur || sym === cur) return
    if (overdue) {
      noteRowRest('overdue', sym)
      for (const tf of io.current.tfs()) prefetchBarOnIntent(sym, tf, ROW_PRESS_INTENT)
      pressNameRef.current?.()
      pressNameRef.current = null
      restNamesRef.current?.(h.sym, h.slow, h.still === true, { quiet: PRESS_BUT_POINTER })
      return
    }
    // ⭐⭐ (2026-12-16, the live-market sweep of 12-16: 58 of 97 late row clicks had no hidden layer on the row, so the click
    // was the normal switch, and its row's request left at the click: the hover's warm is due 120 ms after the pointer
    // entered, the press came 60 ms after it) THE PRESS WARMS ITS ROW'S BARS AT ONCE, whatever is drawn for it below: every
    // linked chart's key, the hover's own warm (prefetch.prefetchBarOnIntent: the urgent ask, the lake's frame and, in a
    // session, the tail), in a zero timer of its own (never the pointerdown's task). The click's prepare joins those
    // requests. A press that draws nothing (a busy page, #5206's budget on a slow PC) is the normal switch either way, its
    // rows on their way since the press. Network work only: nothing is rendered.
    for (const tf of io.current.tfs()) prefetchBarOnIntent(sym, tf, ROW_PRESS_INTENT)
    pressNameRef.current?.()
    pressNameRef.current = null
    // ⛔ (2026-12-13, boardVisibility PRESS_RENDER_BUDGET_MS) a page whose press draws run past the release draws NOTHING
    // at the press: the click is the normal switch at once, never one that waits behind this draw (a resting mouse's
    // name, onRowHoverRest, still prepares the row before the press)
    // ⛔ (2026-12-13, pressBoard PRESS_RENDER_MAX_CHARTS / PRESS_BUSY_WINDOW_MS) ...nor on a board where this press would
    // draw more than a few charts' hidden layers in its one task (every chart linked to the list: 85-439 ms on 4-8 charts),
    // nor on a page that just ran a long frame
    const up = String(sym).toUpperCase()
    // ⭐⭐ (2026-12-13, pressBoard stageRowPrep) ...a BIG board's press draws at most ONE chart: the row a resting mouse
    // staged keeps its queue (the layers it drew already flip), any other row is staged here; after the press's paint the
    // best-ranked chart still waiting is drawn (timed: the budget's sample), the rest wait for input quiet. #5217's busy
    // rule and #5206's budget stand: on a busy or over-budget page the press draws nothing (what the rest drew still flips).
    if (pressChartsFor(cur) > PRESS_RENDER_MAX_CHARTS) {
      const staged = stagedRowFor(cur)
      if (staged && staged !== up) cancelRowPrep()   // (the rest's row is not the one pressed: no more work for it)
      if (staged === up) markPressTargets(cur, up)     // (its prepared layers stay the press's target through the click)
      if (!pressStepFits() || !pressPreRenderAllowed()) return
      pressNameRef.current = afterPaint(() => {
        pressNameRef.current = null
        if (io.current.center() !== cur) return
        if (stagedRowFor(cur) !== up) nameRowNext(cur, sym, { staged: true })
        timePressRender(() => runRowPrepStep())
      })
      return
    }
    if (!pressPreRenderFits({ charts: pressChartsFor(cur) }) || !pressPreRenderAllowed()) return
    pressNameRef.current = afterPaint(() => {
      pressNameRef.current = null
      // (review of #3842) rendered NOW, in this task (flushSync): the hidden layer's re-target is an urgent one, and a
      // timer's update would wait at default priority, behind whatever else is queued, until the click
      // (timed: the budget's sample)
      if (io.current.center() === cur) timePressRender(() => flushSync(() => nameRowNext(cur, sym)))
    })
  }, [])
  // ⭐ (2026-12-03, members: row clicks flipped 34%, 'shadow-other-row' / 'shadow-unreported' the rest: the press leaves the
  // hidden layer ~80-120 ms before the click) A MOUSE RESTING ON A ROW (ROW_HOVER_REST_MS) names it the next symbol, as the
  // press does, so the layer is drawn before the click. Mouse only (the row arms it on pointerenter); gone on leave or a
  // press; ⛔ never within ROW_HOVER_KEY_QUIET_MS of a key (an arrow walk scrolls rows under a still pointer, and Chrome
  // then hovers them: the walk's own row ahead must stay the hidden layer's).
  // ⭐⭐ (2026-12-14, pressBoard slowPressDevice: the low-end rig at 4x, 19 of 20 clicks 'shadow-other-row', the pointer pressing
  // 60 ms after it arrived) ON A MEASURED SLOW DEVICE THE ROW IS NAMED SOONER: a mouse STILL on it for ROW_HOVER_STILL_MS (each
  // move of ROW_HOVER_STILL_PX or more starts that again, so a pointer crossing rows names none), the plain rest behind it.
  // There the press is too late to prepare anything (#5206's budget draws nothing at it): the rest is what prepares the row.
  // Its draw is timed (the budget's sample: rendered in its task, flushSync), so the page's measure stays current (a page that
  // was only busy comes back) while its presses draw nothing. (fast PC: not slow, the plain rest exactly as before: moves are
  // ignored, the draw is left at the timer's priority, untimed)
  // ⭐⭐ (2026-12-17, the slow-PC sweeps: 'shadow-other-row' row clicks 279-287 ms p90; on most of them nothing named the row
  // before the click: neither the rest nor the press (whose after-paint naming the click dropped, `clickDrop`)) ...BUT A
  // POINTER THAT MOVED ONTO THE ROW SINCE THAT KEY IS NO ARROW WALK: the quiet rule is for rows a scroll moves under a STILL
  // pointer (an arrow walk, a wheel turn: Chrome then hovers the row now under it, at the coordinates the pointer already
  // had). A member who turns the wheel and then moves to a row (the rig's list walk does exactly that) had the rest refused
  // for a second, so the click was the full switch. `ptrRef`: where the pointer was last seen on a row and when it last moved
  // there (ROW_HOVER_STILL_PX or more; a first sighting is no move); the rest names the row inside the quiet window only when
  // the pointer moved after the newest key, wheel or press (pressClock).
  const ptrRef = useRef(null)
  const restNamesRef = useRef(null)   // (onRowPress, declared above: an overdue rest)
  const notePointer = useCallback((x, y) => {
    const nx = Number(x), ny = Number(y)
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return
    const p = ptrRef.current
    if (!p) { ptrRef.current = { x: nx, y: ny, movedAt: -Infinity }; return }
    if (Math.abs(nx - p.x) < ROW_HOVER_STILL_PX && Math.abs(ny - p.y) < ROW_HOVER_STILL_PX) return
    ptrRef.current = { x: nx, y: ny, movedAt: Date.now() }
  }, [])
  useEffect(() => () => clearTimeout(hoverRestRef.current), [])
  // (the key-quiet rule above, for the name and for the warm) a key, a wheel turn or a press this recently; and has the pointer
  // moved since it?
  const keyQuiet = (quiet) => Date.now() - lastPress(quiet) < ROW_HOVER_KEY_QUIET_MS
  const movedSince = (quiet) => (ptrRef.current?.movedAt ?? -Infinity) > lastPress(quiet)
  const restNames = useCallback((sym, slow, still, { quiet = undefined } = {}) => {
    if (keyQuiet(quiet)) {
      if (!movedSince(quiet)) { noteRowRest('quiet', sym); return }
      noteRowRest('moved', sym)
    }
    const cur = io.current.center()
    if (!cur || sym === cur) return
    if (still) noteRowRest('still')
    noteRowRest('named', sym)
    // (2026-12-13, pressBoard stageRowPrep) a big board's charts prepare the row one per task (a row staged already keeps
    // its queue)
    // ⭐⭐ (2026-12-21, linked8 row clicks: 2-3 of 8 charts prepared by the click) ...AT ONCE, one chart per task (`prompt`:
    // pressBoard runs the queue as a press's, not after a paint and input quiet each), and the row's bars are asked now, as a
    // press asks them (ROW_PRESS_INTENT: no debounce; the hover's own wait is taken over, never run twice)
    if (pressChartsFor(cur) > PRESS_RENDER_MAX_CHARTS) {
      if (stagedRowFor(cur) !== String(sym).toUpperCase()) {
        for (const tf of io.current.tfs()) prefetchBarOnIntent(sym, tf, ROW_PRESS_INTENT)
        nameRowNext(cur, sym, { staged: true, prompt: true })
      }
    }
    else if (slow) timePressRender(() => flushSync(() => nameRowNext(cur, sym)))
    else nameRowNext(cur, sym)
  }, [nameRowNext])
  restNamesRef.current = restNames
  // (a row the mouse has stayed on: useListPointer has done the waiting) its bars are asked for, by the same rule: a row a scroll or
  // an arrow walk left under a pointer that never moved is not one the member chose, and nothing is asked of the server for it
  const warmRow = useCallback((sym) => {
    if (keyQuiet() && !movedSince()) return
    for (const tf of io.current.tfs()) prefetchBarOnIntent(sym, tf, ROW_PRESS_INTENT)
  }, [])
  const armRest = useCallback(() => {
    clearTimeout(hoverRestRef.current); hoverRestRef.current = 0
    const h = hoverRef.current
    if (!h) return
    const plainAt = h.at + ROW_HOVER_REST_MS
    const due = h.early ? Math.min(plainAt, h.movedAt + ROW_HOVER_STILL_MS) : plainAt
    const still = h.early && due < plainAt
    h.dueAt = due; h.still = still
    hoverRestRef.current = setTimeout(() => {
      hoverRestRef.current = 0
      if (hoverRef.current !== h) return
      hoverRef.current = null
      restNames(h.sym, h.slow, still)
    }, Math.max(0, due - Date.now()))
  }, [restNames])
  const onRowHoverRest = useCallback((sym, x, y) => {
    clearTimeout(hoverRestRef.current); hoverRestRef.current = 0
    hoverRef.current = null
    if (!sym) return
    notePointer(x, y)
    const now = Date.now()
    const slow = slowPressDevice()
    if (slow) noteRowRest('slow')
    // ⭐⭐ (2026-12-20, linked8 row clicks: 2-3 of the 8 charts were prepared by the click, so it drew the other 5-6 as normal
    // switches in its own task, 81-172 ms) ...AND A BIG BOARD'S ROW TOO (`early`): its preparation is one chart per task
    // (pressBoard stageRowPrep, ~13-16 ms a chart plus its frame), so 8 charts need ~200 ms before the click, and the plain
    // rest left only the press -> click (~70 ms) for them when the pointer pressed 60 ms after it arrived. A still pointer
    // stages the row ROW_HOVER_STILL_MS after it stopped; one crossing rows stages none (each move starts the still rest again).
    const cur = io.current.center()
    const early = slow || (!!cur && pressChartsFor(cur) > PRESS_RENDER_MAX_CHARTS)
    hoverRef.current = { sym, at: now, movedAt: now, slow, early, x: Number(x), y: Number(y) }
    armRest()
  }, [armRest, notePointer])
  const onRowHoverMove = useCallback((sym, x, y) => {
    notePointer(x, y)
    const h = hoverRef.current
    if (!h || !h.early || h.sym !== sym || !hoverRestRef.current) return
    const nx = Number(x), ny = Number(y)
    if (Number.isFinite(h.x) && Number.isFinite(h.y) && Number.isFinite(nx) && Number.isFinite(ny)
      && Math.abs(nx - h.x) < ROW_HOVER_STILL_PX && Math.abs(ny - h.y) < ROW_HOVER_STILL_PX) return
    h.x = nx; h.y = ny; h.movedAt = Date.now()
    armRest()
  }, [armRest, notePointer])
  return useMemo(() => ({ onRowIntent, warmRow, onRowPress, onRowHoverRest, onRowHoverMove, clickCame, dropRowName }),
    [onRowIntent, warmRow, onRowPress, onRowHoverRest, onRowHoverMove, clickCame, dropRowName])
}

/**
 * The rows' pointer heard ONCE, on the element that holds them, for a list whose rows are drawn by several components (or have
 * pointer handlers of their own): what a watchlist row's own handlers do (pages/Watchlists.jsx WatchRow), with the same guards.
 * A mouse only, its main button only; resting on a row names it, staying on it warms its bars, leaving it ends both waits (a
 * pointer drawn across a list asks the server for nothing). A finger names nothing; its row's bars are asked for as it lands.
 * `path`: useRowPress's (null: no handler at all). `symAt(element)`: the ticker of the row that element is in, or null.
 */
export function useListPointer(path, symAt) {
  const at = useRef(symAt)
  useLayoutEffect(() => { at.current = symAt })
  const over = useRef(null)   // the row the pointer is on
  const stay = useRef(0)      // its warm, still waiting
  useEffect(() => () => clearTimeout(stay.current), [])
  return useMemo(() => {
    if (!path) return null
    const { onRowIntent, warmRow, onRowPress, onRowHoverRest, onRowHoverMove } = path
    const leave = () => {
      if (over.current == null) return
      over.current = null
      clearTimeout(stay.current)
      onRowHoverRest(null)
    }
    return {
      onPointerDown: (e) => {
        if (e.button !== 0 || e.pointerType !== 'mouse') return
        const sym = at.current(e.target)
        if (!sym) return
        clearTimeout(stay.current)   // (the press asks for its row's bars itself)
        onRowPress(sym)
      },
      onPointerOver: (e) => {
        const sym = at.current(e.target)
        if (!sym) { leave(); return }
        if (sym === over.current) return
        over.current = sym
        clearTimeout(stay.current)
        if (e.pointerType !== 'mouse') { onRowIntent(sym); return }
        stay.current = setTimeout(() => warmRow(sym), ROW_HOVER_WARM_MS)
        onRowHoverRest(sym, e.clientX, e.clientY)
      },
      onPointerMove: (e) => {
        if (e.pointerType === 'mouse' && over.current != null) onRowHoverMove(over.current, e.clientX, e.clientY)
      },
      onPointerLeave: leave,
    }
  }, [path])
}
