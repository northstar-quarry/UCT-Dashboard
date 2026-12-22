// A Pine script that calls its number a percent reads as one: legend, scale and crosshair (`declaredFormat.js`,
// `pine.js::declarationFormat`). Before, `format = format.percent` was listed as chart-only and the legend read `-3.41`.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition'
import { readsAsPercent, withPercentRead } from './declaredFormat'
import { translatePine } from '../../engine/ast/pine'
import { validateDefinition } from '../../engine/defSchema'
import { seriesOptionsForPlot } from '../../engine/pool'
import { chipValueText } from '../../engine/readout'

beforeAll(() => { vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1'); vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1') })
afterAll(() => { vi.unstubAllEnvs() })

const script = (decl, ...body) => ['//@version=5', `indicator(${decl})`, 'len = input.int(20, "Length")', 'hh = ta.highest(high, len)', ...body].join('\n')
const OFF_HIGH = 'plot((close / hh - 1) * 100, "Off high")'
const AVG = 'plot(ta.sma(close, len), "Avg")'
const plotsOf = (source) => {
  const door = memberPaneDefinition({ source, id: 'u_declfmt000001', name: 'Fmt' })
  expect(door.ok, door.reason).toBe(true)
  expect(validateDefinition(door.definition).errors || []).toEqual([])
  return Object.fromEntries(door.definition.plots.map((p) => [p.label, p]))
}
const shown = (p) => [p.valueFormat, p.legend && p.legend.percent]
const chartOnly = (source) => (translatePine(source, { lane: 'host' }).notes || []).filter((n) => n.code === 'pine:chart-only').map((n) => n.message)

describe('a declaration that says percent', () => {
  it('⭐ every plot reads as a percent on the legend and the scale; a marker does not', () => {
    const p = plotsOf(script('"Pct", format = format.percent', OFF_HIGH, AVG, 'plotshape(close > hh[1], "Break", shape.triangleup)'))
    expect(shown(p['Off high'])).toEqual(['percent', true])
    expect(shown(p.Avg)).toEqual(['percent', true])
    expect(shown(p.Break)).toEqual([undefined, undefined])
    expect(seriesOptionsForPlot(p['Off high'], {}).priceFormat.formatter(-3.412)).toBe('-3.41%')
    expect(chipValueText({ value: -3.412, decimals: p['Off high'].legend.decimals, percent: p['Off high'].legend.percent })).toBe('-3.41%')
  })
  it('is carried, so it is no longer listed as left behind; an argument that is not carried still is', () => {
    const notes = chartOnly(script('"Pct", format = format.percent, precision = 1', OFF_HIGH))
    expect(notes.some((w) => /`format =`/.test(w))).toBe(false)
    expect(notes.some((w) => /`precision =`/.test(w))).toBe(true)
  })
  it('one plot that names another format keeps it', () => {
    const p = plotsOf(script('"Pct", format = format.percent', OFF_HIGH, 'plot(ta.sma(close, len), "Avg", format = format.price)'))
    expect(shown(p['Off high'])).toEqual(['percent', true])
    expect(shown(p.Avg)).toEqual([undefined, undefined])
  })
  it('a script drawn bar by bar reads the same', () => {
    const p = plotsOf(['//@version=6', 'indicator("Run", format = format.percent)', 'var float s = 0.0', 'if close > open', '    s := s + 1',
      'plot(s / (bar_index + 1) * 100, "Up share")'].join('\n'))
    expect(shown(p['Up share'])).toEqual(['percent', true])
  })
})

describe('one plot that says percent', () => {
  it('⭐ reads as a percent alone; the plot beside it is as it was', () => {
    const p = plotsOf(script('"Mixed"', 'plot((close / hh - 1) * 100, "Off high", format = format.percent)', AVG))
    expect(shown(p['Off high'])).toEqual(['percent', true])
    expect(shown(p.Avg)).toEqual([undefined, undefined])
  })
})

describe('⛔ CONTROLS: nothing is guessed', () => {
  it('no format, another format, a format behind a name, or the words in a comment: the plot as it was', () => {
    const plain = plotsOf(script('"Plain"', OFF_HIGH))
    for (const source of [
      script('"Vol", format = format.volume', OFF_HIGH),
      script('"Price", format = format.price', OFF_HIGH),
      script('"Named", format = f', OFF_HIGH).replace('len =', 'f = format.percent\nlen ='),
      script('"Said"', '// format = format.percent', OFF_HIGH).replace('indicator("Said")', 'indicator("Said") // format = format.percent'),
    ]) expect(plotsOf(source)['Off high'], source).toEqual(plain['Off high'])
    expect(shown(plain['Off high'])).toEqual([undefined, undefined])
  })
  it('a format that is not carried is still listed as chart-only', () => {
    expect(chartOnly(script('"Vol", format = format.volume', OFF_HIGH)).some((w) => /`format =`/.test(w))).toBe(true)
  })
  it('a translation that names no percent keeps its shape', () => {
    const t = translatePine(script('"Plain", scale = scale.right', OFF_HIGH), { lane: 'host' })
    expect(Object.prototype.hasOwnProperty.call(t.presentation, 'format')).toBe(false)
    expect(t.outputs[0].presentation.format).toBeUndefined()
  })
  it('the stamp: plots only, named ones only, and never a legend block that was not there', () => {
    const t = { presentation: { format: 'percent' } }
    expect(readsAsPercent({ kind: 'plot', presentation: {} }, t)).toBe(true)
    expect(readsAsPercent({ kind: 'plot', presentation: { format: 'other' } }, t)).toBe(false)
    expect(readsAsPercent({ kind: 'plotshape', presentation: {} }, t)).toBe(false)
    expect(readsAsPercent({ kind: 'plot', presentation: {} }, { presentation: {} })).toBe(false)
    const plots = [{ key: 'value', legend: { decimals: 2 } }, { key: 'out2' }, { key: 'out3', legend: { decimals: 2 } }]
    expect(withPercentRead(plots, new Set())).toBe(plots)
    expect(withPercentRead(plots, new Set(['value', 'out2']))).toEqual([
      { key: 'value', valueFormat: 'percent', legend: { decimals: 2, percent: true } }, { key: 'out2', valueFormat: 'percent' }, plots[2]])
  })
})
