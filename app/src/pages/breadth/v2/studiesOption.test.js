/** Charts expansion (2026-12-01): the studies laid over the chart, read from the option. */
import { describe, it, expect } from 'vitest'
import { buildOption } from './chartOption'

const DATES = Array.from({ length: 40 }, (_x, i) => `2026-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, '0')}`)
const ramp = (a, step) => DATES.map((_d, i) => a + i * step)
const vals = { pct_above_50sma: ramp(10, 2), sp500_close: ramp(100, 1) }
const build = opts => buildOption(DATES, vals, ['pct_above_50sma'], { priceKey: 'sp500_close', ...opts })
const byId = opt => Object.fromEntries(opt.series.map(s => [s.id, s]))

describe('moving averages', () => {
  it('one average per breadth series, on its own axis, the raw line stepping back', () => {
    const s = byId(build({ ma: 10 }))
    expect(s['pct_above_50sma::ma10']).toMatchObject({ xAxisIndex: 0, yAxisIndex: 0, showSymbol: false })
    expect(s['pct_above_50sma::ma10'].data.slice(0, 9).every(v => v === null)).toBe(true)
    expect(s.pct_above_50sma.lineStyle.opacity).toBeLessThan(1)
  })
  it('the price pane takes its own 50 / 200-day averages, not the breadth one', () => {
    const s = byId(build({ ma: 10, priceMa: [50, 200] }))
    expect(s['sp500_close::ma50']).toBeTruthy()
    expect(s['sp500_close::ma200']).toBeTruthy()
    expect(s['sp500_close::ma10']).toBeUndefined()
  })
  it('a hidden series hides its average with it', () => {
    const opt = build({ ma: 10, hidden: new Set(['pct_above_50sma']) })
    const ma = opt.series.find(s => s.id === 'pct_above_50sma::ma10')
    expect(opt.legend.selected[ma.name]).toBe(false)
  })
})

describe('bands, drawdowns and the measured span', () => {
  it('a percentile band is two rules in the series\' own colour', () => {
    const s = byId(build({ bands: 'pctile', colours: { pct_above_50sma: '#123456' } }))
    const rules = s.pct_above_50sma.markLine.data.filter(d => d.yAxis !== undefined)
    expect(rules.map(r => r.label.formatter)).toEqual(['p90', 'p10'])
    expect(rules.every(r => r.lineStyle.color === '#123456')).toBe(true)
  })
  it('drawdowns shade every pane and are labelled once (top pane)', () => {
    const opt = build({ drawdowns: [{ from: DATES[3], to: DATES[9], depth: -24.4 }] })
    const areas = opt.series.filter(s => !s.id.includes('::')).map(s => s.markArea?.data.find(([a]) => a.xAxis === DATES[3]))
    expect(areas.every(Boolean)).toBe(true)
    expect(areas.filter(([a]) => a.label.show)).toHaveLength(1)
    expect(areas[0][0].label.formatter).toBe('-24%')
  })
  it('the measured span is shaded on every pane', () => {
    const opt = build({ measure: { from: DATES[5], to: DATES[15] } })
    for (const s of opt.series) expect(s.markArea.data.some(([a, b]) => a.xAxis === DATES[5] && b.xAxis === DATES[15])).toBe(true)
  })
})

describe('the price pane', () => {
  it('is named by the picker and can go log (framed on the data, not powers of ten)', () => {
    const opt = build({ priceLabel: 'Nasdaq 100', priceLog: true })
    const y = opt.yAxis.at(-1)
    expect(y.name).toBe('Nasdaq 100')
    expect(y.type).toBe('log')
    expect(y.min({ min: 100 })).toBeCloseTo(97)
    expect(opt.series.find(s => s.id === 'sp500_close').name).toBe('Nasdaq 100')
  })
  it('a log price pane with a non-positive value is refused, and says so', () => {
    const opt = buildOption(DATES, { ...vals, sp500_close: ramp(-5, 1) }, ['pct_above_50sma'], { priceKey: 'sp500_close', priceLog: true })
    expect(opt.yAxis.at(-1).type).toBe('value')
    expect(opt.__refusals.map(r => r.unit)).toContain('price')
  })
})

describe('the zoom and show-as', () => {
  it('the visible window rides every rebuild (both zooms), so a rebuild never resets it', () => {
    const opt = build({ zoom: { start: 40, end: 90 } })
    for (const z of opt.dataZoom) expect([z.start, z.end]).toEqual([40, 90])
  })
  it('measure mode stops the drag from panning; the wheel still zooms', () => {
    expect(build({ measureMode: true }).dataZoom[0].moveOnMouseMove).toBe(false)
    expect(build({}).dataZoom[0].moveOnMouseMove).toBe(true)
  })
  it('show-as puts every series on one shared, named axis', () => {
    const opt = buildOption(DATES, { a: ramp(1, 1), b: ramp(1, 1) }, ['pct_above_50sma', 'new_52w_highs'],
      { unitFn: () => 'norm', axisName: 'pctile' })
    expect(opt.grid).toHaveLength(1)
    expect(opt.yAxis[0].name).toBe('pctile')
  })
  it('the readout replaces the floating tooltip box', () => {
    expect(build({}).tooltip.showContent).toBe(false)
  })
})
