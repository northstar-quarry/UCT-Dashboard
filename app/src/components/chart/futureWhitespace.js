// app/src/components/chart/futureWhitespace.js
//
// The chart's FUTURE AXIS: the empty slots past the newest candle (StockChart's hidden whitespace line). Moved out of
// StockChart.jsx on 2026-12-22 so the drawing clock's rail can ask the real axis (engine/__tests__/oneSessionCalendar.test.js):
// a daily slot is a session by `utils/marketSession.js::isSessionDayISO`, the ONE rule the clock asks too.

import { isSessionDayISO } from '../../utils/marketSession'

/** Seconds per intraday timeframe (the chart's own; daily and longer step by calendar). */
export const PERIOD_SECONDS = { '1': 60, '5': 300, '15': 900, '30': 1800, '60': 3600 }

// Build empty whitespace points extending the time axis past the last candle.
// `lastLwcTime` is the LWC time of the newest bar (a number for intraday, a
// 'YYYY-MM-DD' string for D/W/M — the SAME format the candle series uses, so the
// slots align exactly). Generates at least `minCount` future slots; when
// `targetSlot` is given (the upcoming-earnings day, string tfs only) it keeps
// going until that slot is included so the marker has a real coordinate. Capped
// so a far-out estimate can never balloon the series.
export function buildFutureWhitespace(lastLwcTime, tf, minCount, targetSlot = null) {
  const HARD_CAP = 260
  const out = []
  if (typeof lastLwcTime === 'number') {
    const step = PERIOD_SECONDS[tf] || 300
    const n = Math.min(HARD_CAP, Math.max(1, minCount))
    for (let i = 1; i <= n; i++) out.push({ time: lastLwcTime + i * step })
    return out
  }
  const base = String(lastLwcTime).slice(0, 10)
  const [y, m, d] = base.split('-').map(Number)
  if (!y || !m || !d) return out
  let cur = Date.UTC(y, m - 1, d)                          // UTC midnight of the last bar's day
  const fmt = (ms) => new Date(ms).toISOString().slice(0, 10)
  let made = 0, guard = 0
  while (guard++ < HARD_CAP * 8) {
    if (tf === 'M') {
      const dt = new Date(cur)
      cur = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 1)
    } else if (tf === 'W') {
      cur += 7 * 86400000                                  // +7 days from a Friday → next Friday (UTC, DST-proof)
    } else {
      cur += 86400000
      // daily: sessions only (weekdays that are not NYSE full holidays: no bar exists on a closed weekday like Labor Day,
      // so no phantom axis slot). ⛔ ONE RULE WITH THE DRAWING CLOCK (`engine/objectRenderState.js`): both ask
      // `isSessionDayISO`, so a drawing at `bar_index + N` stands in this axis's Nth slot.
      if (!isSessionDayISO(fmt(cur))) continue
    }
    const slot = fmt(cur)
    if (slot <= base) continue
    out.push({ time: slot })
    made++
    if (made >= minCount && (!targetSlot || slot >= targetSlot)) break
    if (out.length >= HARD_CAP) break
  }
  return out
}
