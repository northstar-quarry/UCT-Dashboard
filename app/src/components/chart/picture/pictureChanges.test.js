// A change to what was read from a picture, through the real template builder.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { templateFromPicture } from './pictureTemplate'
import { applyChange, chartNow, CHANGE_NAMES } from './pictureChanges'
import { ZETA } from './__tests__/zetaPicture.fixture'

const SERVICE = '../../../../../api/services/chart_from_picture.py'
const after = (change, from = ZETA) => applyChange(from, change)
const set = (what, value, from) => templateFromPicture(after({ settings: [{ what, value }] }, from)).settings
const line = (l, from) => templateFromPicture(after({ lines: [{ number: 0, remove: false, id: 'same', numbers: [], average_type: 'same', of: 'same', color: '', width: 0, style: 'same', ...l }] }, from))
const live = (t) => t.settings.indicatorInstances.filter((i) => !i.deleted)
const first = ZETA.read.indicators.findIndex((i) => i.id === 'movingAverage') + 1

describe('changes to a picture', () => {
  it('knows every setting the server may answer with, and no other', () => {
    const server = readFileSync(fileURLToPath(new URL(SERVICE, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
    const block = server.slice(server.indexOf('\nCHANGES = {'), server.indexOf('CHANGE_TOKENS'))
    expect([...block.matchAll(/"([a-z_]+)": "/g)].map((m) => m[1]).sort()).toEqual([...CHANGE_NAMES].sort())
  })

  it.each([
    ['candle_type', 'bars', (s) => s.chartType, 'bars'],
    ['up_candles', '#112233', (s) => s.candles.upColor, '#112233'],
    ['down_candles', '#112233', (s) => s.candles.downColor, '#112233'],
    ['up_outline', '#112233', (s) => [s.candles.upBorder, s.candles.upWick].join(), '#112233,#112233'],
    ['down_outline', '#112233', (s) => [s.candles.downBorder, s.candles.downWick].join(), '#112233,#112233'],
    ['inside_candles', '#112233', (s) => s.candles.insideColor, '#112233'],
    ['background', '#112233', (s) => `${s.bgMode} ${s.background}`, 'solid #112233'],
    ['background_bottom', '#112233', (s) => `${s.bgMode} ${s.bgGradient.bottom}`, 'gradient #112233'],
    ['axis_labels', '#112233', (s) => [s.grid.priceLabelColor, s.grid.dateLabelColor].join(), '#112233,#112233'],
    ['scale', 'log', (s) => s.logScale, true],
    ['last_price_line', 'on', (s) => s.candles.priceLine, true],
    ['volume', 'off', (s) => s.volume.visible, false],
    ['volume_up', '#112233', (s) => s.volume.upColor, '#112233'],
    ['volume_down', '#112233', (s) => s.volume.downColor, '#112233'],
    ['volume_place', 'price', (s) => s.volume.displayIn, 'price'],
    ['volume_place', 'price', (s) => s.volume.fullColor, true],
    ['volume_place', 'pane', (s) => s.volume.fullColor, undefined],
    ['event_markers', 'on', (s) => s.markers.earnings, true],
    ['watermark', 'off', (s) => s.watermark.visible, false],
    ['title', 'ticker', (s) => s.header.titleMode, 'ticker'],
    ['stats', 'price vol nonsense', (s) => s.header.fields.join(), 'price,vol'],
    ['stats', 'off', (s) => s.header.fields.length, 0],
  ])('%s = %s', (what, value, of, want) => { expect(of(set(what, value))).toEqual(want) })

  it('the grid goes on in its color, and off', () => {
    const on = after({ settings: [{ what: 'grid', value: 'both' }, { what: 'grid_color', value: '#223344' }] })
    const row = (a) => templateFromPicture(a).items.find((i) => i.name === 'Grid')
    expect([row(on).value, row(on).colors]).toEqual(['Both ways', ['#223344']])
    expect(row(after({ settings: [{ what: 'grid', value: 'off' }] }, on)).value).toBe('Off')
  })

  it('a timeframe and a watermark the picture did not have', () => {
    expect(templateFromPicture(after({ settings: [{ what: 'timeframe', value: '5m' }] })).tf).toBe('5')
    const none = JSON.parse(JSON.stringify(ZETA))
    none.read.watermark = { visible: false, lines: [] }; none.measured.watermark = null
    expect(set('watermark', 'on', none).watermark.visible).toBe(true)
  })

  it('takes a line off, recolors and resizes one, and adds one; every other line keeps its number', () => {
    const had = live(templateFromPicture(ZETA)).length
    const gone = after({ lines: [{ number: first, remove: true }] })
    expect(live(templateFromPicture(gone))).toHaveLength(had - 1)
    expect(chartNow(gone, templateFromPicture(gone)).lines.map((l) => l.number)).not.toContain(first)
    const row = line({ number: first, color: '#123456', numbers: [33], average_type: 'ema', width: 3 }).items.find((i) => i.line === first - 1)
    expect([row.name, row.colors[0], row.value, row.guess]).toEqual(['EMA 33', '#123456', '3 px', undefined])
    const added = line({ id: 'movingAverage', numbers: [100], average_type: 'sma', color: '#abcdef' })
    expect(live(added)).toHaveLength(had + 1)
    expect(added.items.some((i) => i.name === 'SMA 100')).toBe(true)
    expect(live(line({ id: 'rsi', numbers: [14], color: '#abcdef' })).some((i) => i.defId === 'rsi')).toBe(true)
  })

  it('nothing it does not know changes anything', () => {
    for (const c of [null, {}, { settings: [{ what: 'constructor', value: 'x' }, { what: 'background', value: 'red' }, { what: 'grid', value: 'yes' }] },
      { lines: [{ number: 99, remove: true }, { number: 0, id: 'nope' }] }]) {
      expect(templateFromPicture(after(c)).settings).toEqual(templateFromPicture(ZETA).settings)
    }
  })

  it('what it says about the chart now is what the chart is', () => {
    const made = templateFromPicture(ZETA), now = chartNow(ZETA, made)
    expect(now.lines.map((l) => l.name)).toEqual(made.items.filter((i) => i.line != null).map((i) => i.name))
    expect(templateFromPicture(after({ settings: Object.entries(now.settings).filter(([, v]) => v).map(([what, value]) => ({ what, value: String(value) })) })).settings.candles).toEqual(made.settings.candles)
  })
})
