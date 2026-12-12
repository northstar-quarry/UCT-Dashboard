// Lightweight Charts v5 SERIES primitive: TC2000-style previous-day High / Low /
// Close lines on INTRADAY charts. Each is a horizontal segment at the prior
// session's H/L/C price, anchored at the candle that MADE that level (the high
// candle, the low candle, the session's last candle for the close) and extended
// rightward to the current candle — so it grows as new bars form.
//
// SERIES primitive (not pane): it needs BOTH priceToCoordinate (from the series)
// AND timeToCoordinate (from the chart) — the attached() param supplies both.
// CANVAS (not DOM) so branded screenshot export captures it (see levelZonesPrimitive).

const DASH = { solid: [], dashed: [5, 4], dotted: [1, 3] }
const NEAREST_LEFT = -1   // lightweight-charts MismatchDirection.NearestLeft

// Compute the previous session's H/L/C + the times of the candles that made them,
// plus the current (last) bar time, from the chart's INTRADAY bars. Intraday bar
// times are ET-offset unix seconds, so the ET calendar day is Math.floor(t/86400)
// (same basis sessionShadingPrimitive uses). Returns null for daily/weekly (string
// times) or when no prior session is loaded. Pure + exported for tests.
import { handedMemo } from './optionsCovered'
// `dayShift` (seconds, 0 unless the chart is in the 24-hour view): the trading day changes at 20:00 ET there, and the
// overnight bars themselves (20:00 to 04:00) are left out of the previous day's high, low and close, which stay the
// day session's own (the close is the last bar before 20:00, never an overnight print).
export function computePrevDayLevels(bars, dayShift = 0) {
  if (!Array.isArray(bars) || bars.length < 2) return null
  const timeOf = (b) => (b?.t ?? b?.time)              // raw or lightweight-charts format
  if (typeof timeOf(bars[0]) !== 'number') return null // intraday only (numeric epoch)
  const dayOf = (t) => Math.floor((t + dayShift) / 86400)
  // minutes into the (shifted) day: with a shift of 4 h, 20:00 to 04:00 ET is the first 8 hours of the trading day
  const overnight = dayShift ? (t) => ((((Math.floor(t) + dayShift) % 86400) + 86400) % 86400) < 8 * 3600 : () => false
  const lastT = timeOf(bars[bars.length - 1])
  const curDay = dayOf(lastT)
  let prevDay = null
  let prevEnd = -1
  for (let i = bars.length - 1; i >= 0; i--) {
    const d = dayOf(timeOf(bars[i]))
    if (d < curDay) { prevDay = d; prevEnd = i; break }
  }
  if (prevDay == null) return null
  // ⚡ (2026-12-12, eight linked charts) THE PREVIOUS SESSION IS READ, NOT THE HISTORY. This walked EVERY bar (a 60m chart
  // holds up to 40,000) on every pass of an intraday chart, for the one session before the newest: 0.85 ms of each
  // next-row press on a board of eight charts (traced). Bars are in ascending time (the library's own order, and the one
  // the search above already reads them in), so that session is the run ending at `prevEnd`: walked from its last bar
  // back to its first, it gives the same answer. Walking backwards an EQUAL high / low replaces the one found (`>=` /
  // `<=`), so the EARLIEST candle of a tie anchors the line, as the forward walk's strict compare kept it; the close is
  // the first candle met that has one: the session's last.
  let hi = -Infinity, lo = Infinity, hiT = null, loT = null, closeT = null, closeV = null, closeSeen = false
  for (let i = prevEnd; i >= 0; i--) {
    const b = bars[i]
    const t = timeOf(b)
    const d = dayOf(t)
    if (d < prevDay) break
    if (d !== prevDay || overnight(t)) continue
    const h = b.h ?? b.high, l = b.l ?? b.low, c = b.c ?? b.close
    if (h != null && h >= hi) { hi = h; hiT = t }
    if (l != null && l <= lo) { lo = l; loT = t }
    if (c != null && !closeSeen) { closeSeen = true; closeT = t; closeV = c }   // last candle of the day = close
  }
  if (!Number.isFinite(hi) || !Number.isFinite(lo) || closeV == null) return null
  return {
    endTime: lastT,
    high: { price: hi, startTime: hiT },
    low: { price: lo, startTime: loT },
    close: { price: closeV, startTime: closeT },
  }
}

// Build the draw-list of enabled line segments from the computed levels + the
// per-line settings blob ({ high/low/close: {enabled,color,style,width} }). Pure.
export function buildPrevDayLines(levels, cfg) {
  if (!levels || !cfg) return []
  const out = []
  for (const key of ['high', 'low', 'close']) {
    const c = cfg[key]
    const lv = levels[key]
    if (!c?.enabled || !lv || lv.price == null) continue
    out.push({
      key,
      price: lv.price,
      startTime: lv.startTime,
      color: c.color,
      style: c.style || 'dashed',
      width: c.width || 1,
    })
  }
  return out
}

export function createPrevDayLevelsPrimitive() {
  let lines = []          // [{ key, price, startTime, color, style, width }]
  let endTime = null
  let chart = null
  let series = null
  // ⚡ (2026-12-02) a setter handed what it already holds asks for no frame (chart/optionsCovered.js handedMemo)
  const memo = handedMemo()
  let requestUpdate = null

  const paneView = {
    zOrder: () => 'top',
    renderer: () => ({
      draw: (target) => {
        if (!chart || !series || lines.length === 0) return
        const ts = chart.timeScale()
        // Right end tracks the LIVE developing bar so the lines grow to the current
        // candle exactly like the MA overlays (which _extendOverlaysLive drags forward
        // on every tick). draw() runs on every chart repaint — including the
        // series.update() the live writers fire — and series.data() reflects that
        // update, so reading its last bar time here keeps the right end pinned to the
        // newest candle even between SWR refreshes (when the static `endTime` lags).
        let liveEnd = endTime
        // ⛔ ONE BY-INDEX LOOKUP, NEVER `series.data()` (2026-11-19). data() rebuilds every row of the
        // series as a new object, and this runs on EVERY repaint: on a 50,000-bar hourly chart it was
        // 23 ms of each flip's first 700 ms (production CPU profile) and a copy per pan/zoom frame.
        // The newest row is the same row data()'s last one was (the library's own search).
        try {
          const last = series.dataByIndex?.(Number.MAX_SAFE_INTEGER, NEAREST_LEFT)
          const lt = last?.time
          if (lt != null) liveEnd = lt
        } catch { /* lookup unavailable → fall back to endTime */ }
        try {
          target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
            ctx.save()
            for (const lv of lines) {
              let y
              try { y = series.priceToCoordinate(lv.price) } catch { continue }
              if (!Number.isFinite(y)) continue
              // Left end = the anchor candle (clamped to the left edge when it has
              // scrolled off). Right end = the current candle (full width if it's
              // past the right edge).
              let x0 = null
              try { x0 = ts.timeToCoordinate(lv.startTime) } catch { /* off-scale */ }
              if (x0 == null) x0 = 0
              let x1 = null
              try { x1 = liveEnd != null ? ts.timeToCoordinate(liveEnd) : null } catch { /* off-scale */ }
              if (x1 == null) x1 = mediaSize.width
              if (x1 <= x0) continue
              const yy = Math.round(y) + 0.5
              ctx.beginPath()
              ctx.strokeStyle = lv.color
              ctx.lineWidth = lv.width || 1
              ctx.setLineDash(DASH[lv.style] || [])
              ctx.moveTo(x0, yy)
              ctx.lineTo(x1, yy)
              ctx.stroke()
            }
            ctx.setLineDash([])
            ctx.restore()
          })
        } catch { /* never throw from draw() */ }
      },
    }),
  }

  const primitive = {
    paneViews: () => [paneView],
    updateAllViews: () => {},
    attached: (p) => { chart = p.chart; series = p.series; requestUpdate = p.requestUpdate },
    detached: () => { chart = null; series = null; requestUpdate = null },
  }

  return {
    primitive,
    setLines(next, end) {
      if (memo.same('lines', [Array.isArray(next) ? next : [], end ?? null])) return
      lines = Array.isArray(next) ? next : []
      endTime = end ?? null
      if (requestUpdate) requestUpdate()
    },
  }
}
