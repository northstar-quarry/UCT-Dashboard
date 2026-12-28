// app/src/components/chart/pane/earlyFit.js
//
// ⚡⚡ (2026-12-28, the press profile, design A, part 3) MAY A HIDDEN PANE'S HEADER FIT RUN IN THE TASK ITS CHART DREW THE ROW IN
// (useRowLadder `earlyNow`), instead of waiting for the show? Yes for a pane on a layer a LIST ROW aimed (a resting mouse or
// a press on the row: useDoubleBuffer `rowAimUntil`): the click that follows shows exactly this pane, ~100-190 ms later, and
// its chart draws the row whole in one task and reports in it (StockChart `_split` is off for such a layer), so the fit that
// follows in that task delays no report. A leaf the pane asks; the rule and its history are in useRowLadder.js.
// ⛔ Not on a page whose press draws are over budget (boardVisibility pressRenderOverBudget, the rule the press's own hidden
// draw answers to): a board that slow keeps the read where it was, out of its draw tasks.
// ⛔ Nor while design B's `uct.press.headerInRender` is on (review of #6669, finding 9; until the pair is measured): the commit
// that owes the fit is then the re-target itself, so the read would run BEFORE the chart's pass and delay the report.
import { pressEarlyFitOn, pressOn } from '../pressSwitch'
import { pressRenderOverBudget } from '../boardVisibility'

const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

/** `vis`: the pane's layer handle (a double-buffer layer), or null. */
export function earlyFitNow(vis, now = _now()) {
  if (!vis || !pressEarlyFitOn() || pressOn('headerInRender')) return false
  const until = vis.rowAimUntil
  if (!Number.isFinite(until) || !(now < until)) return false
  return !pressRenderOverBudget()
}
