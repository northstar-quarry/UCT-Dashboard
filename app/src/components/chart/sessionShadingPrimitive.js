// Lightweight Charts v5 pane primitive: shades pre-market (04:00–09:30 ET) and
// post-market (16:00–20:00 ET) regions BEHIND the series (bottom z-order), so
// regular-hours price action stands out. Intraday timeframes only.
//
// Intraday chart times are ET-offset unix seconds (barTime.toChartTime, offset
// resolved per instant), so reading them via UTC getters yields the Eastern clock.

import { handedMemo } from './optionsCovered'
import { rthCloseMinuteOfChartTime } from './barTime'

const PRE_START = 4 * 60          // 04:00
const RTH_START = 9 * 60 + 30     // 09:30
const POST_END = 20 * 60          // 20:00
// The regular close is the DAY's close (13:00 on an NYSE half-day) — barTime owns it.

// Classify a bar's session from its ET-offset unix-seconds timestamp.
// Returns 'pre' | 'post' | null (null = regular hours or closed = unshaded).
//
// PERF: minutes-past-midnight is derived arithmetically rather than through
// `new Date(tSec * 1000).getUTCHours()`. This runs once per bar per band pass, and
// on a deep extended-hours intraday chart that was thousands of Date allocations
// per pass — measurable GC pressure in the middle of a pan. The timestamps are
// already ET-offset unix seconds, so UTC-midnight modulo IS the Eastern clock;
// `%` handles negative (pre-1970) values via the double-mod, which never occurs in
// practice but keeps the function total.
//
// `overnight` (the 24-hour view only, never a default): a bar from 20:00 to 04:00 ET is 'overnight'. Without it such
// a bar is unshaded, as it always was (a symbol with no session, a futures or index chart, keeps its look).
export function classifySession(tSec, overnight = false) {
  if (!Number.isFinite(tSec)) return null
  const secOfDay = ((Math.floor(tSec) % 86400) + 86400) % 86400
  const m = Math.floor(secOfDay / 60)
  if (m >= PRE_START && m < RTH_START) return 'pre'
  if (m >= RTH_START && m < POST_END && m >= rthCloseMinuteOfChartTime(tSec)) return 'post'
  if (overnight && (m >= POST_END || m < PRE_START)) return 'overnight'
  return null
}

// Group consecutive shaded bars into bands. Each band: { from, to, type } where
// from/to are CHART time values. `shift` maps a raw bar timestamp to the chart's
// time value (adjustTime = barTime.toChartTime). It MUST be applied so that (a) the
// session is classified on Eastern clock time and (b) from/to match the series'
// time scale — otherwise timeToCoordinate() misplaces the band and nothing draws.
export function computeSessionBands(bars, shift, { overnight = false } = {}) {
  const bands = []
  if (!Array.isArray(bars) || bars.length === 0) return bands
  const toChartTime = (typeof shift === 'function') ? shift : (t => t)
  let cur = null
  for (const b of bars) {
    const raw = b?.t
    const t = (typeof raw === 'number') ? toChartTime(raw) : raw   // ET-shifted chart time
    const type = classifySession(typeof t === 'number' ? t : NaN, overnight)
    if (type && cur && cur.type === type) {
      cur.to = t
    } else {
      if (cur) bands.push(cur)
      cur = type ? { from: t, to: t, type } : null
    }
  }
  if (cur) bands.push(cur)
  return bands
}

function withAlpha(hex, alpha) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '')
  if (!m) return `rgba(120,140,170,${alpha})`
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`
}

/**
 * Index of the first band whose `to` reaches `from` (bands are in time order, as
 * computeSessionBands builds them). Non-numeric times (never on an intraday chart)
 * answer 0, so the draw walks every band as before.
 */
export function firstBandReaching(bands, from) {
  if (typeof from !== 'number' || !Number.isFinite(from)) return 0
  let lo = 0, hi = bands.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const to = bands[mid]?.to
    if (typeof to === 'number' && to < from) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Width of one bar slot in media pixels: the distance between two adjacent logical indexes
 * (LWC places bar i at a fixed barSpacing step). Falls back to the time scale's configured
 * barSpacing, then 0 (a 0 slot keeps the band to its bars' centers, never wider).
 */
export function barSlotWidth(ts) {
  try {
    const a = ts.logicalToCoordinate?.(0)
    const b = ts.logicalToCoordinate?.(1)
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) return b - a
  } catch { /* fall through */ }
  try {
    const s = ts.options?.()?.barSpacing
    if (Number.isFinite(s) && s > 0) return s
  } catch { /* fall through */ }
  return 0
}

/**
 * A band's [left, right) in device pixels: its first and last bar centers widened by half a
 * slot each side, then rounded to whole pixels. Rounding the SHARED edge the same way on both
 * sides is what makes neighbouring bands meet exactly (no gap, no double-painted column).
 * Always at least one pixel wide.
 */
export function bandEdgesPx(x0, x1, slot, hpr = 1) {
  const half = (Number.isFinite(slot) && slot > 0) ? slot / 2 : 0
  const left = Math.round((Math.min(x0, x1) - half) * hpr)
  const right = Math.round((Math.max(x0, x1) + half) * hpr)
  return [left, Math.max(left + 1, right)]
}

// Factory → { primitive, setOptions }.
// opts: { enabled, bands:[{from,to,type}], preColor, postColor, opacity }
export function createSessionShadingPrimitive(initial) {
  // Time-of-day session tints (TradingView-style): pre-market (04:00-09:30 ET)
  // gets a faint warm SUNRISE amber; post-market (16:00-20:00 ET) a faint EVENING
  // blue. Deliberately low opacity so extended hours read as a subtle colored wash
  // over the near-black canvas without drowning the candles ("very faint").
  let opts = { enabled: false, bands: [], preColor: '#e0a94f', postColor: '#4a72c8', overnightColor: '#7d6bc9', opacity: 0.08, ...initial }
  let chart = null
  // ⚡ (2026-12-02) a setter handed what it already holds asks for no frame (chart/optionsCovered.js handedMemo)
  const memo = handedMemo()
  let requestUpdate = null
  let fills = null   // { pre, post } rgba strings for the current colors / opacity

  // ⭐ ONLY THE BANDS ON SCREEN (2026-11-18). This draws on EVERY frame (pan, zoom, crosshair
  // move, live tick), and it used to walk every band in the history with two timeToCoordinate
  // calls each. A deep extended-hours 1h chart (50,000 bars, ~23 years) holds ~11,600 bands,
  // twice over (price pane + volume pane): ~46,000 coordinate lookups a frame, measured live as
  // 70 ms frames and a skippy crosshair. A frame shows at most a few hundred bars, so the draw
  // binary-searches the first band reaching the visible range and stops past its end.
  const paneView = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw: (target) => {
        if (!opts.enabled || !opts.bands.length || !chart) return
        const ts = chart.timeScale()
        const bands = opts.bands
        let vr = null
        try { vr = ts.getVisibleRange?.() ?? null } catch { vr = null }
        const vTo = vr && typeof vr.to === 'number' ? vr.to : null
        const start = vr ? firstBandReaching(bands, vr.from) : 0
        if (!fills) fills = { pre: withAlpha(opts.preColor, opts.opacity), post: withAlpha(opts.postColor, opts.opacity), overnight: withAlpha(opts.overnightColor, opts.opacity) }
        const slot = barSlotWidth(ts)
        // ⭐ SEAMLESS BANDS (2026-12-13). A band used to span its first bar's CENTER to its last
        // bar's CENTER (±1px), so every session boundary showed ~one bar slot of bare canvas
        // between, e.g., post-market and the next pre-market. Each band now owns its bars' whole
        // slots: half a slot either side of the end bars. Adjacent bands are one slot apart in
        // logical index, so band A's right edge IS band B's left edge — and both are rounded to
        // the same device pixel in bitmap space, so there is no overlap and no anti-aliased seam.
        const paint = (ctx, hpr, height) => {
          ctx.save()
          for (let i = start; i < bands.length; i++) {
            const band = bands[i]
            if (vTo != null && typeof band.from === 'number' && band.from > vTo) break
            let x0, x1
            try { x0 = ts.timeToCoordinate(band.from); x1 = ts.timeToCoordinate(band.to) } catch { continue }
            if (x0 == null || x1 == null) continue
            const [left, right] = bandEdgesPx(x0, x1, slot, hpr)
            ctx.fillStyle = band.type === 'pre' ? fills.pre : band.type === 'overnight' ? fills.overnight : fills.post
            ctx.fillRect(left, 0, right - left, height)
          }
          ctx.restore()
        }
        if (typeof target.useBitmapCoordinateSpace === 'function') {
          target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio }) => paint(context, horizontalPixelRatio || 1, bitmapSize.height))
        } else {
          target.useMediaCoordinateSpace(({ context, mediaSize }) => paint(context, 1, mediaSize.height))
        }
      },
    }),
  }

  const primitive = {
    paneViews: () => [paneView],
    updateAllViews: () => {},
    attached: (param) => { chart = param.chart; requestUpdate = param.requestUpdate },
    detached: () => { chart = null; requestUpdate = null },
  }

  return {
    primitive,
    setOptions(patch) { if (memo.samePatch(patch)) return; opts = { ...opts, ...patch }; fills = null; if (requestUpdate) requestUpdate() },
  }
}
