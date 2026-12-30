// ⚡ (2026-12-26, the speed rig's range presses, R3: "the chart library's draw of a wide view") A RANGE PRESS'S FRAME,
// PREPARED BEFORE THE PRESS. A range button frames thousands of bars narrower than a pixel. Under conflation
// (./conflationSwitch.js) the library draws those as merged rows, one level per power of two of bars per pixel, and it
// builds a level's rows for EVERY series, over every row it holds, in the first draw that needs that level after the
// series were set. Measured on a production build at 3x CPU (tools/range_press_timing.py, 5m, 40,560 rows): the first
// 3M / 1Y / 6M press after the series were set drew in 58-216 ms, the same press again in 13-32 ms.
//
// And the pane view of each series then rebuilds its items from those rows (one per row the library holds), because the
// level changed: with the rows built ahead, that alone still held the first press at 78-102 ms.
//
// So the range preparation (StockChart prepareRange: the mouse resting on the button, the pointer going down on it), which
// already widens the render window to the press's rows, also has every series build the level the press's frame will
// draw, rows and items (the build's library edits `series.prepareConflation`, scripts/chartLibraryPatch.mjs): the press
// then only moves the view (13-45 ms). Nothing is drawn or framed here, and no row changes: these are the rows and items
// the draw would have built itself, built earlier. Under vitest (the library unpatched) this asks nothing.

import { rawOf } from './windowedChart'

/**
 * The bar spacing (px) the library sets for the logical range `from`..`to` on a time scale `width` px wide: its own
 * rule (TimeScale `setVisibleRange`: the width over the range's count of `to - from + 1`, held between the minimum and
 * the maximum bar spacing; a maximum of 0 is half the width). NaN when it cannot be measured.
 */
export function frameBarSpacing(width, from, to, { minBarSpacing = 0.5, maxBarSpacing = 0 } = {}) {
  const count = to - from + 1
  if (!(width > 0) || !Number.isFinite(count) || !(count > 0)) return NaN
  const hi = maxBarSpacing > 0 ? maxBarSpacing : width * 0.5
  return Math.min(Math.max(width / count, minBarSpacing), hi)
}

/**
 * Have every series of `chart` (the render-window facade or the library chart) build the conflated rows a draw of the
 * logical range `from`..`to` will use. Returns how many series were asked (0: the library has no such edit, as under
 * vitest, or the chart cannot be read). Safe to call often: a level already held is not built again.
 */
export function prepareFrameConflation(chart, from, to) {
  let asked = 0
  try {
    const lib = rawOf(chart)
    const ts = lib?.timeScale?.()
    if (!ts) return 0
    const o = ts.options?.() || {}
    const bs = frameBarSpacing(ts.width(), from, to, { minBarSpacing: o.minBarSpacing ?? 0.5, maxBarSpacing: o.maxBarSpacing ?? 0 })
    if (!(bs > 0)) return 0
    for (const pane of lib.panes?.() || []) {
      for (const s of pane.getSeries?.() || []) {
        const raw = rawOf(s)
        if (typeof raw?.prepareConflation !== 'function') continue
        raw.prepareConflation(bs)
        asked++
      }
    }
  } catch { /* a chart mid-teardown: the draw conflates as before */ }
  return asked
}
