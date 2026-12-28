// The shared table of chart/historyLookback answers (2026-12-26): settings in, rows (or null) out. Not a test file: each
// caller's rail (the switch floor's, the date-window trim's) imports it and drives its own rule with the same cases, so
// the two cannot drift on what a chart reads. Exact numbers: a change to the settle cutoff or a lookback must change here.
import { mergeChartSettings } from '../chartDefaults'

const noHvc = (cs) => ({ ...cs, volume: { ...cs.volume, hvcEnabled: false } })
/** A plain moving-average instance (the shape maAdoption writes). */
export const maInstance = (id, maType, period, extra = {}) => ({ instanceId: id, defId: 'movingAverage', inputs: { source: 'close', period, maType, color: '#fff' }, hidden: false, ...extra })
const only = (...insts) => (cs) => ({ ...noHvc(cs), indicatorInstances: insts })
const avwap = (anchor) => ({ instanceId: 'v', defId: 'avwap', inputs: anchor === undefined ? {} : { anchor } })

/** [name, edit(merged default settings) -> settings, extra historyLookbackOf args, expected rows or null]. */
export const LOOKBACK_CASES = Object.freeze([
  ['the default chart (9 / 20 EMA, 50 / 200 SMA, the 252-bar HVC)', (cs) => cs, {}, 252],
  ['the default chart, HVC off: the 200 SMA', noHvc, {}, 200],
  ['EMA 9', only(maInstance('a', 'ema', 9)), {}, 63],
  ['EMA 20', only(maInstance('a', 'ema', 20)), {}, 140],
  ['EMA 57: the longest EMA within 400 rows', only(maInstance('a', 'ema', 57)), {}, 399],
  ['EMA 58', only(maInstance('a', 'ema', 58)), {}, 406],
  ['EMA 70', only(maInstance('a', 'ema', 70)), {}, 490],
  ['EMA 71', only(maInstance('a', 'ema', 71)), {}, 497],
  ['EMA 200', only(maInstance('a', 'ema', 200)), {}, 1400],
  ['SMMA 31: the longest SMMA within 400 rows', only(maInstance('a', 'smma', 31)), {}, 397],
  ['SMMA 32', only(maInstance('a', 'smma', 32)), {}, 410],
  ['SMMA 39', only(maInstance('a', 'smma', 39)), {}, 501],
  ['SMMA 40', only(maInstance('a', 'smma', 40)), {}, 514],
  ['DEMA 20: two EMAs', only(maInstance('a', 'dema', 20)), {}, 280],
  ['TEMA 20: three EMAs', only(maInstance('a', 'tema', 20)), {}, 420],
  ['HMA 100', only(maInstance('a', 'hma', 100)), {}, 110],
  ['HMA 50', only(maInstance('a', 'hma', 50)), {}, 58],
  ['SMA 200 offset 30 back', only(maInstance('a', 'sma', 200, { presentation: { offset: -30 } })), {}, 230],
  ['a deleted instance counts nothing', only(maInstance('a', 'sma', 50), { instanceId: 'b', deleted: true }), {}, 50],
  ['session AVWAP, 1m regular hours: one session', only(avwap('session')), { tf: '1', session: 'rth' }, 390],
  ['session AVWAP, 1m extended hours: the 04:00-20:00 day', only(avwap('session')), { tf: '1', session: 'extended' }, 960],
  ['session AVWAP (anchor left out), 5m regular hours', only(avwap()), { tf: '5', session: 'rth' }, 78],
  ['session AVWAP, 60m extended hours', only(avwap('session')), { tf: '60', session: 'extended' }, 16],
  ['coin session AVWAP, 1m: the 24-hour UTC day', only(avwap('session')), { tf: '1', session: 'allDay' }, 1440],
  ['coin session AVWAP, 5m', only(avwap('session')), { tf: '5', session: 'allDay' }, 288],
  ['coin session AVWAP, 15m', only(avwap('session')), { tf: '15', session: 'allDay' }, 96],
  ['coin session AVWAP, 30m', only(avwap('session')), { tf: '30', session: 'allDay' }, 48],
  ['coin session AVWAP, 60m', only(avwap('session')), { tf: '60', session: 'allDay' }, 24],
  ['the same chart, another timeframe: the number is per timeframe (5m regular, then 1m regular)', only(avwap('session'), maInstance('a', 'sma', 50)), { tf: '5', session: 'rth' }, 78],
  ['the same chart, another timeframe: 1m regular', only(avwap('session'), maInstance('a', 'sma', 50)), { tf: '1', session: 'rth' }, 390],
  ['session AVWAP on the daily chart: unknown', only(avwap('session')), { tf: 'D', session: 'rth' }, null],
  ['session AVWAP with no timeframe: unknown', only(avwap('session')), { session: 'rth' }, null],
  ['session AVWAP with no session kind: unknown', only(avwap('session')), { tf: '5' }, null],
  ['session AVWAP with an unknown session kind: unknown', only(avwap('session')), { tf: '5', session: 'overnight' }, null],
  ['AVWAP anchored at the year: unknown', only(avwap('year')), { tf: '5', session: 'rth' }, null],
  ['AVWAP with an input the module does not name: unknown', only({ ...avwap('session'), inputs: { anchor: 'session', bands: 2 } }), { tf: '5', session: 'rth' }, null],
  ['an average with an input the module does not name: unknown', only({ ...maInstance('a', 'sma', 50), inputs: { source: 'close', period: 50, maType: 'sma', color: '#fff', smoothing: 3 } }), {}, null],
  ['a hidden average still counts (showing it never needs a new read)', only(maInstance('a', 'sma', 120, { hidden: true })), {}, 120],
  ['an hlc chart type: unknown (not in the bar-by-bar list)', (cs) => ({ ...cs, chartType: 'hlc' }), {}, null],
  ['the host volume average (an SMA)', only(), { volumeMa: 50 }, 50],
  ['the volume average from the settings when the host gives none', (cs) => ({ ...only()(cs), volume: { ...cs.volume, hvcEnabled: false, maPeriod: 30 } }), {}, 30],
  ['a host EMA overlay', only(), { overlays: [{ type: 'EMA', period: 20 }] }, 140],
  ['a host comparison symbol: unknown', (cs) => cs, { compare: 'SPY' }, null],
])

/** The merged default settings every case edits. */
export const lookbackBase = () => mergeChartSettings({})
