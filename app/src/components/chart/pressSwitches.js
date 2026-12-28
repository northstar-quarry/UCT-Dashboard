// app/src/components/chart/pressSwitches.js
//
// ⭐ (2026-12-28, chart-speed sprint, press design B) A PRESS COMMITS ONCE, AND DOES ONLY WHAT ITS PAINT NEEDS. When a press
// cannot swap to a prepared hidden layer, React renders the charts inside the click's own handler: three commits (the first
// lands 12.8 ms after the handler starts, the third at 26.8 ms), and passive effects that draw nothing
// (C:/uct-runs/builders/press-profile/REPORT.md, sections 4.2, 6 and 7). Each piece of that is taken out behind ONE switch here,
// so each can be measured and turned off alone.
//
// THE SWITCHES. Build default: `BUILD`, below. ⛔ THE LAST THREE ARE OFF until each has been measured against the hidden layers
// (their time from re-target to report, and the share of arrows that swap): PR #5868 did the same kind of work and cost arrows
// there. Per browser: localStorage key = '1' turns one on, '0' off, over the build. The server's chart speed kill (lib/chartSpeed)
// turns all of them off, over a browser's '1'. Read once per page load, so two charts of a page never disagree.
//   'afterPaint'  uct.press.afterPaint   the press's work that draws nothing runs after the frame: a list's warm of the next rows
//                                        (Watchlists warmAroundSelection), the live-quote registrations (lib/liveQuote)
//   'tfOnePass'   uct.press.tfOnePass    a timeframe press is one commit, and a flip renders neither pane (ChartWidget's stable
//                                        date-box handle and typed timeframes, groupTfStore useGroupTfSet)
//   'heldSpan'    uct.press.heldSpan     the depth other symbols are held at (an RS line's SPX rows) is decided in the render
//                                        that binds the chart's rows, not by an effect one render late (heldSpanPlan heldLatchNext)
//   'headerInRender' uct.press.headerInRender  a switch's header is rendered with its chart, and taken back before the paint if
//                                        that commit did not draw the new candles (ChartPane `heldHead`)
//   'quietResets' uct.press.quietResets   per-symbol state reads its initial value in the render that changes the symbol, and a
//                                        write of the value already held calls React not at all (useKeyedState)
import { chartSpeedKilled } from '../../lib/chartSpeed'

export const PRESS_AFTER_PAINT_KEY = 'uct.press.afterPaint'
export const PRESS_TF_ONE_PASS_KEY = 'uct.press.tfOnePass'
export const PRESS_HELD_SPAN_KEY = 'uct.press.heldSpan'
export const PRESS_HEADER_IN_RENDER_KEY = 'uct.press.headerInRender'
export const PRESS_QUIET_RESETS_KEY = 'uct.press.quietResets'

/** What a browser that set nothing gets. */
export const BUILD = Object.freeze({ afterPaint: true, tfOnePass: true, heldSpan: false, headerInRender: false, quietResets: false })
// (each reads its own key by NAME: the settings census resolves a storage key from the call that names it)
const READ = {
  afterPaint: () => globalThis.localStorage?.getItem(PRESS_AFTER_PAINT_KEY),
  tfOnePass: () => globalThis.localStorage?.getItem(PRESS_TF_ONE_PASS_KEY),
  heldSpan: () => globalThis.localStorage?.getItem(PRESS_HELD_SPAN_KEY),
  headerInRender: () => globalThis.localStorage?.getItem(PRESS_HEADER_IN_RENDER_KEY),
  quietResets: () => globalThis.localStorage?.getItem(PRESS_QUIET_RESETS_KEY),
}

let _on = {}
/** Is this piece of the press's work on for this page load? */
export function pressOn(name) {
  if (name in _on) return _on[name]
  let on = BUILD[name] === true
  if (chartSpeedKilled()) on = false
  else {
    try {
      const own = READ[name]?.()
      if (own === '0') on = false
      else if (own === '1') on = true
    } catch { /* storage refused: the build's default */ }
  }
  return (_on[name] = on)
}
/** Tests: force one switch (null: read it again). */
export function __setPressSwitchForTests(name, v) { if (v === null || v === undefined) delete _on[name]; else _on[name] = !!v }
