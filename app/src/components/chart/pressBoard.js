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
// ⭐⭐ (2026-12-13, later) A BIG BOARD'S ROW IS NO LONGER LEFT UNPREPARED: it is STAGED (the queue at the end of this module),
// its charts prepared one per task from the moment a mouse rests on the row; the press draws at most one of them. The busy
// rule above holds for it too. (`pressPreRenderFits` still answers for a timeframe button and a small board.)
// ⛔ A module of its own, imported by the chart and the list only: boardVisibility is in the app's entry chunk (the Notebook's
// first-open bytes, tools/notebook_perf_budgets.py), and only the probe's slot lives there.
import { setPressBusyProbe, whenInputQuiet, pressRenderMedian, transitionsStarve } from './boardVisibility'
import { installLiveUiQueue } from './liveUiQueue'
import { typedNextFor } from './neighborFrames'
import { afterPaint } from '../../utils/afterPaint'
import { setTypedPaceBusyProbe } from './typedPace'
import { pressOwnDrawOn, resolvePressSwitchOn } from './pressSwitch'
import { chartSpeedKilled } from '../../lib/chartSpeed'

/** The most shown double-buffered charts one press may pre-render (a board of more draws nothing at the press). */
export const PRESS_RENDER_MAX_CHARTS = 3
/** A long animation frame that ended this recently makes the page busy: a press then draws nothing. */
export const PRESS_BUSY_WINDOW_MS = 250
/** The long frame's line (the Long Animation Frames / Long Tasks APIs report from here). */
export const PRESS_BUSY_FRAME_MS = 50

const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
const _stats = { big: 0, busy: 0, longEnd: -Infinity, restSlow: 0, restStill: 0, clickDrop: 0, restQuiet: 0, restMoved: 0, restNamed: 0, restOverdue: 0, rests: [] }
// (the staged preparation) `stages` begun, `steps` run (`pressSteps` of them at a press), `busy` steps held for a long frame,
// `dropped` queued charts dropped (their row's name gone), `ownLong` long frames that were a step's own, `stepMs` the newest
// steps' cost (ms), `queued` charts waiting now, `let` steps run on a busy page (`uct.press.busyPrep`, below)
const _prepStats = { stages: 0, steps: 0, pressSteps: 0, busy: 0, dropped: 0, ownLong: 0, stepMs: [], queued: 0, let: 0 }
_stats.prep = _prepStats
// (`uct.press.ownDraw`, below) `frames` long frames that were a small board's own hidden drawing, `mixed` ones that held such a
// drawing and PRESS_BUSY_FRAME_MS or more of other work (busy, as before), `let` answers' re-renders the busy rule would have
// held and this ran at once, `ready` charts a press then swapped to on such a re-render: the answer was drawn before the click
const _ownDraw = { frames: 0, mixed: 0, let: 0, ready: 0 }
_stats.ownDraw = _ownDraw
try { if (typeof window !== 'undefined') window.__uctPressBoard = _stats } catch { /* no window */ }
/** (rails, the rig) presses that drew nothing for the board's size (`big`) or a long frame just before (`busy`), and when
 *  the newest long frame ended (`longEnd`, performance.now); (slowPressDevice) rests armed on a slow device's still rule
 *  (`restSlow`), rows that rule named before the plain rest would have (`restStill`), and press pre-renders a click
 *  dropped before they ran (`clickDrop`); (2026-12-17) rests the key-quiet rule refused (`restQuiet`), let through for a pointer
 *  that moved onto the row since the key (`restMoved`), rests that named their row (`restNamed`), rests a press found
 *  overdue and named itself (`restOverdue`), and the newest few of
 *  those as { k, sym, t } (`rests`, performance.now). */
export function pressBoardStats() { return { ..._stats, rests: _stats.rests.slice() } }
export function __resetPressBoardForTests() {
  cancelRowPrep()
  _stats.big = 0; _stats.busy = 0; _stats.longEnd = -Infinity; _stats.restSlow = 0; _stats.restStill = 0; _stats.clickDrop = 0
  _stats.restQuiet = 0; _stats.restMoved = 0; _stats.restNamed = 0; _stats.restOverdue = 0; _stats.rests.length = 0
  for (const k of ['stages', 'steps', 'pressSteps', 'busy', 'dropped', 'ownLong', 'queued', 'let']) _prepStats[k] = 0
  _pressUntil = -Infinity
  _prepStats.stepMs.length = 0; _own.length = 0
  _drawn.length = 0; _otherEnd = -Infinity
  for (const k of Object.keys(_ownDraw)) _ownDraw[k] = 0
}

/** Tests: long-frame entries as the observer delivers them ({ startTime, duration }). */
export function __takeLongFramesForTests(entries) { _take(entries) }
/** Note a long frame (or task) that ended at `end` (performance.now): the observer's, or a rail's. `own`: a small board's own
 *  hidden drawing (_rowDrawing). */
export function noteLongFrame(end, own = false) {
  if (!Number.isFinite(end)) return
  if (end > _stats.longEnd) _stats.longEnd = end
  if (!own && end > _otherEnd) _otherEnd = end
}
let _obs = null
let _tried = false
// (2026-12-13, the staged preparation below) the newest prep steps' own [start, end] (performance.now): a long frame that ran
// one is the preparation's own work, not a page already late, and never holds the next step back
const _own = []
const OWN_KEEP = 16
const _ownFrame = (s, e) => _own.some(([a, b]) => s < b && e > a)
// ⭐⭐ (2026-12-29, `uct.press.ownDraw`; the review of #6710, three charts at normal speed: 75 of 76 clicks refused 'stale' came within
// 250 ms after a long frame, and that frame was the hover's OWN drawing of the row's hidden charts) A SMALL BOARD'S OWN HIDDEN
// DRAWING IS NOT A LATE PAGE EITHER. A resting mouse draws the row's two or three hidden charts in ONE React task (p50 50 ms, p90
// 69), so the page read as busy for the next 250 ms, and the server's answer landing in them was left for input quiet: past the
// click, which found the charts behind the store. The hook notes the moment such a chart drew (`noteRowDrawn`: made inside that
// task); the browser's own list of the frame's scripts says how long the task was; what is left of the frame must be short.
// ⛔ ONLY FOR THAT ANSWER'S RE-RENDER (the probe below, a layer a list row aimed). The press's own pre-render, the staged queue
// and the typed lanes read `longEnd` as before: there every long frame counts. ⛔ Never on a measured slow device: a chart's
// re-render there is long enough for the click to wait behind it. ⛔ The answer's re-render is one chart per task, after a frame
// (boardVisibility `pressNow`), and the browser takes a waiting click between tasks: it waits for one chart at most.
const _drawn = []
let _otherEnd = -Infinity   // when the newest long frame that was NOT such a drawing ended
/** A hidden chart drew the row a list aimed it at, now, on a board whose charts show `center` (useDoubleBuffer, in the
 *  drawing's own task). A big board's are staged (`_own`) and are not noted. */
export function noteRowDrawn(center, at = _now()) {
  if (!pressOwnDrawOn() || pressChartsFor(center) > PRESS_RENDER_MAX_CHARTS) return
  _drawn.push(at); if (_drawn.length > OWN_KEEP) _drawn.shift()
}
/** The counts above, live (window.__uctPressBoard.ownDraw, and window.__uctDoubleBuffer.ownDraw where the rigs read). */
export function ownDrawStats() { return _ownDraw }
/** (useDoubleBuffer) a press swapped to a chart whose last drawing was an answer's re-render let through here. */
export function noteOwnDrawReady() { _ownDraw.ready += 1 }
/** Was the long frame `e` ([s, end]) a small board's own hidden drawing, with less than PRESS_BUSY_FRAME_MS of anything else? */
function _rowDrawing(e, s, end) {
  if (!_drawn.length) return false
  const held = (a, b) => _drawn.some((t) => t >= a && t <= b)
  let own = 0
  if (Array.isArray(e.scripts)) {
    for (const x of e.scripts) { const a = Number(x?.startTime), d = Number(x?.duration); if (d > 0 && held(a, a + d)) own += d }
  } else if (held(s, end)) own = end - s   // (a browser with long TASKS alone: the entry is the task)
  if (!(own > 0)) return false
  if (end - s - own < PRESS_BUSY_FRAME_MS) { _ownDraw.frames += 1; return true }
  _ownDraw.mixed += 1
  return false
}
const _take = (entries) => {
  for (const e of entries || []) {
    if (!e || !(Number(e.duration) >= PRESS_BUSY_FRAME_MS)) continue
    const s = Number(e.startTime), end = s + Number(e.duration)
    if (_ownFrame(s, end)) { _prepStats.ownLong += 1; continue }
    noteLongFrame(end, _rowDrawing(e, s, end))
  }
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
// ⭐ (2026-12-17, the slow-PC typed sweeps: a named typed layer reported 700-1300 ms after its re-target, past Enter) ...EXCEPT
// FOR A DECIDED TYPED NAME's LAYER (useDoubleBuffer `typedAimUntil`, typedLocal typedDecided): the only press left is Enter,
// and it flips onto exactly this draw; held for input quiet on a busy page, the draw landed after Enter. (Here, not in
// boardVisibility: that module is in the entry chunk.)
setPressBusyProbe((vis) => {
  const now = _now()
  if (vis && Number.isFinite(vis.typedAimUntil) && now < vis.typedAimUntil) return false
  if (!pageBusyNow(now)) return false
  // (`uct.press.ownDraw`) ...nor for a layer a list row aimed, when all that was long lately is the row's own hidden drawing
  if (!pressOwnDrawOn() || !vis || !(now < vis.rowAimUntil) || slowPressDevice() || now - _otherEnd < PRESS_BUSY_WINDOW_MS) return true
  _ownDraw.let += 1
  vis.ownLet = true
  return false
})
/** Did a long frame end within `ms` before `now` (performance.now)? (pageBusyNow with the window named) */
export function longFrameWithin(ms, now = _now()) {
  ensureLongFrameClock()
  try { if (_obs && typeof _obs.takeRecords === 'function') _take(_obs.takeRecords()) } catch { /* a clock only */ }
  return Number.isFinite(_stats.longEnd) && Number.isFinite(ms) && now - _stats.longEnd < ms
}
/** (typedPace) How far back a long frame makes the TYPING busy: this many of the typist's gaps (at least PRESS_BUSY_WINDOW_MS). */
export const TYPED_BUSY_GAPS = 3
// ⭐ (2026-12-14, the slow-PC typed sweep: typedPace.js) THE TYPED LANES' BUSY PROBE: a long frame during the typing (the last
// TYPED_BUSY_GAPS of the typist's gaps), or a measured slow device (slowPressDevice). Installed here, where the long-frame clock
// lives, so the search's own chunk imports nothing new.
setTypedPaceBusyProbe((gap) => slowPressDevice() || longFrameWithin(Math.max(PRESS_BUSY_WINDOW_MS, (Number(gap) || 0) * TYPED_BUSY_GAPS)))
// ⭐ (2026-12-15, the low-end rig in a live session) THE LIVE READOUTS' GATE AND ITS PROBE (liveUiQueue.js): a measured slow
// device (slowPressDevice) or a page starving transitions now (boardVisibility.transitionsStarve). While it answers true,
// the quote readouts (watchlist rows, chart headers) re-render at most once per LIVE_UI_CADENCE_MS, in an input-quiet task.
// Installed here, with the other probes, so the entry chunk carries none of the rules.
installLiveUiQueue(liveUiSlowDevice)
/** (liveUiQueue's probe) Is this a measured slow device, or does the page starve transitions now? */
export function liveUiSlowDevice() { return slowPressDevice() || transitionsStarve() }

// The charts a press can pre-render: `read()` gives the symbol a chart's front shows while it holds its shadow on a shown
// board, else null.
const _charts = new Set()
const _marks = new Map()   // read -> `mark()`: its hidden layer is a press's target again (useDoubleBuffer markPressTarget)
/** Register a chart a press can pre-render (useDoubleBuffer); `mark` (optional) aims its hidden layer for a press.
 *  Returns the unregister. */
export function registerPressChart(read, mark = null) {
  if (typeof read !== 'function') return () => {}
  ensureLongFrameClock()
  _charts.add(read)
  if (typeof mark === 'function') _marks.set(read, mark)
  return () => { _charts.delete(read); _marks.delete(read) }
}
/** A press on the row `sym` a staged board prepares: every registered chart showing `center` aims its hidden layer again
 *  when that layer holds `sym` (`mark(sym)`; the press republishes nothing, so nothing else renews it). */
export function markPressTargets(center, sym) {
  const c = String(center || '').toUpperCase()
  const row = String(sym || '').toUpperCase()
  for (const [read, mark] of _marks) {
    let s = null
    try { s = read() } catch { s = null }
    if (s && String(s).toUpperCase() === c) { try { mark(row) } catch { /* a chart mid-unmount */ } }
  }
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

// ─── ⭐⭐ (2026-12-14) A SLOW DEVICE PREPARES THE ROW EARLIER, IT DOES NOT SKIP IT ─────────────────────────────────────────────
// (the low-end rig at 4x CPU, CPU profiles of 20 row clicks: on 19 the hidden layer held ANOTHER row, 'shadow-other-row', so
// the click was the full normal switch, p50 205 ms against a flip's ~75) #5206's budget (boardVisibility
// PRESS_RENDER_BUDGET_MS) tripped after the first three clicks (draws of 80-172 ms), so the press drew nothing, and the rest
// (Watchlists ROW_HOVER_REST_MS, 80 ms from entering the row) never came: the pointer pressed 60 ms after it arrived. On a
// slow device the press is too late for any preparation (press -> release is 70-100 ms; the layer's draw and report take
// longer), so the row is named BEFORE the press: once this page's hidden pre-renders run past PRESS_RENDER_SLOW_MS (their
// median), a mouse STILL on a row for Watchlists' ROW_HOVER_STILL_MS names it (a pointer moving across rows names none: each
// move re-arms), and the plain rest stands behind it. What the click finds is decided as ever (flipDecision; a layer still
// drawing is held FLIP_WAIT_MS): a row not ready by the click is the normal switch, as before.
// (fast PC: the draws are ~20-35 ms, under PRESS_RENDER_SLOW_MS: the rest is the plain one, nothing changes)
/** A page whose hidden pre-renders take longer than this (ms, their median) is a slow device. */
export const PRESS_RENDER_SLOW_MS = 50
/** Is this a measured slow device (boardVisibility.pressRenderMedian over PRESS_RENDER_SLOW_MS)? False until measured. */
export function slowPressDevice() {
  const m = pressRenderMedian()
  return m != null && m > PRESS_RENDER_SLOW_MS
}
/** (Watchlists, the rig's counts) a rest armed on the still rule ('slow'), a row it named first ('still'), a press
 *  pre-render a click dropped ('clickDrop'); a rest the key-quiet rule refused ('quiet'), one it let through for a pointer
 *  that moved since the key ('moved'), a rest that named its row ('named'), a rest still due at the press, which the press ran
 *  ('overdue'): those four with the row `sym`. */
const RESTS_KEPT = 8
export function noteRowRest(kind, sym = null) {
  if (kind === 'slow') _stats.restSlow += 1
  else if (kind === 'still') _stats.restStill += 1
  else if (kind === 'clickDrop') _stats.clickDrop += 1
  else if (kind === 'quiet' || kind === 'moved' || kind === 'named' || kind === 'overdue') {
    if (kind === 'quiet') _stats.restQuiet += 1
    else if (kind === 'moved') _stats.restMoved += 1
    else if (kind === 'overdue') _stats.restOverdue += 1
    else _stats.restNamed += 1
    _stats.rests.push({ k: kind, sym: sym == null ? null : String(sym), t: Math.round(_now()) })
    if (_stats.rests.length > RESTS_KEPT) _stats.rests.shift()
  }
}

/** May a press pre-render `charts` charts now (the board and the page's load)? Ask it BEFORE
 *  boardVisibility.pressPreRenderAllowed (the median budget), so a refusal here leaves that one's re-probe alone. */
export function pressPreRenderFits({ charts = 1, now = _now() } = {}) {
  if (Number.isFinite(charts) && charts > PRESS_RENDER_MAX_CHARTS) { _stats.big += 1; return false }
  if (pageBusyNow(now)) { _stats.busy += 1; return false }
  return true
}

// ─── ⭐⭐ (2026-12-13) THE BIG BOARD'S PREPARATION IS STAGED: ONE CHART PER TASK, EARLY ────────────────────────────────────────
// A row named on a board of more than PRESS_RENDER_MAX_CHARTS shown double-buffered charts (a resting mouse, Watchlists
// onRowHoverRest; a press, onRowPress) is STAGED: the row's name is published as before (neighborFrames.publishTypedNext,
// the typed door), but each linked chart QUEUES its hidden layer's re-target here instead of drawing it in the publishing
// task (useDoubleBuffer: `enqueueRowPrep`). The queue draws ONE chart per task, the best-ranked first (the chart holding the
// focus, then the shown ones, the biggest first), each after a paint and once the page is input-quiet
// (boardVisibility.whenInputQuiet), never while a long frame that was not a step's own just ended (PRESS_BUSY_WINDOW_MS):
// by the click, the layers the time allowed hold the row and flip; any other chart takes the normal switch, alone. A press
// draws at most ONE chart (`runRowPrepStep`, in the press's after-paint task, timed by the press budget): the rest wait for
// input quiet, which the press and its click hold off. A queued chart whose row's name no longer stands (the charts moved,
// another row was named, a typed search renamed it) is dropped. Nothing here makes a hidden layer: the layers are the ones
// useDoubleBuffer holds (its shadow budget); a step is the chart's own urgent re-target (flipDecision decides as ever).
const _prep = { center: null, sym: null, q: new Map(), arm: null }
const _up = (v) => String(v || '').toUpperCase()
/** The default step scheduler: after the next paint, once input is quiet. Returns the cancel. */
const _afterPaintQuiet = (fn) => {
  let quiet = null
  const painted = afterPaint(() => { quiet = whenInputQuiet(fn, { sync: true }) })
  return () => { painted(); if (quiet) quiet() }
}
let _schedule = _afterPaintQuiet
// ⭐⭐ (2026-12-19, the RTH sweep of 12-18: linked4 row clicks 41% <=60 ms, linked8 0%. On EVERY late click the queue had run
// exactly the press's one step and the click dropped the other 3 (prep `steps` +1, `pressSteps` +1, `dropped` +3, on 4 charts;
// +1/+1/+0 on every click that flipped): the rest (Watchlists ROW_HOVER_REST_MS) never came (the pointer pressed 60 ms after
// it arrived) and the queued steps waited for input quiet, which the press and its click hold off. So the click flipped ONE
// chart and drew the other 3 (or 7) as normal switches in its own task: 120-220 ms on 4 charts, 450-680 ms on 8)
// AFTER A PRESS ON THE STAGED ROW, THE REST OF ITS QUEUE RUNS AT ONCE, ONE CHART PER TASK, EACH IN A TASK OF ITS OWN
// (`_pressSchedule`, a zero timer: the press's release and click, inputs, go before any of them), for PRESS_PREP_WINDOW_MS
// from the press's step. A step is one chart's hidden layer (~8-14 ms on the sweep PC, prep.stepMs), so the click waits at most
// one step, and between the press and its click (70-120 ms) a board of 4 is prepared whole, one of 8 mostly. #5217's busy rule
// still holds each step (`_tick`), and a measured slow device (slowPressDevice) keeps the input-quiet steps: there a step
// costs 40 ms and more, and the click would wait behind it.
/** After a press's step, the staged queue's steps skip the input-quiet wait for this long (ms). */
export const PRESS_PREP_WINDOW_MS = 600
let _pressUntil = -Infinity
const _nextTask = (fn) => { const t = setTimeout(fn, 0); return () => clearTimeout(t) }
let _pressSchedule = _nextTask
/** Tests: the step scheduler (`fn -> cancel`) and, optionally, the one after a press; null restores the default. */
export function __setRowPrepSchedulerForTests(fn, press = undefined) {
  _schedule = typeof fn === 'function' ? fn : _afterPaintQuiet
  if (press !== undefined) _pressSchedule = typeof press === 'function' ? press : _nextTask
}
const _stands = () => _prep.center != null && typedNextFor(_prep.center) === _prep.sym
// ⭐⭐ (2026-12-21, linked8 row clicks 0% <=60 ms: on every click the queue had run 2-3 of the 8 charts, the click drew the
// other 5-6 as normal switches in its own task, 78-504 ms) A ROW A STILL MOUSE STAGES (`prompt`: Watchlists' still rest on a
// big board) RUNS ITS QUEUE AT ONCE, ONE CHART PER TASK, as a press's does (PRESS_PREP_WINDOW_MS on the press scheduler): the
// input-quiet scheduler waited a paint, then input quiet, before EACH chart, so a pointer that pressed 60 ms after it arrived
// found at most one chart prepared. Each step is still a task of its own (a press or click waiting goes first), #5217's busy
// rule still holds each one, and a measured slow device keeps the input-quiet steps (`_pressing`).
/** Stage `sym` as the row being prepared for the charts on `center` (call BEFORE publishing its name). A new row drops the
 *  queue of the last one; `sym` null ends the staging. `prompt`: the queue runs at once, one chart per task (a still mouse
 *  on a big board's row), not after a paint and input quiet each. */
export function stageRowPrep(center, sym, { prompt = false } = {}) {
  const c = _up(center), s = _up(sym)
  if (c && s && _prep.center === c && _prep.sym === s) return false
  cancelRowPrep()
  if (!c || !s || c === s) return false
  _prep.center = c; _prep.sym = s
  _prepStats.stages += 1
  if (prompt) _pressUntil = _now() + PRESS_PREP_WINDOW_MS
  return true
}
/** The row staged for the charts on `center` while its name still stands, else null. */
export function stagedRowFor(center) {
  return _prep.center != null && _prep.center === _up(center) && _stands() ? _prep.sym : null
}
/** Drop the staging and every queued chart. */
export function cancelRowPrep() {
  if (_prep.arm) { _prep.arm(); _prep.arm = null }
  _prepStats.dropped += _prep.q.size
  _prep.q.clear(); _prep.center = null; _prep.sym = null
  _pressUntil = -Infinity
  _prepStats.queued = 0
}
/** Queue chart `owner`'s preparation of the staged row: `step()` re-targets its hidden layer (in a task of its own), `rank()`
 *  orders it (lower first). False when nothing is staged for `center` (the caller re-targets as before). */
export function enqueueRowPrep(owner, center, step, rank = null) {
  if (!owner || typeof step !== 'function' || stagedRowFor(center) == null) return false
  _prep.q.set(owner, { step, rank: typeof rank === 'function' ? rank : null })
  _prepStats.queued = _prep.q.size
  _armPrep()
  return true
}
/** A chart's queued preparation is withdrawn (it unmounts, or its front moved). */
export function dropRowPrep(owner) {
  if (_prep.q.delete(owner)) _prepStats.queued = _prep.q.size
}
/** Is the queue in a press's window (its steps then skip the input-quiet wait)? */
const _pressing = () => _now() < _pressUntil && !slowPressDevice()
// ⭐⭐ (2027-01-02, clicks on a board of eight, recorded: a row named 174 ms before the press, and not one chart prepared until it came; on
// three more, 42-60 ms of steps in the 260-280 ms before the click) ...AND INSIDE THAT WINDOW A LONG FRAME NO LONGER HOLDS A STEP. The
// frame was the page's own background work (the rows beside the list's place, drawn ahead), and #5217's rule then stood the queue for up to
// PRESS_BUSY_WINDOW_MS of the ~200 ms there are: the click drew every chart left, 15-20 ms each, in its one task. A step is a task of its own, so
// an input waits for one at most, and the same chart left unprepared costs the click that and more. Outside the window (a row no mouse
// rests on), and on a measured slow device, the rule stands. Switch: localStorage 'uct.press.busyPrep' ('0' off), on for everyone,
// off under the server's kill (lib/chartSpeed).
export const PRESS_BUSY_PREP_KEY = 'uct.press.busyPrep'
let _busyPrep = null
/** Is a staged row prepared on a busy page too, inside its prompt window? Yes, unless the browser or the server's kill says no. */
export function pressBusyPrepOn() {
  if (chartSpeedKilled()) return false
  if (_busyPrep === null) {
    let stored = null
    try { stored = globalThis.localStorage?.getItem(PRESS_BUSY_PREP_KEY) ?? null } catch { /* no storage */ }
    _busyPrep = resolvePressSwitchOn({ stored })
  }
  return _busyPrep
}
/** Tests: force the switch (null re-reads it); the kill still wins. */
export function __setPressBusyPrepForTests(v) { _busyPrep = v === null || v === undefined ? null : !!v }
function _armPrep() {
  if (_prep.arm || !_prep.q.size) return
  _prep.arm = (_pressing() ? _pressSchedule : _schedule)(_tick)
}
function _tick() {
  _prep.arm = null
  if (!_stands()) { cancelRowPrep(); return }
  const now = _now()
  // #5217's busy rule: no new preparation right after a long frame (a step's own frames excepted: see `_take`), but for a row a still
  // mouse or a press named (pressBusyPrepOn)
  const busy = pageBusyNow(now)
  const go = busy && _pressing() && pressBusyPrepOn()
  if (go) _prepStats.let += 1
  if (busy && !go) {
    _prepStats.busy += 1
    const wait = Math.max(1, Math.ceil(PRESS_BUSY_WINDOW_MS - (now - _stats.longEnd)))
    let t = setTimeout(() => { t = 0; _prep.arm = null; _armPrep() }, wait)
    _prep.arm = () => { if (t) clearTimeout(t) }
    return
  }
  _runOne()
  _armPrep()
}
function _runOne() {
  let best = null, bestRank = Infinity
  for (const [owner, e] of _prep.q) {
    let r = 0
    try { r = e.rank ? Number(e.rank()) : 0 } catch { r = 0 }
    if (!Number.isFinite(r)) r = 0
    if (best == null || r < bestRank) { best = owner; bestRank = r }
  }
  if (best == null) return false
  const e = _prep.q.get(best)
  _prep.q.delete(best)
  _prepStats.queued = _prep.q.size
  const t0 = _now()
  try { e.step() } catch { /* a chart mid-unmount */ } finally {
    const t1 = _now()
    _own.push([t0, t1]); if (_own.length > OWN_KEEP) _own.shift()
    _prepStats.steps += 1
    _prepStats.stepMs.push(Math.round(t1 - t0)); if (_prepStats.stepMs.length > 32) _prepStats.stepMs.shift()
  }
  return true
}
/** (a press on the staged row) ONE chart's preparation now, in the caller's task: the best-ranked queued one. True when one
 *  ran. The rest follow one per task for PRESS_PREP_WINDOW_MS (no input-quiet wait; a slow device's wait for it stands). */
export function runRowPrepStep() {
  if (!_stands()) { cancelRowPrep(); return false }
  if (_prep.arm) { _prep.arm(); _prep.arm = null }
  const ran = _runOne()
  if (ran) _prepStats.pressSteps += 1
  _pressUntil = _now() + PRESS_PREP_WINDOW_MS   // (2026-12-19) the rest of the row before the click, one per task
  _armPrep()
  return ran
}
/** May a press on a staged board start preparation now? #5217's busy rule (counted as `busy`); the board's size is no
 *  refusal here: the press draws at most one chart. */
export function pressStepFits(now = _now()) {
  if (pageBusyNow(now)) { _stats.busy += 1; return false }
  return true
}
/** (rails, the rig) the staged preparation: { center, sym, queued } now. */
export function rowPrepState() { return { center: _prep.center, sym: _prep.sym, queued: _prep.q.size } }
/** (rails) Do the staged preparation's steps run on the press scheduler now (a press's window, or a `prompt` staging)? */
export function rowPrepPrompt() { return _pressing() }
