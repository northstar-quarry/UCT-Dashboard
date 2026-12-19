// app/src/components/chart/dateFrameDiag.js
//
// 🔬 (2026-12-19, the date sweeps 12-10..12-18, class D: five 60m date jumps whose window rows were HELD (answered in 0-7 ms)
// and handed to the chart (the rig saw a full pass of 1,138 / 3,000 rows at +9 / +29 ms), yet the chart's view never reached
// the date in 4 s, with no note) WHERE THE DATED CHART FRAMED. The window read's own record (network `_dateWindowDiag`:
// source, gate, rows) says the rows came; nothing said where the chart put its view after they did. Each framing decision of
// a date-box anchor (StockChart: the anchor-change effect and updateChart's anchor frame) appends one `kind: 'frame'` record
// to the same page log (`window.__uctDateWindow.log`, which the speed rig already copies per switch), so a hang reads as one
// of: framed at the date (`to` = the date's last bar), framed on rows that do not hold it (`earliest`, `rows` and `last`
// say whose), the member's view kept (`kept`), or no frame at all after the rows' pass.
// Off unless the device diagnostics are on (the same flag as the window read's record): nothing is built or kept otherwise.
import { DEVICE_DIAG_KEY } from '../../data/deviceStore/diag'

/** The page log's cap (network DATE_WINDOW_LOG_MAX). */
const LOG_MAX = 200

/** Is the date-window log on (localStorage `uct.deviceStore.diag` = '1')? */
export function dateFrameDiagOn() {
  try { return typeof window !== 'undefined' && localStorage.getItem(DEVICE_DIAG_KEY) === '1' } catch { return false }
}

/**
 * Append one framing record. `rec`: { sym, tf, anchor ('YYYY-MM-DD|width'), where, outcome, rows, first, last, anchorIdx,
 * earliest, from, to }. Never throws.
 * @param {() => object} make the record (called only when the log is on)
 */
export function noteDateFrame(make) {
  if (!dateFrameDiagOn()) return
  try {
    let box = window.__uctDateWindow
    if (!box || !Array.isArray(box.log)) {
      const log = []
      box = { log, clear: () => { log.length = 0 } }
      window.__uctDateWindow = box
    }
    const r = make() || {}
    // (`key`: every reader of the log keys its records; a frame's is the constant 'frame', never a window key: `sym` / `tf`
    // name the chart)
    box.log.push({ at: Date.now(), kind: 'frame', key: 'frame', ...r })
    if (box.log.length > LOG_MAX) box.log.splice(0, box.log.length - LOG_MAX)
  } catch { /* diagnostics only */ }
}
