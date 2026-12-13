// app/src/components/chart/pressBoard.js
//
// ⭐⭐ (2026-12-13, the normal-PC sweep at 21-53% load: a click waited 117-439 ms behind the press's pre-render on 2-, 4- and
// 8-chart boards, while boardVisibility's median budget (PRESS_RENDER_BUDGET_MS, #5206) never tripped: the page's typical
// draw is 20-35 ms) THE PRESS'S PRE-RENDER ALSO SCALES WITH THE BOARD AND THE PAGE'S LOAD. One press pre-renders the hidden
// layer of EVERY chart linked to the pressed row, in ONE task (the typed door re-targets them all inside one flushSync):
// 85-214 ms on a linked board of 4, 439 ms on 8, and the click (~100 ms after the press) waits for all of it. So a press
// draws nothing at the press, and the click is the normal switch at once, when either
//   - BIG BOARD: more than PRESS_RENDER_MAX_CHARTS shown double-buffered charts would draw it (`charts`: Watchlists asks
//     `pressChartsFor(centre)`, the charts useDoubleBuffer registers, on that symbol), or
//   - BUSY PAGE: a long animation frame (>= PRESS_BUSY_FRAME_MS, the browser's own long-frame line) ended within
//     PRESS_BUSY_WINDOW_MS: the draw would run on a main thread already late, where a single one runs 2-4x its median (KO: a
//     76 ms frame ended at the press, then 117 ms of pre-render). The aimed layer's store changes (boardVisibility
//     forwardWhileCurrent `pressUntil`) take the input-quiet rules on a busy page too (the probe installed below).
// Neither touches the median budget or its re-probe (boardVisibility.pressPreRenderAllowed, asked after this). A miss is the
// normal switch, exactly as with no pre-render: never slower than that. What a resting mouse names is drawn before the press
// as ever.
// ⛔ A module of its own, imported by the chart and the list only: boardVisibility is in the app's entry chunk (the Notebook's
// first-open bytes, tools/notebook_perf_budgets.py), and only the probe's slot lives there.
import { setPressBusyProbe } from './boardVisibility'

/** The most shown double-buffered charts one press may pre-render (a board of more draws nothing at the press). */
export const PRESS_RENDER_MAX_CHARTS = 3
/** A long animation frame that ended this recently makes the page busy: a press then draws nothing. */
export const PRESS_BUSY_WINDOW_MS = 250
/** The long frame's line (the Long Animation Frames / Long Tasks APIs report from here). */
export const PRESS_BUSY_FRAME_MS = 50

const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
const _stats = { big: 0, busy: 0, longEnd: -Infinity }
try { if (typeof window !== 'undefined') window.__uctPressBoard = _stats } catch { /* no window */ }
/** (rails, the rig) presses that drew nothing for the board's size (`big`) or a long frame just before (`busy`), and when
 *  the newest long frame ended (`longEnd`, performance.now). */
export function pressBoardStats() { return { ..._stats } }
export function __resetPressBoardForTests() { _stats.big = 0; _stats.busy = 0; _stats.longEnd = -Infinity }

/** Note a long frame (or task) that ended at `end` (performance.now): the observer's, or a rail's. */
export function noteLongFrame(end) {
  if (Number.isFinite(end) && end > _stats.longEnd) _stats.longEnd = end
}
let _obs = null
let _tried = false
const _take = (entries) => {
  for (const e of entries || []) if (e && Number(e.duration) >= PRESS_BUSY_FRAME_MS) noteLongFrame(Number(e.startTime) + Number(e.duration))
}
function ensureLongFrameClock() {
  if (_tried) return
  _tried = true
  try {
    const PO = typeof PerformanceObserver === 'function' ? PerformanceObserver : null
    const types = PO && Array.isArray(PO.supportedEntryTypes) ? PO.supportedEntryTypes : []
    const type = types.includes('long-animation-frame') ? 'long-animation-frame' : types.includes('longtask') ? 'longtask' : null
    if (!type) return
    _obs = new PO((list) => { try { _take(list.getEntries()) } catch { /* a clock only */ } })
    _obs.observe({ type, buffered: true })
  } catch { _obs = null }
}
/** Did a long frame end within PRESS_BUSY_WINDOW_MS before `now` (performance.now)? Reads the entries not yet delivered. */
export function pageBusyNow(now = _now()) {
  ensureLongFrameClock()
  try { if (_obs && typeof _obs.takeRecords === 'function') _take(_obs.takeRecords()) } catch { /* a clock only */ }
  return Number.isFinite(_stats.longEnd) && now - _stats.longEnd < PRESS_BUSY_WINDOW_MS
}
setPressBusyProbe(() => pageBusyNow())

// The charts a press can pre-render: `read()` gives the symbol a chart's front shows while it holds its shadow on a shown
// board, else null.
const _charts = new Set()
/** Register a chart a press can pre-render (useDoubleBuffer). Returns the unregister. */
export function registerPressChart(read) {
  if (typeof read !== 'function') return () => {}
  ensureLongFrameClock()
  _charts.add(read)
  return () => { _charts.delete(read) }
}
/** How many registered charts show `center` now (null: every shown one): the hidden layers one press on that row's list
 *  would draw. */
export function pressChartsFor(center = null) {
  const c = center == null ? null : String(center).toUpperCase()
  let n = 0
  for (const read of _charts) {
    let s = null
    try { s = read() } catch { s = null }
    if (s && (c == null || String(s).toUpperCase() === c)) n += 1
  }
  return n
}

/** May a press pre-render `charts` charts now (the board and the page's load)? Ask it BEFORE
 *  boardVisibility.pressPreRenderAllowed (the median budget), so a refusal here leaves that one's re-probe alone. */
export function pressPreRenderFits({ charts = 1, now = _now() } = {}) {
  if (Number.isFinite(charts) && charts > PRESS_RENDER_MAX_CHARTS) { _stats.big += 1; return false }
  if (pageBusyNow(now)) { _stats.busy += 1; return false }
  return true
}
