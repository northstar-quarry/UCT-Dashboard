// app/src/data/barStore/windowLookback.js — how far left of a dated view's first bar its indicators read (2026-12-26).
//
// ⛔⛔ (review of #6571, F1) A TRIMMED WINDOW KEEPS THE VIEW'S WIDTH PLUS THE LOOKBACK, AND THE LOOKBACK IS THE CHART'S
// OWN. The trim (network `_trimWindow`) lands the newest rows holding a view's drawn rows: its width plus the 400 rows
// `rowsLeftOfDate` leaves for the averages. An indicator that reads further (an AVWAP anchored at the year, a swing
// anchor, a Mansfield RS of 500, any Pine script: they start at bars[0]) would draw differently on the trimmed rows than
// on the whole read. So the chart's settings say how far its studies read (`chartWindowLookback`), and the drawn rows
// asked are raised by it (`drawnWithLookback`); a study this module cannot bound gives `NO_TRIM` and the read lands whole,
// exactly as before the trim.
//
// ⛔ FAILS CLOSED. Only what is listed here is bounded: a moving average over a price field (or volume) at the chart's
// own timeframe, the session AVWAP, the volume average. Everything else, a definition this module has never heard of
// included, is NO_TRIM. A new study is untrimmed until someone bounds it here.
//
// A pure leaf. `setChartLookback` keeps the charts mounted now (StockChart): the switch's prepare and the date box's
// read-ahead (prefetch, ChartWidget) ask before the chart that will show the rows has their key, so they use the largest
// lookback of every chart on the page; none mounted: NO_TRIM.
import { COVER_ROWS } from './coverRows'

/** The lookback the drawn rows already carry (paintLog VIEW_LOOKBACK_ROWS: `rowsLeftOfDate` = width + this). */
export const DRAWN_LOOKBACK_ROWS = COVER_ROWS - 200
/** A chart whose studies this module cannot bound: its windows land whole. */
export const NO_TRIM = Infinity
/** A study length above this is never trimmed (review of #6571, F1: RS new highs and Mansfield reach 500). */
export const MAX_TRIM_LENGTH = 400

const PRICE_SOURCES = new Set(['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'volume'])
// rows read per unit of length. A window average reads its length (an HMA n + sqrt(n) - 1: under 2n). A recursive one never
// forgets its seed (the SMA of its first n values, movingAverages emaColumn), so it is bounded where the seed's weight is
// about e^-10 or less (review of #6571 R2: n seed rows, then decay): EMA 6n rows, (1-2/(n+1))^5n ~ e^-10; SMMA/RMA 12n,
// (1-1/n)^11n ~ e^-11; DEMA/TEMA chain two/three EMAs (12n, 18n), about the same with a small polynomial factor. A $500
// price whose seed is 2% off is then about $5e-4 off: no displayed digit.
const MA_ROWS_PER_LENGTH = Object.freeze({ sma: 1, wma: 1, vwma: 1, lsma: 1, hma: 2, ema: 6, smma: 12, dema: 12, tema: 18 })
// 1m regular hours hold 390 rows a day: a session AVWAP at the view's first bar reads at most that far back
const SESSION_ROWS = 390

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** Rows an average of `type` and `period` reads (offset bars too), or NO_TRIM. */
function maRows(type, period, offset = 0) {
  const per = MA_ROWS_PER_LENGTH[String(type || 'sma').toLowerCase()]
  const n = Number(period)
  if (!per || !Number.isFinite(n) || n < 1 || n > MAX_TRIM_LENGTH) return NO_TRIM
  const off = Number(offset)
  return Math.ceil(n * per) + (Number.isFinite(off) ? Math.abs(Math.trunc(off)) : 0)
}

/** One engine instance's lookback (rows), or NO_TRIM. Hidden ones count: showing one never needs a new read. */
function instanceRows(inst) {
  if (!isObj(inst)) return NO_TRIM
  if (inst.deleted === true) return 0
  if (inst.calculationTimeframe) return NO_TRIM          // another timeframe's rows: not these
  const inputs = isObj(inst.inputs) ? inst.inputs : {}
  if (inst.defId === 'movingAverage') {
    const src = inputs.source ?? 'close'
    if (typeof src !== 'string' || !PRICE_SOURCES.has(src)) return NO_TRIM   // an average of another study: its lookback too
    // (the offset: `presentation`, else the input an alert reads, indicatorAlerts)
    return maRows(inputs.maType ?? 'sma', inputs.period ?? 5, inst.presentation?.offset ?? inputs.offset)
  }
  if (inst.defId === 'avwap') return (inputs.anchor ?? 'session') === 'session' ? SESSION_ROWS : NO_TRIM
  return NO_TRIM
}

/**
 * The rows left of a dated view's first drawn bar the chart's studies read (`cs`: the chart's settings), or NO_TRIM.
 * Counted on the regular-hours rows the trim counts (a trim only applies to a regular-hours view).
 */
export function chartWindowLookback(cs) {
  if (!isObj(cs)) return NO_TRIM
  let most = 0
  const take = (n) => { most = Math.max(most, n) }
  const insts = cs.indicatorInstances
  if (insts != null && !Array.isArray(insts)) return NO_TRIM
  for (const inst of insts || []) take(instanceRows(inst))
  const ovs = cs.overlays
  if (ovs != null && !Array.isArray(ovs)) return NO_TRIM
  for (const o of ovs || []) {
    if (!isObj(o)) return NO_TRIM
    if (o.removed === true || o.enabled === false) continue
    take(maRows(o.type, o.period, o.offset))
  }
  const volMa = Number(cs.volume?.maPeriod)
  if (Number.isFinite(volMa) && volMa > 0) take(maRows('ema', volMa))   // (its type is not stored: the longer reach)
  // studies drawn from every loaded row, or whose reach this module does not know
  if (Array.isArray(cs.volumeOverlayIndicators) && cs.volumeOverlayIndicators.length) return NO_TRIM
  if (isObj(cs.indicators) && Object.values(cs.indicators).some((v) => isObj(v) && v.enabled)) return NO_TRIM
  if (cs.swingLabels?.enabled || cs.showPatterns) return NO_TRIM
  return most
}

/** The drawn rows to ask (`drawn`: coverRows windowDrawnRows of width + DRAWN_LOOKBACK_ROWS) for studies reading `lookback`. */
export function drawnWithLookback(drawn, lookback) {
  if (!(Number.isFinite(lookback) && lookback >= 0)) return NO_TRIM
  if (!(drawn > 0)) return 0
  return drawn + Math.max(0, Math.ceil(lookback) - DRAWN_LOOKBACK_ROWS)
}

// chart id -> its lookback (the charts mounted now)
const mounted = new Map()
/** A mounted chart's lookback (`chartWindowLookback`); returns its removal. */
export function setChartLookback(id, lookback) {
  const entry = { lookback }
  mounted.set(id, entry)
  return () => { if (mounted.get(id) === entry) mounted.delete(id) }
}
/** The largest lookback of the charts mounted now; none: NO_TRIM (an ask before any chart is untrimmed). */
export function pageWindowLookback() {
  if (!mounted.size) return NO_TRIM
  let most = 0
  for (const { lookback: v } of mounted.values()) {
    if (!(Number.isFinite(v) && v >= 0)) return NO_TRIM
    most = Math.max(most, v)
  }
  return most
}
/** (tests) */
export function _resetChartLookbacksForTests() { mounted.clear() }
