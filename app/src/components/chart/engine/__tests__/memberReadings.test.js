import { describe, it, expect } from 'vitest'
import { MILLIONS_FORMAT, readsInMillions, smallDecimalsOf, smallFormatOf, withMeaningfulReadings } from '../memberReadings.js'
import { legendChips } from '../readout.js'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition.js'
import * as registry from '../nativeRegistry.js'

const L = { decimals: 2 }
const def = (plots, more) => ({ id: 'u_x', meta: { name: 'Mine', shortName: 'Mine' }, compute: { kind: 'script' }, plots, ...more })
const speaks = (p, more) => !!withMeaningfulReadings(def([p], more)).plots[0].legend
const mark = (position, more) => ({ key: 'm', style: 'markers', legend: L, marker: { shape: 'arrowUp', position }, ...more })

describe('a value is shown only where it means something', () => {
  it('a glyph above or below its bar is an event; a dot of a plotted value is a value', () => {
    expect([speaks(mark('aboveBar')), speaks(mark('belowBar')), speaks(mark(undefined))]).toEqual([false, false, false])
    expect(speaks(mark('inBar'))).toBe(true); expect(speaks({ key: 'm', style: 'markers', legend: L })).toBe(true)
  })
  it('a glyph at a price, driven by a yes/no, is an event too', () => {
    const r = memberPaneDefinition({ source: '//@version=5\nindicator("t", overlay=true)\nplotshape(ta.crossover(close, open), "Buy", location=location.absolute)\nplot(close)', id: 'u_0123456789ab', name: 't' })
    expect(r.ok, r.guard).toBe(true); const p = r.definition.plots.find((x) => x.style === 'markers'); expect(p.legend).toBeTruthy()
    expect(withMeaningfulReadings(r.definition).plots.find((x) => x.key === p.key).legend).toBeUndefined()
  })
  it('a line drawn in no colour has no value; one coloured by bar may show on the next', () => {
    for (const color of ['#00000000', '#ABC0', 'transparent', 'rgba(1, 2, 3, 0)', 'rgba(1,2,3,0.0)']) expect(speaks({ key: 'a', style: 'line', legend: L, color }), color).toBe(false)
    for (const color of ['#ABCDEF', '#ABCDEF01', 'rgba(1,2,3,0.5)', '$color', undefined]) expect(speaks({ key: 'a', style: 'line', legend: L, color }), String(color)).toBe(true)
    expect(speaks({ key: 'a', style: 'line', legend: L, color: '#00000000', colorMode: 'column:c' })).toBe(true)
  })
  it('a colour the member picks reads, even when its default is no colour (the install resolves `$color` into `$refs`)', () => {
    expect(speaks({ key: 'a', style: 'line', legend: L, color: '#FFFFFF00', $refs: { color: 'color' } })).toBe(true)
    expect(speaks({ key: 'a', style: 'line', legend: L, color: '#FFFFFF00', $refs: { width: 'lineWidth' } })).toBe(false)
    const src = ['//@version=5', 'indicator("t", overlay=true)', 'c = input.color(color.new(color.white, 100), "")', 'plot(close, "Fast", color=c)'].join('\n')
    const r = memberPaneDefinition({ source: src, id: 'u_0123456789ac', name: 't' })
    expect(r.ok, r.guard).toBe(true)
    const { installed } = registry.installUserDefinitions([r.definition])
    try { expect(installed[0].plots.find((x) => x.label === 'Fast').legend).toBeTruthy() } finally { registry.clearUserDefinitions() }
  })
  it('UCT\'s own are untouched; nothing to change is the same object, and a change is one object', () => {
    const own = def([mark('aboveBar')], { id: 'vwap' }); expect(withMeaningfulReadings(own)).toBe(own)
    const plain = def([{ key: 'a', style: 'line', legend: L }]); expect(withMeaningfulReadings(plain)).toBe(plain)
    const d = def([mark('aboveBar')]); expect(withMeaningfulReadings(d)).toBe(withMeaningfulReadings(d)); expect(d.plots[0].legend).toBe(L)
  })
  it('installed, its legend lists the line\'s value and not the arrow\'s; one of arrows alone is listed by name', () => {
    const list = (body) => {
      const r = memberPaneDefinition({ source: `//@version=5\nindicator("Mine", overlay=true)\n${body}`, id: 'u_0123456789ab', name: 'Mine' }); expect(r.ok, r.guard).toBe(true)
      const d = registry.installUserDefinitions([r.definition]).installed[0]
      try { return legendChips(d.plots.map((p) => ({ defId: d.id, plotKey: p.key, series: {}, lastValue: p.style === 'markers' ? 0 : 5, instanceId: 'i' })), null, registry.getDefinition, [{ instanceId: 'i', defId: d.id, inputs: {} }]).map((c) => c.text) } finally { registry.uninstallUserDefinition(d.id) }
    }
    expect(list('plot(close)\nplotshape(close > open, "Buy", location=location.belowbar)')).toEqual(['Mine 5.00'])
    expect(list('plotshape(close > open, "Buy", location=location.belowbar)')).toEqual(['Mine'])
  })
})

describe('values in the millions are read in millions', () => {
  const p = { key: 'a', style: 'line', legend: L }; const col = Float64Array.from([NaN, 39261764.5, 12]); const small = Float64Array.from([999999, -5])
  it('in a pane of its own, of a member\'s indicator, where nobody chose a format', () => {
    const d = def([p]); expect(readsInMillions(d, p, col, false)).toBe(true); expect(readsInMillions(d, p, Float64Array.from([-2e6]), false)).toBe(true)
    expect(readsInMillions(d, p, small, false)).toBe(false); expect(readsInMillions(d, p, col, true)).toBe(false); expect(readsInMillions(def([p], { id: 'obv' }), p, col, false)).toBe(false)
    for (const q of [{ ...p, valueFormat: 'price' }, { ...p, legend: { decimals: 2, compact: false } }, { ...p, legend: { decimals: 2, percent: true } }]) expect(readsInMillions(d, q, col, false)).toBe(false)
    expect(readsInMillions(d, p, undefined, false)).toBe(false)
  })
  it('the legend says it as the axis does', () => {
    const d = def([p], { placement: { target: 'pane' } }); const chip = (more) => legendChips([{ defId: d.id, plotKey: 'a', series: {}, lastValue: 39261764.5, instanceId: 'i', ...more }], null, () => d, [{ instanceId: 'i', defId: d.id, inputs: {} }])[0].text
    expect(chip({ millions: true })).toMatch(/^Mine 39\.3?\d*M$/); expect(chip({})).toBe('Mine 39261764.50'); expect(MILLIONS_FORMAT.type).toBe('volume')
  })
})

describe('values that never reach a tenth are read with the decimals they need', () => {
  const p = { key: 'a', style: 'line', legend: L }; const tiny = Float64Array.from([NaN, 0.0006, -0.0021, 0.0004])
  it('the axis shows three figures of the largest one, in a pane of its own, where nobody chose a format', () => {
    const d = def([p])
    expect(smallFormatOf(d, p, tiny, false)).toEqual({ type: 'price', precision: 5, minMove: 0.00001 })
    expect(smallFormatOf(d, p, tiny, false)).toBe(smallFormatOf(d, p, Float64Array.from([0.003]), false))
    expect(smallFormatOf(d, p, Float64Array.from([1e-12]), false).precision).toBe(8)
  })
  it('a value that reaches a tenth, a price, an empty or all-zero column and UCT\'s own indicators keep their decimals', () => {
    const d = def([p])
    for (const col of [Float64Array.from([0.0006, 0.1]), Float64Array.from([-3]), Float64Array.from([0, 0]), Float64Array.from([NaN]), undefined]) expect(smallFormatOf(d, p, col, false)).toBe(null)
    expect(smallFormatOf(d, p, tiny, true)).toBe(null); expect(smallFormatOf(def([p], { id: 'atr' }), p, tiny, false)).toBe(null)
  })
  it('decimals or a format that someone chose are kept', () => {
    const d = def([p])
    for (const q of [{ ...p, precision: 2 }, { ...p, valueFormat: 'percent' }, { ...p, legend: { decimals: 3 } }, { ...p, legend: { decimals: 2, percent: true } }]) expect(smallFormatOf(d, q, tiny, false)).toBe(null)
  })
  it('the legend says it as the axis does', () => {
    const d = def([p], { placement: { target: 'pane' } }); const chip = (more) => legendChips([{ defId: d.id, plotKey: 'a', series: {}, lastValue: -0.0021, instanceId: 'i', ...more }], null, () => d, [{ instanceId: 'i', defId: d.id, inputs: {} }])[0].text
    expect(chip({ smallDecimals: smallDecimalsOf(smallFormatOf(d, p, tiny, false)) })).toBe('Mine -0.00210'); expect(chip({})).toBe('Mine 0.00')
    expect(smallDecimalsOf(MILLIONS_FORMAT)).toBe(null); expect(smallDecimalsOf(undefined)).toBe(null)
  })
})
