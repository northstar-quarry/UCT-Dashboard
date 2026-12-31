// The picture → template step, on the owner's TC2000 screenshot as the reader answers it (2026-12-30): every average,
// every indicator, the black inside candles, the watermark's lines and sizes. Real settings writers, no stand-ins.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { templateFromPicture, buttonCode, seeThrough } from './pictureTemplate'
import { ZETA, ma, ind } from './__tests__/zetaPicture.fixture'
import { mergeChartSettings } from '../chartDefaults'
import { gridOptionsFor } from '../chartViewOptions'
import { chartTemplatesAfterSave, chartTemplateSettings } from '../chartTemplateApply'
import { getDefinition } from '../engine/nativeRegistry'
import { HEADER_STAT_BY_KEY } from '../headerStatCatalog'

const copy = (patch = () => {}) => { const z = JSON.parse(JSON.stringify(ZETA)); patch(z); return z }
const live = (cs) => cs.indicatorInstances.filter((i) => !i.deleted)

describe('a chart picture becomes a chart template', () => {
  const out = templateFromPicture(ZETA)
  const cs = out.settings

  it('every average in the picture, its kind, length and color, and none of the default ones', () => {
    const got = live(cs).filter((i) => i.defId === 'movingAverage').map((i) => [i.inputs.maType, i.inputs.period, i.inputs.color])
    expect(got).toHaveLength(5)
    expect(got).toEqual(expect.arrayContaining([['ema', 9, '#00c000'], ['ema', 20, '#ff00ff'], ['sma', 5, '#000000'], ['sma', 50, '#80ffff'], ['sma', 200, '#ff8000']]))
  })

  it('every indicator, with ATR and RSI inside the volume pane as in the picture', () => {
    const by = Object.fromEntries(live(cs).filter((i) => i.defId !== 'movingAverage').map((i) => [i.defId, i]))
    expect(Object.keys(by).sort()).toEqual(['atr', 'bb', 'rsi', 'vwap'])
    expect(by.bb.inputs).toMatchObject({ period: 20, stdDev: 2, color: '#696969' })
    expect(by.rsi.inputs).toMatchObject({ period: 14, color: '#c71585' })
    expect([by.atr.placement.target, by.rsi.placement.target]).toEqual(['volume', 'volume'])
    expect(out.missing).toEqual(['VWAP is on, and UCT draws it on intraday charts only'])
  })

  it('hollow candles by the previous close, black inside candles, the gradient, no grid, the label colors', () => {
    expect([cs.chartType, cs.candleColorMode, cs.candles.upColor, cs.candles.downColor, cs.candles.insideColor]).toEqual(['hollow', 'netchange', '#008000', '#800000', '#000000'])
    expect([cs.bgMode, cs.bgGradient]).toEqual(['gradient', { top: '#c6fff9', bottom: '#fcffc3' }])
    expect([cs.grid.visible, cs.grid.priceLabelColor, cs.grid.dateLabelColor]).toEqual([false, '#006400', '#000000'])
    expect([cs.volume.upColor, cs.volume.downColor, cs.volume.barStyle, cs.volume.displayIn, cs.volume.hvcEnabled]).toEqual(['#006400', '#8b0000', 'histogram', 'pane', false])
    expect(cs.prevDayLevels.high.enabled || cs.prevDayLevels.low.enabled || cs.prevDayLevels.close.enabled).toBe(false)
  })

  it('the watermark has the picture\'s four lines at the picture\'s sizes against the chart', () => {
    expect(cs.watermark.lines).toEqual({ ticker: true, company: true, sector: true, industry: true, theme: false, interval: false, logo: false })
    const zoom = Math.min(1000 / 752, 560 / 506)
    expect(cs.watermark.lineSizes.ticker).toBeCloseTo(65.7 * zoom, 0)
    expect(cs.watermark.lineSizes.company).toBeCloseTo(32.9 * zoom, 0)
    // the same picture on a chart twice as big: twice the size, so the mark covers the same part of the chart
    const big = templateFromPicture(ZETA, { pane: { w: 1504, h: 1012 } }).settings.watermark
    expect(big.lineSizes.ticker).toBeCloseTo(131.4, 0)
    // a chart half as big draws every mark smaller already (watermarkFit); the stored size makes up for it
    const small = templateFromPicture(ZETA, { pane: { w: 500, h: 336 } }).settings.watermark
    expect(small.lineSizes.ticker * 0.5).toBeCloseTo(65.7 * Math.min(500 / 752, 336 / 506), 0)
  })

  it('the timeframe, its buttons and the stats', () => {
    expect(out.tf).toBe('D')
    expect(cs.header.timeframes).toEqual(['5', '10', '15', '30', '60', '65', 'D', 'W'])
    expect(cs.header.customTimeframes).toEqual(['10', '65'])
    expect(cs.header.fields).toEqual(['price', 'earn', 'mcap', 'shares'])
    expect(out.name).toBe('TC2000 1D')
  })

  it('the volume pane keeps its share of the picture', () => {
    expect(cs.paneSizes.volume).toBeCloseTo(76 / (506 + 76), 3)
  })

  it('survives being saved, applied and read back', () => {
    const saved = chartTemplatesAfterSave([], out.name, cs)
    const back = mergeChartSettings(chartTemplateSettings(saved.template))
    expect(back).toEqual({ ...cs, preset: 'custom' })
    expect(back.candles.insideColor).toBe('#000000')
    expect(back.watermark.lineSizes).toEqual(cs.watermark.lineSizes)
  })
})

describe('what cannot be matched is said, never hidden', () => {
  it('a third candle color whose candles are not inside candles is not called one', () => {
    const out = templateFromPicture(copy((z) => { z.measured.special_candles = { special: 12, special_inside: 2, is_inside_bar: false } }))
    expect(out.settings.candles.insideColor).toBeUndefined()
    expect(out.missing.join(' ')).toMatch(/Some candles are #000000/)
  })
  it('an indicator UCT does not have is listed by its name, and a guessed length is marked', () => {
    const out = templateFromPicture(copy((z) => {
      z.read.indicators = [{ ...ma('sma', 21, '#112233'), certain: false }, { ...ind('not_available', [], '#445566', 'own'), label: 'Zanger Volume Ratio' }]
    }))
    expect(out.missing).toContain('Zanger Volume Ratio')
    expect(out.items.find((i) => i.label === 'SMA 21').guess).toBe(true)
  })
  it('a broken answer still builds a chart and throws nothing', () => {
    expect(templateFromPicture({}).settings.chartType).toBe('candles')
    expect(templateFromPicture({ read: { indicators: [{ id: 'rsi' }], watermark: { visible: true } }, measured: {} }).settings.watermark.visible).toBe(false)
  })
})

describe('the small readers', () => {
  it('timeframe buttons as other platforms print them', () => {
    expect(['5m', '1h', 'D', '1 day', 'W', '1M', '3 min', '65', '1/2D', 'YTD', 'All'].map(buttonCode)).toEqual(['5', '60', 'D', 'D', 'W', 'M', '3', '65', null, null, null])
  })
  it('a see-through mark shows the picture\'s color on its own background', () => {
    const { color, opacity } = seeThrough('#bdd7bc', '#e0ffdf')
    expect(opacity).toBeLessThan(0.2)
    const over = [1, 3, 5].map((i) => Math.round(parseInt(color.slice(i, i + 2), 16) * opacity + parseInt('#e0ffdf'.slice(i, i + 2), 16) * (1 - opacity)))
    ;[0xbd, 0xd7, 0xbc].forEach((v, i) => expect(Math.abs(over[i] - v)).toBeLessThanOrEqual(1))
  })
})

describe('the owner\'s first live try (2026-12-31)', () => {
  const answer = (over = {}) => ({ ...ZETA, read: { ...ZETA.read, markers: { earnings: true, dividends: true, splits: false }, ...over.read }, measured: { ...ZETA.measured, ...over.measured } })
  it('a faint dashed grid stays faint and dashed', () => {
    const { settings } = templateFromPicture(answer({ measured: { grid: { horizontal: true, vertical: true, color: '#2a2a2a', style: 'dashed' } } }))
    expect([settings.grid.color, settings.grid.style]).toEqual(['#2a2a2a', 'dashed'])
    expect(gridOptionsFor(settings, settings.grid.color).horzLines).toEqual({ color: '#2a2a2a', style: 2 })
  })
  it('event markers wear the candle colors, and the averages are straight', () => {
    const { settings } = templateFromPicture(answer())
    const { upBorder, downBorder } = settings.candles
    expect([settings.markers.earningsBeat, settings.markers.earningsMiss, settings.markers.dividendColor]).toEqual([upBorder, downBorder, upBorder])
    expect(settings.straightAverages).toBe(true)
  })
  it('an anchored VWAP is named as something a template can\'t hold, never added as a line that would not draw', () => {
    const avwap = { ...ZETA.read.indicators[0], id: 'avwap', numbers: [], average_type: 'none' }
    const { settings, missing } = templateFromPicture(answer({ read: { indicators: [avwap] } }))
    expect(settings.indicatorInstances.filter((i) => i.defId === 'avwap')).toEqual([])
    expect(missing.join()).toMatch(/Anchored VWAP drawing tool/)
  })
})

describe('the server names only what UCT has', () => {
  const service = '../../../../../api/services/chart_from_picture.py'
  const py = readFileSync(fileURLToPath(new URL(service, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
  const table = (name) => py.slice(py.indexOf(`\n${name} = {`), py.indexOf('\n}\n', py.indexOf(`\n${name} = {`)))
  it('every indicator id is a definition that takes that many numbers', () => {
    const rows = [...table('INDICATORS').matchAll(/"(\w+)": "([^"]*)"/g)]
    expect(rows.length).toBeGreaterThan(40)
    for (const [, id, words] of rows) {
      const def = getDefinition(id)
      expect(def, id).toBeTruthy()
      if (/^(rsLine|rsRating|vwap|avwap)$/.test(id)) continue
      const n = def.inputs.filter((i) => i.type === 'int' || i.type === 'float').length
      expect([id, words ? words.split(',').length : 0]).toEqual([id, n])
    }
  })
  it('every stat is a header stat', () => {
    const keys = [...table('STATS').matchAll(/"(\w+)": "/g)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(40)
    expect(keys.filter((k) => !HEADER_STAT_BY_KEY[k])).toEqual([])
  })
})
