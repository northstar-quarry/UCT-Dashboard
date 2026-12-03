// ⭐ A NEW NEWEST BAR MOVES THE VIEW ONLY WHEN THE MEMBER WAS LOOKING AT THE NEWEST BAR (2026-11-30, the random-flip run).
//
// lightweight-charts follows a new newest bar itself (`shiftVisibleRangeOnNewBar`) when the bar before it was in view,
// and otherwise keeps the view where it was. It does NOT follow when the new bar lands on a time the axis already holds
// as whitespace (`allowShiftVisibleRangeOnWhitespaceReplacement`, off), and every intraday chart here holds such a time:
// the hidden future-axis line (StockChart `_applyFutureWs`) labels the slots past the newest candle. So at each new
// minute the candle stepped one slot right under a fixed view, walking toward the edge until the pinned-right net
// snapped the frame back (a jump). The option is left off on purpose: the cold first paint's load-anchor seed relies on
// a replacement NOT shifting (StockChart `ohlcData`, "Load-anchor whitespace seed").
//
// So the chart states the rule around its own live writes: capture the view and the newest bar before, and after it
// either follows by exactly the bars added (the newest bar was in view) or stays exactly where it was.

const _same = (a, b) => !!a && !!b && Math.abs(a.from - b.from) < 1e-9 && Math.abs(a.to - b.to) < 1e-9

/** Before a write that may add newer bars: the view and the newest bar's logical index. null when unreadable. */
export function captureFollow(chart, newestTime) {
  try {
    const ts = chart && chart.timeScale()
    const pre = ts && ts.getVisibleLogicalRange()
    if (!pre || newestTime == null) return null
    const idx = ts.timeToIndex(newestTime, false)
    if (typeof idx !== 'number' || !Number.isFinite(idx)) return null
    return { pre: { from: pre.from, to: pre.to }, idx }
  } catch { return null }
}

/**
 * After the write: `newestTime` is the newest bar now. When it moved right by k slots, the view is set to the captured
 * one moved by k (the old newest bar was in view, lightweight-charts' own test) or to the captured one itself
 * (scrolled back). Returns the range it set, or null when it set nothing (no new bar, or already there).
 */
export function applyFollow(chart, token, newestTime) {
  if (!token || newestTime == null) return null
  try {
    const ts = chart.timeScale()
    const idx = ts.timeToIndex(newestTime, false)
    if (typeof idx !== 'number' || !Number.isFinite(idx)) return null
    const k = idx - token.idx
    if (!(k > 0)) return null
    const { pre } = token
    const inView = token.idx >= pre.from && token.idx <= pre.to
    const want = inView ? { from: pre.from + k, to: pre.to + k } : pre
    if (_same(ts.getVisibleLogicalRange(), want)) return null
    ts.setVisibleLogicalRange(want)
    return want
  } catch { return null }
}
