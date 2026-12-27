// (2026-12-26, R5) chart/historyLookback: how far back of a view's left edge a chart's drawing reads, or null (unknown).
// The default member's settings answer a number no larger than VIEW_LOOKBACK_ROWS (the averages 9 EMA, 20 EMA, 50 SMA,
// 200 SMA and the 252-bar HVC); every whole-history or anchored study, and any key the module does not name, answers null.
import { describe, it, expect } from 'vitest'
import { historyLookbackOf, maLookback, HVC_LOOKBACK } from './historyLookback'
import { mergeChartSettings } from './chartDefaults'
import { VIEW_LOOKBACK_ROWS } from './paintLog'

const base = () => mergeChartSettings({})
const ma = (id, maType, period, extra = {}) => ({ instanceId: id, defId: 'movingAverage', inputs: { source: 'close', period, maType, color: '#fff' }, hidden: false, ...extra })

describe('historyLookbackOf', () => {
  it("the default member's chart: the HVC's 252 bars, inside VIEW_LOOKBACK_ROWS", () => {
    const cs = base()
    expect(cs.indicatorInstances.map((i) => i.defId), 'non-vacuity: the four default averages are instances').toEqual(['movingAverage', 'movingAverage', 'movingAverage', 'movingAverage'])
    const lb = historyLookbackOf({ cs })
    expect(lb).toBe(HVC_LOOKBACK)
    expect(lb).toBeLessThanOrEqual(VIEW_LOOKBACK_ROWS)
    expect(historyLookbackOf({ cs: { ...cs, volume: { ...cs.volume, hvcEnabled: false } } }), 'no HVC: the 200 SMA').toBe(200)
  })

  it('the averages: SMA n, EMA n plus its settle, the longer types longer', () => {
    expect(maLookback('sma', 200)).toBe(200)
    expect(maLookback('ema', 20)).toBeGreaterThan(20)
    expect(maLookback('ema', 20)).toBeLessThan(150)
    expect(maLookback('ema', 200), 'a 200 EMA settles over ~900 rows').toBeGreaterThan(VIEW_LOOKBACK_ROWS)
    expect(maLookback('dema', 20)).toBe(2 * maLookback('ema', 20))
    expect(maLookback('tema', 20)).toBe(3 * maLookback('ema', 20))
    expect(maLookback('hma', 100)).toBe(110)
    expect(maLookback('alma', 20), 'an unknown type').toBeNull()
    expect(maLookback('sma', 0)).toBeNull()
  })

  it('a 200 EMA instance answers its number, which is over the limit', () => {
    const cs = { ...base(), indicatorInstances: [ma('a', 'ema', 200)] }
    expect(historyLookbackOf({ cs })).toBeGreaterThan(VIEW_LOOKBACK_ROWS)
  })

  it('a presentation offset adds its bars; a deleted instance counts nothing', () => {
    const cs = { ...base(), volume: { ...base().volume, hvcEnabled: false }, indicatorInstances: [ma('a', 'sma', 200, { presentation: { offset: -30 } }), { instanceId: 'b', deleted: true }] }
    expect(historyLookbackOf({ cs })).toBe(230)
  })

  it.each([
    ['an AVWAP / any other definition', (cs) => ({ ...cs, indicatorInstances: [...cs.indicatorInstances, { instanceId: 'x', defId: 'avwap', inputs: { anchor: 'year' } }] })],
    ['an RS line', (cs) => ({ ...cs, indicatorInstances: [{ instanceId: 'r', defId: 'rsLine', inputs: { lookback: 252 } }] })],
    ['another definition whose inputs read like an average (a script)', (cs) => ({ ...cs, indicatorInstances: [{ ...ma('p', 'sma', 14), defId: 'pine:myScript' }] })],
    ['an average on another timeframe', (cs) => ({ ...cs, indicatorInstances: [ma('a', 'sma', 50, { calculationTimeframe: 'D' })] })],
    ['an average of another indicator', (cs) => ({ ...cs, indicatorInstances: [{ ...ma('a', 'sma', 5), inputs: { source: 'inst:rsi:value', period: 5, maType: 'sma' } }] })],
    ['an enabled comparison', (cs) => ({ ...cs, comparisonSymbols: [{ sym: 'SPY', enabled: true }] })],
    ['Heikin Ashi', (cs) => ({ ...cs, heikinAshi: true })],
    ['swing labels', (cs) => ({ ...cs, swingLabels: { ...cs.swingLabels, enabled: true } })],
    ['volume profile', (cs) => ({ ...cs, indicators: { volumeProfile: { ...cs.indicators.volumeProfile, enabled: true } } })],
    ['patterns', (cs) => ({ ...cs, showPatterns: true })],
    ['Chart IQ', (cs) => ({ ...cs, showChartIq: true })],
    ['UCT Intelligence', (cs) => ({ ...cs, uctIntelligence: { on: true } })],
    ['dark pool', (cs) => ({ ...cs, darkPool: { ...cs.darkPool, enabled: true } })],
    ['a signature layer', (cs) => ({ ...cs, signature: { ...cs.signature, gexWalls: true } })],
    ['a volume-pane oscillator', (cs) => ({ ...cs, volumeOverlayIndicators: ['rsi'] })],
    ['the 24-hour view', (cs) => ({ ...cs, overnightSession: true })],
    ['a chart type not drawn bar by bar', (cs) => ({ ...cs, chartType: 'renko' })],
    ['a key this module does not name', (cs) => ({ ...cs, somethingNew: { enabled: true } })],
    ['an instance key this module does not name', (cs) => ({ ...cs, indicatorInstances: [ma('a', 'sma', 50, { binding: 'x' })] })],
  ])('unknown (null): %s', (_, edit) => {
    expect(historyLookbackOf({ cs: edit(base()) })).toBeNull()
  })

  it('unknown: a host comparison symbol, no settings', () => {
    expect(historyLookbackOf({ cs: base(), compare: 'SPY' })).toBeNull()
    expect(historyLookbackOf({ cs: null })).toBeNull()
  })

  it("the host's own overlays and volume average count", () => {
    const cs = { ...base(), volume: { ...base().volume, hvcEnabled: false }, indicatorInstances: [] }
    expect(historyLookbackOf({ cs, overlays: [{ type: 'SMA', period: 300 }] })).toBe(300)
    expect(historyLookbackOf({ cs, overlays: [{ type: 'EMA', period: 200 }] })).toBeGreaterThan(VIEW_LOOKBACK_ROWS)
    expect(historyLookbackOf({ cs, volumeMa: 50 })).toBe(50)
    expect(historyLookbackOf({ cs, overlays: [{ type: 'SMA' }] }), 'an overlay with no period').toBeNull()
  })
})
