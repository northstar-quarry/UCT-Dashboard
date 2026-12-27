// app/src/components/chart/historyLookback.js — how far back of a view's left edge a chart's drawing reads, or "unknown".
//
// ⭐ (2026-12-26, the rig's R5 "short join": `hold prep:short:561/600`, a 60m view 65 bars across waiting 200-1,200 ms on
// the lake's join for 39 rows that sit left of its left edge) THE FLOOR OF 600 ROWS IS FOR AN UNKNOWN CHART. paintLog
// viewNeedOfSpan asks the view's width plus VIEW_LOOKBACK_ROWS (400: the longest average's 200 bars and a margin), and
// never fewer than COVER_ROWS (600: the default ~200-bar view). Under a narrower view (a 5m / 15m / 60m pane: 65-90 bars)
// the floor asks for 110-135 rows MORE than that rule, and they can change nothing the view draws when nothing the
// chart draws reads further back than 400 rows. This module says, for ONE chart's settings, how many rows its drawing
// reads back of the leftmost bar it shows (the longest lookback of everything it computes from the rows), or null when it
// cannot say. paintLog lowers the floor only on a number here no larger than VIEW_LOOKBACK_ROWS.
//
// ⛔⛔ FAIL CLOSED, BY AN ALLOW-LIST. chartDefaults.mergeChartSettings returns a HARD allow-list of keys; every one of them is
// named below as presentation (draws per bar or not from the rows at all) or as a feature with a known lookback. Any key
// this file does not name, any indicator instance that is not a plain moving average of a price, an average computed on
// another timeframe, an anchored or whole-history study (AVWAP, RS / Mansfield, Pine and JS scripts, volume profile,
// swing labels, patterns, Chart IQ, UCT Intelligence, dark pool, comparisons, Heikin Ashi, the 24-hour view) answers
// null, and the floor stays exactly as it was. A feature added later is unknown here until someone names it.
//
// Lookbacks (rows back of the leftmost bar shown that its value at that bar reads):
//   SMA / WMA / VWMA / LSMA n: n. HMA n: n + sqrt(n). EMA n: n (its SMA seed) plus the rows that take the seed's weight
//   under 1e-4 (EMA_SETTLE / -ln(1 - 2/(n+1)), ~4.6 (n+1)). DEMA / TEMA: 2x / 3x the EMA's. SMMA n (alpha 1/n): n plus
//   EMA_SETTLE * n. A presentation offset adds its bars. HVC (the 52-week volume high, chartDerived.computeHVC): 252.
//   The volume average (volMaDataOf, an SMA): its period.
// The session-anchored marks (previous day's high / low / close, pre-market levels, the day's change) read back from the
// NEWEST row, not from the view's edge: paintLog asks NEWEST_SESSIONS whole sessions for those, whatever this says.
//
// ⚠️ THE HIGHEST-VOLUME-EVER BAR (`markVolumeExtremes`, every /charts pane) is NOT a lookback: it is the highest of the
// rows HELD, and no first paint holds the whole history. A copy that covers the view paints at once from its held rows
// and the depth joins later (prefetch `_depthOnly` / network `_deferShown`), and a short copy's prepare joins only the
// lake pieces its frame draws (prefetch `_frameBars`), never the depth. So today's first paint of this very switch marks
// the highest of a partial series too; a few dozen fewer rows of it is the same mark, not a new kind of wrong.
//
// PURE: no React, no store; imports only the tombstone test. Read by StockChart, never by paintLog (which takes the number). Rail: historyLookback.test.js.
import { isInstanceTombstone } from './instanceShape'

/** EMA settle: ln(1e4), the rows (in units of 1/alpha) after which the seed's weight is under 1e-4. */
export const EMA_SETTLE = Math.log(1e4)
/** chartDerived.computeHVC's window (bars back of each bar it marks). */
export const HVC_LOOKBACK = 252

/** The chart types drawn bar by bar from that bar's own row (and, net-change colouring, the previous close). */
const PER_BAR_CHART_TYPES = new Set(['candles', 'hollow', 'bars', 'line', 'area'])
/** The price sources a moving average may read and stay a function of the rows alone. */
const PRICE_SOURCES = new Set(['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'volume'])
/** The keys of an indicator instance that say nothing about what it reads (engine/instances validateInstance). A
 *  `calculationTimeframe`, or any key not here, is unknown. */
const INSTANCE_KEYS = new Set(['instanceId', 'defId', 'defVersion', 'inputs', 'hidden', 'presentation', 'placement', 'visibility', 'display', 'adopted'])
/** The merged settings keys that draw nothing from the rows, or only bar by bar (colours, scales, panes, text, labels,
 *  drawings, markers placed by their own feeds, the session-anchored marks NEWEST_SESSIONS covers). */
const PRESENTATION_KEYS = new Set([
  'background', 'bgGradient', 'bgMode', 'breadthChartType', 'candleColorMode', 'candles', 'compareHideBase', 'countdown',
  'crosshair', 'drawingDefaults', 'extendedHoursShading', 'grid', 'header', 'hideDrawings', 'invertScale', 'logScale',
  'markers', 'paneOrder', 'paneSeriesOrder', 'paneSizes', 'percentScale', 'positionCalc', 'preset', 'prevDayLevels',
  'sessionView', 'settingsVersion', 'showMaLabels', 'showPriceLabels', 'textColor', 'textSize', 'theme', 'watermark',
  'indicatorDefaults', 'scaleTime', 'sessionBreaks', 'preMarketLevels', 'nextEarningsMarker', 'priceAlertLines',
  'myTradeMarkers', 'scalePriceChartOnly',
])

const _posInt = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null }
const _emaRows = (n) => n + Math.ceil(EMA_SETTLE / -Math.log(1 - 2 / (n + 1)))

/** The rows back of a bar that a moving average of type `maType` over `period` reads, or null (an unknown type / period). */
export function maLookback(maType, period) {
  const n = _posInt(period)
  if (n == null) return null
  switch (String(maType || '').toLowerCase()) {
    case 'sma': case 'wma': case 'vwma': case 'lsma': return n
    case 'hma': return n + Math.ceil(Math.sqrt(n))
    case 'ema': return _emaRows(n)
    case 'dema': return 2 * _emaRows(n)
    case 'tema': return 3 * _emaRows(n)
    case 'smma': return n + Math.ceil(EMA_SETTLE * n)
    default: return null
  }
}

/** One indicator instance's lookback: 0 for a tombstone, null for anything but a plain moving average of a price. */
function _instanceLookback(inst) {
  if (!inst || typeof inst !== 'object') return null
  if (isInstanceTombstone(inst)) return 0   // (a deleted instance: draws nothing)
  for (const k of Object.keys(inst)) if (!INSTANCE_KEYS.has(k)) return null
  if (inst.defId !== 'movingAverage') return null
  const inp = inst.inputs
  if (!inp || typeof inp !== 'object') return null
  if (inp.source != null && !PRICE_SOURCES.has(String(inp.source))) return null
  const lb = maLookback(inp.maType ?? 'sma', inp.period)
  if (lb == null) return null
  const off = Number(inst.presentation?.offset)
  return lb + (Number.isFinite(off) ? Math.abs(Math.trunc(off)) : 0)
}

/** A host's own overlay list (StockChart `resolvedOverlays`: `{type, period}`, drawn as EMA when type is 'EMA', else SMA). */
function _overlayLookback(o) {
  if (!o || typeof o !== 'object') return null
  return maLookback(String(o.type).toUpperCase() === 'EMA' ? 'ema' : 'sma', o.period)
}

/**
 * The rows back of the view's leftmost bar that the chart drawn with merged settings `cs` reads, or null when it cannot
 * say (see the header). `overlays`: the host's resolved overlay list (StockChart `resolvedOverlays`); `volumeMa`: the
 * volume average's period the chart draws (StockChart `volMaPeriodEff`; 0: none); `compare`: a host comparison symbol
 * (any: null).
 */
export function historyLookbackOf({ cs, overlays = [], volumeMa = 0, compare = null } = {}) {
  if (!cs || typeof cs !== 'object' || compare) return null
  let lb = 0
  const take = (n) => { if (n == null) return false; if (n > lb) lb = n; return true }
  for (const k of Object.keys(cs)) {
    if (PRESENTATION_KEYS.has(k)) continue
    const v = cs[k]
    switch (k) {
      case 'chartType': if (!PER_BAR_CHART_TYPES.has(String(v))) return null; break
      case 'heikinAshi': case 'showPatterns': case 'showChartIq': case 'overnightSession': if (v) return null; break
      case 'overlays': break   // (the slots are drawn through `overlays` below, the host's resolved list)
      case 'comparisonSymbols': if (Array.isArray(v) ? v.some((c) => c && c.enabled !== false) : v != null) return null; break
      case 'volumeOverlayIndicators': if (Array.isArray(v) ? v.length : v != null) return null; break
      case 'swingLabels': case 'darkPool': if (v?.enabled) return null; break
      case 'signature': if (v && typeof v === 'object' && Object.values(v).some(Boolean)) return null; break
      case 'indicators':
        if (v && typeof v === 'object' && Object.values(v).some((x) => x && x.enabled)) return null
        break
      case 'indicatorInstances':
        if (!Array.isArray(v)) return null
        for (const inst of v) if (!take(_instanceLookback(inst))) return null
        break
      case 'volume': {
        if (!v || typeof v !== 'object') return null
        if (v.hvcEnabled) take(HVC_LOOKBACK)
        break
      }
      default: return null   // (a key this file does not name: unknown)
    }
  }
  for (const o of Array.isArray(overlays) ? overlays : []) if (!take(_overlayLookback(o))) return null
  const ma = _posInt(volumeMa)
  if (ma != null) take(ma)
  return lb
}
