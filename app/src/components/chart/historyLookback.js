// app/src/components/chart/historyLookback.js — how far back of a view's left edge a chart's drawing reads, or "unknown".
//
// ⭐ (2026-12-26, one authority for two callers: the reviews of #6576 and #6571) TWO RULES ASK ONE QUESTION OF ONE CHART'S
// SETTINGS: the switch's 600-row floor (paintLog viewNeedOfSpan: may a narrow intraday view ask only its width plus the
// averages' 400 rows?) and the date-window trim (how many rows left of a dated view's first bar must a trimmed window
// keep?). Both need the rows back of the view's leftmost bar that the chart's drawing reads at that bar: the longest
// lookback of everything it computes from the rows. This module answers that RAW NUMBER, or null when it cannot say. It
// applies NO bound: each caller applies its own (the floor relaxes only at or under VIEW_LOOKBACK_ROWS; the trim keeps
// its own rows), and each reads null as "unknown: do exactly what you did before".
//
// ⛔⛔ FAIL CLOSED, BY AN ALLOW-LIST. chartDefaults.mergeChartSettings returns a HARD allow-list of keys; every one of them
// is named below as presentation (draws per bar, or not from the rows at all) or as a feature with a known lookback. Any
// key this file does not name, any instance field outside INSTANCE_KEYS, any definition other than a moving average of a
// price or a session-anchored AVWAP, an average computed on another timeframe or of another indicator, an anchored or
// whole-history study (an AVWAP at a week / month / year / swing, RS / Mansfield, Pine and JS scripts, volume profile,
// swing labels, patterns, Chart IQ, UCT Intelligence, dark pool, comparisons, Heikin Ashi, the 24-hour view) answers
// null. A feature added later is unknown here until someone names it.
//
// Lookbacks (rows back of the leftmost bar shown that its value at that bar reads):
//   SMA / WMA / VWMA / LSMA n: n. HMA n: n + ceil(sqrt n).
//   EMA n: n (its SMA seed, movingAverages emaOfSeries) plus the rows after which the seed's weight is under e^-12
//   (6e-6 of the price: no visible digit): ceil(SETTLE_LN / -ln(1 - alpha)), alpha = 2/(n+1) (about 6(n+1) rows).
//   SMMA n: the same form with alpha = 1/n (about 12n). DEMA / TEMA: 2x / 3x the EMA's (two / three chained EMAs).
//   A presentation offset adds its bars.
//   AVWAP anchored at the session: one whole session of the chart's timeframe, of the session KIND the caller names
//   (sessionRows: 'rth' the regular session, 'extended' the 04:00-20:00 ET day, 'allDay' the 24-hour UTC day a coin's
//   AVWAP resets on, indicators computeVWAP `utcDay`); any other anchor, or no kind: null.
// ⛔ (review of #6578, F2) INPUTS ARE ALLOW-LISTED PER DEFINITION (DEF_INPUTS, the definitions' own inputs in
// engine/nativeRegistry): an input either definition gains later (a smoothing length, an input timeframe, bands) is
// unknown here until someone names it, so the module fails closed, not open.
//   HVC (the 52-week volume high, chartDerived computeHVC): 252. The volume average (chartDerived volMaDataOf, an SMA):
//   its period. The host's overlays (StockChart resolvedOverlays): EMA when their type says so, else SMA.
// The marks anchored at the NEWEST row (the previous day's high / low / close, the pre-market levels) are not a lookback
// from the view's edge: a caller counting rows from the newest row sizes those itself (paintLog NEWEST_SESSIONS).
//
// ⚠️ NOT A LOOKBACK, NOT COVERED HERE: the highest-volume-ever bar (`markVolumeExtremes`, every /charts pane) is the
// highest of the rows HELD (chartDerived volExtremesOf), so it can move when the depth joins whatever this says (the
// review of #6576, F2: owned separately).
//
// PURE: no React, no store. Imports the tombstone test and the session's minutes only. Rails: historyLookback.test.js,
// with the shared table in __fixtures__/historyLookback.cases.js (both callers' rails can import it).
import { isInstanceTombstone } from './instanceShape'
import { RTH_OPEN_MIN, RTH_CLOSE_MIN } from './barTime'
import { RTH_VISIBLE_FRACTION } from '../../utils/barsBackfill'

/** The settle cutoff: a recursive average's seed weighs under e^-SETTLE_LN at the leftmost bar. */
export const SETTLE_LN = 12
/** chartDerived computeHVC's window (bars back of each bar it marks). */
export const HVC_LOOKBACK = 252

/** The chart types drawn bar by bar from that bar's own row (and, net-change colouring, the previous close). */
const PER_BAR_CHART_TYPES = new Set(['candles', 'hollow', 'bars', 'line', 'area'])
/** The price sources an average may read and stay a function of the rows alone. */
const PRICE_SOURCES = new Set(['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'volume'])
/** The keys of an indicator instance that say nothing about what it reads (engine/instances validateInstance). A
 *  `calculationTimeframe`, or any key not here, is unknown. */
const INSTANCE_KEYS = new Set(['instanceId', 'defId', 'defVersion', 'inputs', 'hidden', 'presentation', 'placement', 'visibility', 'display', 'adopted'])
/** The merged settings keys that draw nothing from the rows, or only bar by bar (colours, scales, panes, text, labels,
 *  drawings, markers placed by their own feeds, the marks anchored at the newest row). */
const PRESENTATION_KEYS = new Set([
  'background', 'bgGradient', 'bgMode', 'breadthChartType', 'candleColorMode', 'candles', 'compareHideBase', 'countdown',
  'crosshair', 'drawingDefaults', 'extendedHoursShading', 'grid', 'header', 'hideDrawings', 'invertScale', 'logScale',
  'markers', 'paneOrder', 'paneSeriesOrder', 'paneSizes', 'percentScale', 'positionCalc', 'preset', 'prevDayLevels',
  'sessionView', 'settingsVersion', 'showMaLabels', 'showPriceLabels', 'textColor', 'textSize', 'theme', 'watermark',
  'indicatorDefaults', 'scaleTime', 'sessionBreaks', 'preMarketLevels', 'nextEarningsMarker', 'priceAlertLines',
  'myTradeMarkers', 'scalePriceChartOnly', 'straightAverages',
])

/** The inputs each known definition declares (engine/nativeRegistry: movingAverage, avwap). Any other input key: unknown. */
const DEF_INPUTS = Object.freeze({
  movingAverage: new Set(['source', 'period', 'maType', 'color']),
  avwap: new Set(['anchor', 'color', 'lineStyle', 'lineWidth']),
})
/** Minutes per bar of each native intraday timeframe (barTime PERIOD_SECONDS' codes). */
const TF_MINUTES = Object.freeze({ 1: 1, 5: 5, 15: 15, 30: 30, 60: 60 })
/** The regular session's minutes (barTime: 09:30-16:00 ET) and the extended day's (04:00-20:00 ET: the regular session
 *  over its share of the day, barsBackfill RTH_VISIBLE_FRACTION). */
const RTH_SESSION_MIN = RTH_CLOSE_MIN - RTH_OPEN_MIN
const EXT_SESSION_MIN = Math.round(RTH_SESSION_MIN / RTH_VISIBLE_FRACTION)
/** The minutes of each session kind: 'rth' (09:30-16:00 ET), 'extended' (04:00-20:00 ET), 'allDay' (24 hours: a coin,
 *  whose day and AVWAP begin at 00:00 UTC). */
export const SESSION_MINUTES = Object.freeze({ rth: RTH_SESSION_MIN, extended: EXT_SESSION_MIN, allDay: 24 * 60 })

/** The rows one whole session of `kind` ('rth' | 'extended' | 'allDay') holds at native intraday timeframe `tf`
 *  ('1' ... '60'): the most (an early close holds fewer). null for any other timeframe (D / W / M, a custom one, none)
 *  or kind (none included: the caller must say which session its rows are). */
export function sessionRows(tf, kind) {
  const m = TF_MINUTES[String(tf)]
  const min = Object.prototype.hasOwnProperty.call(SESSION_MINUTES, kind) ? SESSION_MINUTES[kind] : null
  return m && min ? Math.ceil(min / m) : null
}

const _posInt = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null }
const _settle = (alpha) => (alpha >= 1 ? 0 : Math.ceil(SETTLE_LN / -Math.log(1 - alpha)))
const _emaRows = (n) => n + _settle(2 / (n + 1))

/** The rows back of a bar that a moving average of type `maType` over `period` reads, or null (an unknown type or period). */
export function maLookback(maType, period) {
  const n = _posInt(period)
  if (n == null) return null
  switch (String(maType || '').toLowerCase()) {
    case 'sma': case 'wma': case 'vwma': case 'lsma': return n
    case 'hma': return n + Math.ceil(Math.sqrt(n))
    case 'ema': return _emaRows(n)
    case 'dema': return 2 * _emaRows(n)
    case 'tema': return 3 * _emaRows(n)
    case 'smma': return n + _settle(1 / n)
    default: return null
  }
}

/** One indicator instance's lookback: 0 for a tombstone, null for what this module cannot say. */
function _instanceLookback(inst, tf, session) {
  if (!inst || typeof inst !== 'object') return null
  if (isInstanceTombstone(inst)) return 0   // (a deleted instance draws nothing)
  for (const k of Object.keys(inst)) if (!INSTANCE_KEYS.has(k)) return null
  const inp = inst.inputs
  if (!inp || typeof inp !== 'object') return null
  const known = DEF_INPUTS[inst.defId]
  if (!known || !Object.prototype.hasOwnProperty.call(DEF_INPUTS, inst.defId)) return null
  for (const k of Object.keys(inp)) if (!known.has(k)) return null
  if (inst.defId === 'avwap') return (inp.anchor ?? 'session') === 'session' ? sessionRows(tf, session) : null
  if (inst.defId !== 'movingAverage') return null
  if (inp.source != null && !PRICE_SOURCES.has(String(inp.source))) return null
  const lb = maLookback(inp.maType ?? 'sma', inp.period)
  if (lb == null) return null
  const off = Number(inst.presentation?.offset)
  return lb + (Number.isFinite(off) ? Math.abs(Math.trunc(off)) : 0)
}

// ⭐ (2026-12-29, chart/samePicture) THE BUILT-IN STUDIES THAT READ NOTHING BUT THEIR OWN CHART'S ROWS, and how far back:
// [the inputs the definition declares, with the default a stored instance that leaves one out is drawn with
// (engine/nativeRegistry; null: it says nothing about the reach), (inputs, tf, session) => rows]. The same fail-closed rule:
// a study, an input or an instance field not named here is unknown. Pinned to the registry's own inputs and defaults by
// historyLookback.rowStudies.test.js (an input a definition gains later turns that rail red, and the study unknown here).
//   Wilder's average over n (RSI, ATR): an SMMA. MACD: its slow EMA, then its signal's. Bollinger: its window.
//   Stochastic: the %K window, its smoothing, the %D average. VWAP: one whole session.
const _sum = (...v) => (v.some((x) => x == null) ? null : v.reduce((a, b) => a + b, 0))
const _longer = (a, b) => (a == null || b == null ? null : Math.max(a, b))
const ROW_STUDIES = Object.freeze({
  rsi: [{ period: 14, color: null }, (p) => _sum(1, maLookback('smma', p.period))],
  atr: [{ period: 14, color: null }, (p) => _sum(1, maLookback('smma', p.period))],
  macd: [{ fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, macdColor: null, signalColor: null },
    (p) => _sum(_longer(maLookback('ema', p.fastPeriod), maLookback('ema', p.slowPeriod)), maLookback('ema', p.signalPeriod))],
  bb: [{ period: 20, stdDev: null, color: null }, (p) => _posInt(p.period)],
  stoch: [{ kPeriod: 14, smoothK: 1, dPeriod: 3, kColor: null, dColor: null }, (p) => _sum(_posInt(p.kPeriod), _posInt(p.smoothK), _posInt(p.dPeriod))],
  vwap: [{ color: null, opacity: null, lineStyle: null, lineWidth: null, bands: null }, (p, tf, session) => sessionRows(tf, session)],
})
/** The built-in studies `rowStudyBack` answers for, by definition id: the inputs each may carry (the rail reads it). */
export const ROW_STUDY_INPUTS = Object.freeze(Object.fromEntries(Object.entries(ROW_STUDIES).map(([k, v]) => [k, v[0]])))

/** The rows back of a bar that one of the studies above reads at it, or null (any other instance): `studies` below. */
export function rowStudyBack(inst, tf = null, session = null) {
  if (!inst || typeof inst !== 'object') return null
  // (a chart's own averages, saved before averages were studies, come out of the merge with their unset fields spelled out,
  // `calculationTimeframe: undefined`: maAdoption `explicitReset`. A field without a value says nothing)
  if (Object.values(inst).includes(undefined)) {
    const set = Object.fromEntries(Object.entries(inst).filter(([, v]) => v !== undefined))
    return _instanceLookback(set, tf, session) ?? rowStudyBack(set, tf, session)
  }
  if (!Object.prototype.hasOwnProperty.call(ROW_STUDIES, inst.defId)) return null
  for (const k of Object.keys(inst)) if (!INSTANCE_KEYS.has(k)) return null
  const inp = inst.inputs
  if (!inp || typeof inp !== 'object') return null
  const [known, back] = ROW_STUDIES[inst.defId]
  for (const k of Object.keys(inp)) if (!Object.prototype.hasOwnProperty.call(known, k)) return null
  const lb = back({ ...known, ...inp }, tf, session)
  if (lb == null || !(lb >= 0)) return null
  const off = Number(inst.presentation?.offset)
  return lb + (Number.isFinite(off) ? Math.abs(Math.trunc(off)) : 0)
}

/** A host's own overlay (StockChart `resolvedOverlays`: `{type, period}`, drawn as EMA when type is 'EMA', else SMA). */
function _overlayLookback(o) {
  if (!o || typeof o !== 'object') return null
  return maLookback(String(o.type).toUpperCase() === 'EMA' ? 'ema' : 'sma', o.period)
}

/**
 * The rows back of the view's leftmost bar that the chart drawn with merged settings `cs` reads: a RAW number with no
 * bound, or null when this module cannot say (see the header).
 *   overlays  the host's resolved overlay list (StockChart `resolvedOverlays`)
 *   volumeMa  the volume average's period the chart draws (StockChart `volMaPeriodEff`); left out (undefined):
 *             `cs.volume.maPeriod`; an explicit 0 (or anything not a positive number): no volume average
 *   compare   a host comparison or index-pane symbol (any: null)
 *   tf        the timeframe the chart draws; session: the kind of session its rows are ('rth' | 'extended' | 'allDay',
 *             sessionRows). Both size a session AVWAP's reach; a timeframe or kind with no session size makes it unknown
 *   studies   (inst, tf, session) => rows back or null: asked of an instance this module cannot answer for (absent: null,
 *             as before). `rowStudyBack` is the one there is: its caller checks the rows it holds against the answer
 *             itself (the switch's floor and the date window's trim do not pass it)
 */
export function historyLookbackOf({ cs, overlays = [], volumeMa, compare = null, tf = null, session = null, studies = null } = {}) {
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
        for (const inst of v) if (!take(_instanceLookback(inst, tf, session) ?? (studies ? studies(inst, tf, session) : null))) return null
        break
      case 'volume':
        if (!v || typeof v !== 'object') return null
        if (v.hvcEnabled) take(HVC_LOOKBACK)
        break
      default: return null   // (a key this file does not name: unknown)
    }
  }
  for (const o of Array.isArray(overlays) ? overlays : []) if (!take(_overlayLookback(o))) return null
  const ma = _posInt(volumeMa === undefined ? cs.volume?.maPeriod : volumeMa)
  if (ma != null) take(ma)
  return lb
}
