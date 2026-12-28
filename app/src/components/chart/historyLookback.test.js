// (2026-12-26) chart/historyLookback: how far back of a view's left edge a chart's drawing reads, or null (unknown). One
// authority for the switch floor (paintLog viewNeedOfSpan) and the date-window trim. Exact values pinned in the shared
// table (__fixtures__/historyLookback.cases.js); every whole-history or anchored study, and any key the module does not name, is null.
import { describe, it, expect } from 'vitest'
import { historyLookbackOf, maLookback, sessionRows, HVC_LOOKBACK, SETTLE_LN } from './historyLookback'
import { LOOKBACK_CASES, lookbackBase as base, maInstance as ma } from './__fixtures__/historyLookback.cases'

describe('historyLookbackOf: the shared table', () => {
  it('non-vacuity: the default chart carries the four averages as instances and the HVC', () => {
    const cs = base()
    expect(cs.indicatorInstances.map((i) => [i.defId, i.inputs.maType, i.inputs.period])).toEqual([
      ['movingAverage', 'ema', 9], ['movingAverage', 'ema', 20], ['movingAverage', 'sma', 50], ['movingAverage', 'sma', 200],
    ])
    expect(cs.volume.hvcEnabled).toBe(true)
  })

  it.each(LOOKBACK_CASES)('%s', (_, edit, args, want) => {
    expect(historyLookbackOf({ cs: edit(base()), ...args })).toBe(want)
  })
})

describe('maLookback and sessionRows', () => {
  it('the settle cutoff is e^-12 of the seed', () => {
    expect(SETTLE_LN).toBe(12)
    const a = 2 / 21, k = maLookback('ema', 20) - 20
    expect((1 - a) ** k, 'EMA 20: the seed weighs under e^-12 after its rows').toBeLessThan(Math.exp(-12))
    expect((1 - a) ** (k - 1), 'and not one row sooner').toBeGreaterThanOrEqual(Math.exp(-12))
    const b = 1 / 40, j = maLookback('smma', 40) - 40
    expect((1 - b) ** j).toBeLessThan(Math.exp(-12))
    expect((1 - b) ** (j - 1)).toBeGreaterThanOrEqual(Math.exp(-12))
  })

  it('the window averages read their length; unknown types and periods are null', () => {
    for (const t of ['sma', 'wma', 'vwma', 'lsma']) expect(maLookback(t, 200)).toBe(200)
    expect(maLookback('ema', 1), 'EMA 1 is the price').toBe(1)
    expect(maLookback('alma', 20)).toBeNull()
    expect(maLookback('rma', 20), 'not a moving-average type of the definition').toBeNull()
    expect(maLookback('sma', 0)).toBeNull()
    expect(maLookback('sma', 'x')).toBeNull()
  })

  it('a session holds the rows of its minutes at the timeframe', () => {
    expect([1, 5, 15, 30, 60].map((t) => sessionRows(String(t), 'rth'))).toEqual([390, 78, 26, 13, 7])
    expect([1, 5, 15, 30, 60].map((t) => sessionRows(String(t), 'extended'))).toEqual([960, 192, 64, 32, 16])
    expect([1, 5, 15, 30, 60].map((t) => sessionRows(String(t), 'allDay')), 'a coin: the 24-hour day').toEqual([1440, 288, 96, 48, 24])
    expect(sessionRows('D', 'rth')).toBeNull()
    expect(sessionRows('240', 'rth')).toBeNull()
    expect(sessionRows(null, 'rth')).toBeNull()
    expect(sessionRows('5'), 'no kind').toBeNull()
    expect(sessionRows('5', true), 'not a kind').toBeNull()
    expect(sessionRows('5', 'constructor'), 'not a kind').toBeNull()
  })

  it('no bound: a number over any caller limit is returned as is', () => {
    expect(historyLookbackOf({ cs: { ...base(), indicatorInstances: [ma('a', 'sma', 5000)] } })).toBe(5000)
    expect(HVC_LOOKBACK).toBe(252)
  })
})

describe('historyLookbackOf: unknown (null)', () => {
  it.each([
    ['an AVWAP at another anchor', (cs) => ({ ...cs, indicatorInstances: [...cs.indicatorInstances, { instanceId: 'x', defId: 'avwap', inputs: { anchor: 'week' } }] })],
    ['an RS line', (cs) => ({ ...cs, indicatorInstances: [{ instanceId: 'r', defId: 'rsLine', inputs: { lookback: 252 } }] })],
    ['another definition whose inputs read like an average (a script)', (cs) => ({ ...cs, indicatorInstances: [{ ...ma('p', 'sma', 14), defId: 'pine:myScript' }] })],
    ['an average on another timeframe', (cs) => ({ ...cs, indicatorInstances: [ma('a', 'sma', 50, { calculationTimeframe: 'D' })] })],
    ['an average of another indicator', (cs) => ({ ...cs, indicatorInstances: [{ ...ma('a', 'sma', 5), inputs: { source: 'inst:rsi:value', period: 5, maType: 'sma' } }] })],
    ['an average of an unknown type', (cs) => ({ ...cs, indicatorInstances: [ma('a', 'alma', 20)] })],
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
  ])('%s', (_, edit) => {
    expect(historyLookbackOf({ cs: edit(base()), tf: '5', session: 'rth' })).toBeNull()
  })

  it('no settings; a host overlay with no period', () => {
    expect(historyLookbackOf({ cs: null })).toBeNull()
    expect(historyLookbackOf({})).toBeNull()
    expect(historyLookbackOf({ cs: base(), overlays: [{ type: 'SMA' }] })).toBeNull()
  })
})
