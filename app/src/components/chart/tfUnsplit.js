// app/src/components/chart/tfUnsplit.js
//
// ⚡ (2026-12-28, the chart-speed sprint, switch `uct.press.tfUnsplit`) A TIMEFRAME BUTTON'S HIDDEN LAYER IS DRAWN UNSPLIT, AS A LIST
// ROW'S IS. A hidden layer's full pass is split (StockChart `_split`): candles and volume in its task, every other series in a task of
// its own, and the layer reports its row only after the last. A layer a list row or a decided typed name aims is not split, because
// the press that follows is the click on exactly it. A timeframe button's layer was: the mouse rests on the button about 250 ms before
// the click, the layer's pass was drawn about 30 ms after its re-target, and at 3x CPU the report still came after the click on 24 of
// 25 presses with design B on and 26 of 44 without (referee, 2026-12-28): refused 'shadow-unreported', and the chart redrawn. A
// symbol press finishes a running split in its own task (useDoubleBuffer `would`); a timeframe press is decided in a render, and
// does not. Unsplit, the report is made inside the pass.
//
// The mark: `vis.tfAim` = { sym, tf, until }, written by useDoubleBuffer where the button's re-target runs, read by StockChart's pass.
// It names the ROW, so a layer sent back to the list's row within the mark's time is split as before.
//
// ⛔ WHAT BOUNDS IT (boardVisibility PRESS_RENDER_BUDGET_MS, 100 ms: the button's draw is timed, all of it, and a page whose median
// is over the budget stops preparing at all):
//   - ONE PASS: the later series are lines, and a line is handed the plot window (engine/plotWindow.js), under 3,000 rows at any
//     usual zoom however deep the layer is. A pass that would hand them more (a compare overlay, the window switched off, a very
//     wide view) stays split: TF_UNSPLIT_MAX_ROWS.
//   - THE PAGE: with the median of its recent draws within TF_UNSPLIT_ROOM_MS of the budget the layer is split again, so the writes this
//     adds never are what takes a page over the budget and stops its preparations.
import { pressOn } from './pressSwitch'
import { PRESS_RENDER_BUDGET_MS, pressRenderMedian } from './boardVisibility'

/** The most rows a line may be handed in an unsplit pass (engine/plotWindow: 2,000, and up to 999 more it does not cut). */
export const TF_UNSPLIT_MAX_ROWS = 3000
/** How far under the budget the page's median draw must be. */
export const TF_UNSPLIT_ROOM_MS = 10

const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

/** The mark for the layer a timeframe button just named, or null: the switch off, no name, or no room under the budget. */
export function tfAimOf(intent, ms) {
  if (!intent || !pressOn('tfUnsplit')) return null
  const m = pressRenderMedian()
  if (m != null && m > PRESS_RENDER_BUDGET_MS - TF_UNSPLIT_ROOM_MS) return null
  return { sym: intent.sym, tf: String(intent.tf), until: _now() + ms }
}

/** Is a pass of `sym` at `tf` on layer `vis`, whose lines are handed `rows` rows, the one a timeframe button aims now? */
export function tfAimNow(vis, sym, tf, rows) {
  const a = vis ? vis.tfAim : null
  return !!a && _now() < a.until && a.tf === String(tf) && String(a.sym).toUpperCase() === String(sym || '').toUpperCase()
    && rows <= TF_UNSPLIT_MAX_ROWS
}
