// app/src/components/chart/pressSwitch.js
//
// ⚡⚡ (2026-12-28, the chart-speed sprint, lane 2 "Press: one frame") THE PRESS'S SWITCHES. One module and one rule for every
// change the sprint makes to a press, so each can be measured, and taken away, without the others.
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
// ⛔ THE LAST THREE move work PR #5868 moved, and that PR cost arrows: on only once the hidden layers' time from re-target to
// report and the share of arrows that swap have been measured with them.
// ⛔ NEVER 'headerInRender' TOGETHER WITH DESIGN A'S `uct.press.earlyFit` UNTIL THE PAIR IS MEASURED (review of #6669, finding 9):
// earlyFit reads the header's layout in a microtask of the commit that owes the read, which it takes to be the header's own commit,
// after the chart drew the row. With 'headerInRender' that commit is the re-target, so for a row whose bars are not held the forced
// layout read runs before the chart's pass.
// (Off is the chart as it was, not nearly: a call, an effect or a write each switch moves stands where it stood.)
//
// ⛔ OFF UNLESS ASKED FOR: no member gets a change here until its count test and the scoreboard say so. Per browser:
// localStorage '<key>' = '1' turns it on, '0' turns it off, and either wins over the build. Build time: VITE_... = '1'
// turns it on for every browser that has not set the key. Anything else: off. Read once a page.
// (Each key is read by NAME, never through a parameter: the settings census resolves a storage key from the call that
// names it. lib/persistence/persistenceManifest.test.js; the same shape as conflationSwitch.js.)

/** Pure: a press switch from the browser's stored value and the build's constant. */
export function resolvePressSwitch({ stored = null, buildConst } = {}) {
  if (stored === '1') return true
  if (stored === '0') return false
  return buildConst === '1' || buildConst === 1 || buildConst === true
}

export const PRESS_AFTER_PAINT_KEY = 'uct.press.afterPaint'
export const PRESS_TF_ONE_PASS_KEY = 'uct.press.tfOnePass'
export const PRESS_HELD_SPAN_KEY = 'uct.press.heldSpan'
export const PRESS_HEADER_IN_RENDER_KEY = 'uct.press.headerInRender'
export const PRESS_QUIET_RESETS_KEY = 'uct.press.quietResets'

const KEYS_READ = {
  afterPaint: () => globalThis.localStorage?.getItem(PRESS_AFTER_PAINT_KEY),
  tfOnePass: () => globalThis.localStorage?.getItem(PRESS_TF_ONE_PASS_KEY),
  heldSpan: () => globalThis.localStorage?.getItem(PRESS_HELD_SPAN_KEY),
  headerInRender: () => globalThis.localStorage?.getItem(PRESS_HEADER_IN_RENDER_KEY),
  quietResets: () => globalThis.localStorage?.getItem(PRESS_QUIET_RESETS_KEY),
}
// (each spelled out: the build replaces the whole name)
const BUILD_READ = {
  afterPaint: () => import.meta.env.VITE_PRESS_AFTER_PAINT,
  tfOnePass: () => import.meta.env.VITE_PRESS_TF_ONE_PASS,
  heldSpan: () => import.meta.env.VITE_PRESS_HELD_SPAN,
  headerInRender: () => import.meta.env.VITE_PRESS_HEADER_IN_RENDER,
  quietResets: () => import.meta.env.VITE_PRESS_QUIET_RESETS,
}
const _read = (table, name) => { try { return table[name]?.() ?? null } catch { return null } }

let _on = {}
/** Is this piece of design B on for this page load? (`name`: the table above) */
export function pressOn(name) {
  if (name in _on) return _on[name]
  return (_on[name] = resolvePressSwitch({ stored: _read(KEYS_READ, name), buildConst: _read(BUILD_READ, name) }))
}
/** Tests: force one switch (null re-reads it). */
export function __setPressSwitchForTests(name, v) { if (v === null || v === undefined) delete _on[name]; else _on[name] = !!v }
