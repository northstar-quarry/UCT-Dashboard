// app/src/components/chart/dateSwap.js
//
// ⚡⚡ (2027-01-01, the chart-speed sprint, `uct.press.dateSwap`: pressSwitch.js) A TYPED DATE'S CHART IS DRAWN BEFORE ENTER.
//
// A jump to a date on a wide view drew the whole chart in Enter's own task. The double buffer's hidden chart now takes the
// front's ticker at the typed date, and Enter shows it (useDoubleBuffer `dateDraft`). This file answers the one question before
// that: ARE THE DATE'S CANDLES ON THE PAGE? Until they are, the hidden chart keeps the next ticker.
import { barsNowFor, anchorOfKey } from './useDoubleBuffer'
import { shadowWhole } from './shadowWhole'
import { rowsLeftOfDate } from './paintLog'
import { isNativeTf } from './timeframes'
import { afterPaint } from '../../utils/afterPaint'

/** How often the page's memory is asked while the candles are on their way, and for how long. */
export const DATE_BARS_POLL_MS = 20
export const DATE_BARS_GIVE_UP_MS = 15000

/** How many of `bars` (ascending) are at or before `date` ('YYYY-MM-DD'): the chart's own day boundary, its end in UTC
 *  (StockChart lastAnchorIdx, one more than its answer). */
export function rowsThrough(bars, date) {
  const end = Date.parse(`${date}T23:59:59Z`)
  if (!Array.isArray(bars) || !Number.isFinite(end)) return 0
  const ms = (t) => (typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : Date.parse(String(t).length <= 10 ? `${t}T00:00:00Z` : String(t)))
  let lo = 0, hi = bars.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ms(bars[mid].t) <= end) lo = mid + 1; else hi = mid }
  return lo
}

/** Does the page hold what `sym`'s chart on `tf` draws at `key` (`date|width`): a candle at or before the date, and the view and
 *  its lookback before it (or a history with nothing older to come)? Reads only; anything unknown is no. */
export function dateBarsIn({ sym, tf, ext = false, key }) {
  const a = anchorOfKey(key)
  // (a custom timeframe reads no window at a date: its jump stays as it was)
  if (!a || !sym || !isNativeTf(String(tf))) return false
  const report = { sym, tf: String(tf), ext: !!ext, cutoff: null, anchor: key }
  const rows = rowsThrough(barsNowFor(report), a.date)
  return rows > 0 && (rows >= rowsLeftOfDate(a.width) || shadowWhole(report))
}

/** `onIn(ask)` once, after the keystroke's paint and as soon as the candles of `ask` are in. Returns the cancel. */
export function whenDateBarsIn(ask, onIn) {
  const until = Date.now() + DATE_BARS_GIVE_UP_MS
  let timer = 0, off = null, live = true
  const look = () => {
    timer = 0
    if (!live) return
    let there = false
    try { there = dateBarsIn(ask) } catch { there = false }
    if (there) { live = false; onIn(ask) } else if (Date.now() < until) timer = setTimeout(look, DATE_BARS_POLL_MS)
  }
  off = afterPaint(look)
  return () => { live = false; clearTimeout(timer); off?.() }
}
