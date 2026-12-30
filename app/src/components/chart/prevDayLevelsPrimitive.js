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
//
// ⛔⛔ (2026-12-30) A PIECE OF A SESSION HAS NO HIGH, LOW OR CLOSE OF ITS OWN: null UNLESS THE WHOLE SESSION IS HELD. A 1m chart
// is painted from its newest 960 to 1,000 rows, and a busy name's extended day alone has 960: the "previous day" was its last
// rows, the lines stood at a wrong price and jumped by 70 to 200 px when the older rows came in. Whole, by any of:
//   a row before the session is held too (the walk meets it: a thin name's session may begin at any minute);
//   the session's first row held is its first minute (`openMin`, minutes after midnight ET: prevDayOpenMin);
//   `whole`: the caller knows that nothing older exists (a listing on its second day).
// So a line may come late; it never moves.
export function computePrevDayLevels(bars, dayShift = 0, openMin = 0, whole = false) {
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
  let held = whole
  for (let i = prevEnd; i >= 0; i--) {
    const b = bars[i]
    const t = timeOf(b)
    const d = dayOf(t)
    if (d < prevDay) { held = true; break }
    if (i === 0 && !held) held = (((Math.floor(t) + dayShift) % 86400) + 86400) % 86400 <= openMin * 60 + dayShift
    if (d !== prevDay || overnight(t)) continue
    const h = b.h ?? b.high, l = b.l ?? b.low, c = b.c ?? b.close
    if (h != null && h >= hi) { hi = h; hiT = t }
    if (l != null && l <= lo) { lo = l; loT = t }
    if (c != null && !closeSeen) { closeSeen = true; closeT = t; closeV = c }   // last candle of the day = close
  }
  if (!held || !Number.isFinite(hi) || !Number.isFinite(lo) || closeV == null) return null
  return {
    endTime: lastT,
    high: { price: hi, startTime: hiT },
    low: { price: lo, startTime: loT },
    close: { price: closeV, startTime: closeT },
  }
}

/** The first minute of a session, in minutes after midnight ET: 09:30 in the regular-hours view, 04:00 in the extended one,
 *  midnight for a name that trades around the clock (its day is the calendar's, whatever the view). */
export function prevDayOpenMin({ extended = false, aroundTheClock = false } = {}) {
  return aroundTheClock ? 0 : extended ? 240 : 570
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

/**
 * ONE CHART'S LINES, AND WHAT THEY STAND ON (2026-12-30). `state()`: null (none wanted), 'rows' (the rows held prove the session
 * whole), 'whole' (the store's word that nothing older exists does), or 'open': no line yet, for older rows may be on their way.
 *   draw(cfg, src)   the chart's pass. `cfg`: the lines' settings, null for none. `src`: { id (which chart's rows), bars() (read
 *     at use, never kept: a closure that names an array keeps a past symbol's bars alive), dayShift, openMin, whole() (asked
 *     only where the rows prove nothing), watch(cb) -> stop (tell me when the history settles; optional) }
 *   recheck(src)     a render: the store may say "whole" without another row, and no pass runs then. Nothing unless 'open'.
 *   late(cb)         'open' only (else false): call `cb` once when the lines of these rows' chart are drawn after all (the press's record)
 *   stands()         would these lines be drawn the same now? (chart/samePicture asks it of a hidden chart: 'open' is no)
 *   rest()           the chart goes: stop watching.
 */
export function createPrevDayLines() {
  const ctl = createPrevDayLevelsPrimitive()
  let state = null
  let cfg = null
  let src = null
  let stop = null
  let late = null
  const isWhole = () => { try { return src?.whole?.() === true } catch { return false } }
  const rest = () => { const s = stop; stop = null; try { s?.() } catch { /* the store went first */ } }
  const run = () => {
    const bars = src.bars()
    let lv = computePrevDayLevels(bars, src.dayShift, src.openMin)
    state = lv ? 'rows' : isWhole() ? 'whole' : 'open'
    if (state === 'whole') lv = computePrevDayLevels(bars, src.dayShift, src.openMin, true)
    ctl.setLines(buildPrevDayLines(lv, cfg), lv?.endTime)
    if (state === 'rows') src = null   // (nothing more is asked of it)
    if (state !== 'open' && late) { const f = late; late = null; if (lv) { try { f() } catch { /* a measurement only */ } } }
  }
  const recheck = (next = src) => {
    if (state !== 'open' || next?.id !== src.id) return
    src = next
    if (isWhole()) { rest(); run() }
  }
  return {
    primitive: ctl.primitive,
    draw(nextCfg, nextSrc) {
      rest()
      if (!nextCfg || nextSrc.id !== src?.id) late = null
      cfg = nextCfg
      src = nextSrc
      if (!cfg) { state = null; ctl.setLines([], null); return }
      run()
      if (state === 'open') { try { stop = src.watch?.(() => recheck()) || null } catch { stop = null } }
    },
    recheck,
    state: () => state,
    late: (cb) => { if (state !== 'open') return false; late = cb; return true },
    stands: () => state === null || state === 'rows' || (state === 'whole' && isWhole()),
    rest,
  }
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
