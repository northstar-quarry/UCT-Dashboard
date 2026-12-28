// app/src/components/chart/pressSwitch.js
//
// ⚡⚡ (2026-12-28, the chart-speed sprint, lane 2 "Press: one frame": DESIGN A of the press profile) THE PRESS'S SWITCHES.
// A press on a row takes one of two paths: every chart of the group SWAPS to a hidden layer that already drew the row
// (handler 4 ms typical), or the board writes the symbol and React renders the widgets (25 ms, three commits). Design A
// moves presses from the second path to the first. Each of its changes has its own switch here, so one can be measured,
// and taken away, without the others.
//
//   FRESHEN, THEN SWAP   localStorage 'uct.press.freshen'   build VITE_PRESS_FRESHEN
//     A press to a row whose hidden layer DREW the row and is only behind the store (refused 'stale', its re-render
//     waiting) runs that re-render in the press and swaps (hooks/handoffGroups decideGroupShow, chart/useDoubleBuffer).
//   THE SWAP'S CATCH-UP AFTER THE PAINT   localStorage 'uct.press.lateCatchUp'   build VITE_PRESS_LATE_CATCHUP
//     A swap whose shown layer drew the store's bars, and whose snapshot moved since only in the stamps a server answer
//     leaves on a key (data/barStore/useBarSnapshot ANSWER_STAMP_FIELDS), catches that layer up after the paint.
//   THE HEADER'S FIT WHEN THE HIDDEN LAYER DRAWS   localStorage 'uct.press.earlyFit'   build VITE_PRESS_EARLY_FIT
//     A hidden pane on a layer a list row aimed reads its header's fit in the task its chart drew the row in, so the
//     click that shows it reads no layout (chart/pane/earlyFit, chart/pane/useRowLadder `earlyNow`).
//
// DESIGN B: WHAT A PRESS RENDERS. When a press cannot swap to a prepared hidden layer, React renders the charts inside the
// click's own handler: three commits (the first lands 12.8 ms after the handler starts, the third at 26.8 ms), and passive effects
// that draw nothing (press profile 2026-12-28, sections 4.2, 6 and 7). Each piece of that is taken out behind its own switch:
//   'afterPaint'      uct.press.afterPaint      VITE_PRESS_AFTER_PAINT       the press's work that draws nothing runs after the
//       frame: a list's warm of the next rows (Watchlists warmAroundSelection), the live-quote registrations (lib/liveQuote)
//   'tfOnePass'       uct.press.tfOnePass       VITE_PRESS_TF_ONE_PASS       a timeframe press is one commit, and a flip renders
//       neither pane (ChartWidget's stable date-box handle and typed timeframes, groupTfStore useGroupTfSet)
//   'heldSpan'        uct.press.heldSpan        VITE_PRESS_HELD_SPAN         the depth other symbols are held at (an RS line's SPX
//       rows) is decided in the render that binds the chart's rows, not by an effect one render late (heldSpanPlan heldLatchNext)
//   'headerInRender'  uct.press.headerInRender  VITE_PRESS_HEADER_IN_RENDER  a switch's header is rendered with its chart, and
//       taken back before the paint if that commit did not draw the new candles (ChartPane `heldHead`)
//   'quietResets'     uct.press.quietResets     VITE_PRESS_QUIET_RESETS      per-symbol state reads its initial value in the render
//       that changes the symbol, and a write of the value already held calls React not at all (useKeyedState)
//   'tfUnsplit'       uct.press.tfUnsplit       VITE_PRESS_TF_UNSPLIT        the hidden layer a timeframe button names is drawn in
//       one task and reports in it, as a list row's is, so the click finds it ready (chart/tfUnsplit.js)
// ⛔ 'heldSpan', 'headerInRender' and 'quietResets' move work PR #5868 moved, and that PR cost arrows: on only once the hidden layers' time from re-target to
// report and the share of arrows that swap have been measured with them.
// ⛔ NEVER 'headerInRender' TOGETHER WITH DESIGN A'S `uct.press.earlyFit` UNTIL THE PAIR IS MEASURED (review of #6669, finding 9):
// earlyFit reads the header's layout in a microtask of the commit that owes the read, which it takes to be the header's own commit,
// after the chart drew the row. With 'headerInRender' that commit is the re-target, so for a row whose bars are not held the forced
// layout read runs before the chart's pass. HELD IN CODE: with both asked for, the early fit stands down (chart/pane/earlyFit).
// (Off is the chart as it was, not nearly: a call, an effect or a write each switch moves stands where it stood.)
//
// ⛔ OFF UNLESS ASKED FOR: no member gets a change here until its count test and the scoreboard say so. Per browser:
// localStorage '<key>' = '1' turns it on, '0' turns it off, and either wins over the build. Build time: VITE_... = '1'
// turns it on for every browser that has not set the key. Anything else: off. Read once a page.
// ⛔ THE SERVER'S CHART-SPEED KILL TURNS EVERY SWITCH HERE OFF, over a browser's '1' and the build's (`_ask`; lib/chartSpeed, CHART_SPEED_ENABLED=0
// on web): one setting takes every press change of the sprint from every member at their next page load, with no rebuild.
// (Each key is read by NAME, never through a parameter: the settings census resolves a storage key from the call that
// names it. lib/persistence/persistenceManifest.test.js; the same shape as conflationSwitch.js.)

import { chartSpeedKilled } from '../../lib/chartSpeed'

export const PRESS_FRESHEN_KEY = 'uct.press.freshen'

/** Pure: a press switch from the browser's stored value and the build's constant. */
export function resolvePressSwitch({ stored = null, buildConst } = {}) {
  if (stored === '1') return true
  if (stored === '0') return false
  return buildConst === '1' || buildConst === 1 || buildConst === true
}
/** The switch as this page load has it: the rule above, unless the server has killed chart speed. Every switch here asks this. */
const _ask = (o) => !chartSpeedKilled() && resolvePressSwitch(o)

let _buildFreshen
try { _buildFreshen = import.meta.env.VITE_PRESS_FRESHEN } catch { _buildFreshen = undefined }

function _storedFreshen() {
  try { return globalThis.localStorage?.getItem(PRESS_FRESHEN_KEY) ?? null } catch { return null }
}

let _freshen = null
/** Does a press bring a drawn, stale hidden layer current and swap to it (design A, part 1)? */
export function pressFreshenOn() {
  if (_freshen === null) _freshen = _ask({ stored: _storedFreshen(), buildConst: _buildFreshen })
  return _freshen
}
/** Tests: force the switch (null re-reads it). */
export function __setPressFreshenForTests(v) { _freshen = v === null || v === undefined ? null : !!v }

export const PRESS_LATE_CATCHUP_KEY = 'uct.press.lateCatchUp'

let _buildLateCatchUp
try { _buildLateCatchUp = import.meta.env.VITE_PRESS_LATE_CATCHUP } catch { _buildLateCatchUp = undefined }

function _storedLateCatchUp() {
  try { return globalThis.localStorage?.getItem(PRESS_LATE_CATCHUP_KEY) ?? null } catch { return null }
}

let _lateCatchUp = null
/** Does a swap whose shown layer is behind the store only in the answer stamps catch it up after the paint (design A,
 *  part 2)? */
export function pressLateCatchUpOn() {
  if (_lateCatchUp === null) _lateCatchUp = _ask({ stored: _storedLateCatchUp(), buildConst: _buildLateCatchUp })
  return _lateCatchUp
}
/** Tests: force the switch (null re-reads it). */
export function __setPressLateCatchUpForTests(v) { _lateCatchUp = v === null || v === undefined ? null : !!v }

export const PRESS_EARLY_FIT_KEY = 'uct.press.earlyFit'

let _buildEarlyFit
try { _buildEarlyFit = import.meta.env.VITE_PRESS_EARLY_FIT } catch { _buildEarlyFit = undefined }

function _storedEarlyFit() {
  try { return globalThis.localStorage?.getItem(PRESS_EARLY_FIT_KEY) ?? null } catch { return null }
}

let _earlyFit = null
/** Does a row-aimed hidden pane fit its header in the task its chart drew the row in (design A, part 3)? */
export function pressEarlyFitOn() {
  if (_earlyFit === null) _earlyFit = _ask({ stored: _storedEarlyFit(), buildConst: _buildEarlyFit })
  return _earlyFit
}
/** Tests: force the switch (null re-reads it). */
export function __setPressEarlyFitForTests(v) { _earlyFit = v === null || v === undefined ? null : !!v }

// ── DESIGN B's (the table above) ──
export const PRESS_AFTER_PAINT_KEY = 'uct.press.afterPaint'
export const PRESS_TF_ONE_PASS_KEY = 'uct.press.tfOnePass'
export const PRESS_HELD_SPAN_KEY = 'uct.press.heldSpan'
export const PRESS_HEADER_IN_RENDER_KEY = 'uct.press.headerInRender'
export const PRESS_QUIET_RESETS_KEY = 'uct.press.quietResets'
export const PRESS_TF_UNSPLIT_KEY = 'uct.press.tfUnsplit'

const KEYS_READ = {
  afterPaint: () => globalThis.localStorage?.getItem(PRESS_AFTER_PAINT_KEY),
  tfOnePass: () => globalThis.localStorage?.getItem(PRESS_TF_ONE_PASS_KEY),
  heldSpan: () => globalThis.localStorage?.getItem(PRESS_HELD_SPAN_KEY),
  headerInRender: () => globalThis.localStorage?.getItem(PRESS_HEADER_IN_RENDER_KEY),
  quietResets: () => globalThis.localStorage?.getItem(PRESS_QUIET_RESETS_KEY),
  tfUnsplit: () => globalThis.localStorage?.getItem(PRESS_TF_UNSPLIT_KEY),
}
// (each spelled out: the build replaces the whole name)
const BUILD_READ = {
  afterPaint: () => import.meta.env.VITE_PRESS_AFTER_PAINT,
  tfOnePass: () => import.meta.env.VITE_PRESS_TF_ONE_PASS,
  heldSpan: () => import.meta.env.VITE_PRESS_HELD_SPAN,
  headerInRender: () => import.meta.env.VITE_PRESS_HEADER_IN_RENDER,
  quietResets: () => import.meta.env.VITE_PRESS_QUIET_RESETS,
  tfUnsplit: () => import.meta.env.VITE_PRESS_TF_UNSPLIT,
}
const _read = (table, name) => { try { return table[name]?.() ?? null } catch { return null } }

let _on = {}
/** Is this piece of design B on for this page load? (`name`: the table above) */
export function pressOn(name) {
  if (name in _on) return _on[name]
  return (_on[name] = _ask({ stored: _read(KEYS_READ, name), buildConst: _read(BUILD_READ, name) }))
}
/** Tests: force one switch (null re-reads it). */
export function __setPressSwitchForTests(name, v) { if (v === null || v === undefined) delete _on[name]; else _on[name] = !!v }
