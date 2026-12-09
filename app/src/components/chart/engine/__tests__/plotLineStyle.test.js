// app/src/components/chart/engine/__tests__/plotLineStyle.test.js — visual step 7
//
// ONE OUTPUT's own line style (Solid / Dashed / Dotted), set in the indicator's
// settings panel: the writer stores it per output, the store round-trips it, the
// resolver draws it, "As drawn" deletes it back to byte identity, and an output whose
// stroke a setting already owns is refused. Real registry, real settings, no mocks.
import { describe, it, expect } from 'vitest'
import * as registry from '../nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'
import { findInstance, withInstances, setInstancePlotLineStyle } from '../instanceControls'
import { presentedPlot, lineLookPatch, plotLineStyleOverride, plotLineStyleEditable } from '../presentation'

const load = (cs) => mergeChartSettings(JSON.stringify(cs))
const ID = 'inst:macd:7'

function chart() {
  const base = mergeChartSettings(null)
  const raw = load({
    ...base,
    indicatorInstances: [...(base.indicatorInstances || []),
      { instanceId: ID, defId: 'macd', inputs: {}, hidden: false }],
  })
  return load(withInstances(raw, raw.indicatorInstances, registry))
}
const macdPlot = (key) => registry.getDefinition('macd').plots.find((p) => p.key === key)

describe('per-output line style', () => {
  it('stores one output, survives the store round trip, and draws only that output dashed', () => {
    const cs = chart()
    const next = setInstancePlotLineStyle(cs, ID, 'signal', 'dashed', registry)
    expect(next).not.toBe(cs)
    const back = load(next)
    const inst = findInstance(back, ID)
    expect(inst.presentation.plots.signal.lineStyle).toBe('dashed')
    expect(plotLineStyleOverride(inst, macdPlot('signal'))).toBe('dashed')
    expect(plotLineStyleOverride(inst, macdPlot('macd'))).toBeNull()
    expect(presentedPlot(macdPlot('signal'), inst).lineStyle).toBe('dashed')
    expect(presentedPlot(macdPlot('macd'), inst).lineStyle).not.toBe('dashed')
  })

  it('the per-output answer outranks the instance-level one', () => {
    const inst = { presentation: { lineStyle: 'dotted', plots: { signal: { lineStyle: 'dashed' } } } }
    expect(lineLookPatch(inst, 'line', { key: 'signal' }).lineStyle).toBe('dashed')
    expect(lineLookPatch(inst, 'line', { key: 'macd' }).lineStyle).toBe('dotted')
    // a histogram has no stroke to dash
    expect(lineLookPatch(inst, 'histogram', { key: 'signal' })).toBeNull()
  })

  it('"As drawn" deletes back to byte identity; a no-op is identity', () => {
    const cs = chart()
    const set = setInstancePlotLineStyle(cs, ID, 'signal', 'dotted', registry)
    expect(setInstancePlotLineStyle(set, ID, 'signal', 'dotted', registry)).toBe(set)
    const cleared = setInstancePlotLineStyle(set, ID, 'signal', null, registry)
    expect(JSON.stringify(findInstance(cleared, ID))).toBe(JSON.stringify(findInstance(cs, ID)))
    expect(setInstancePlotLineStyle(cs, ID, 'signal', '', registry)).toBe(cs)
  })

  it('refuses an unknown style, an unknown output and a stroke a setting owns', () => {
    const cs = chart()
    expect(setInstancePlotLineStyle(cs, ID, 'signal', 'wavy', registry)).toBe(cs)
    expect(setInstancePlotLineStyle(cs, ID, 'nope', 'dashed', registry)).toBe(cs)
    expect(plotLineStyleEditable({}, { key: 'a', $refs: { lineStyle: 'ls' } })).toBe(false)
    expect(plotLineStyleEditable({}, { key: 'a', lineStyleWhen: [{ when: {}, lineStyle: 'dashed' }] })).toBe(false)
    expect(plotLineStyleEditable({ meta: { appearance: ['lineStyle'] } }, { key: 'a' })).toBe(false)
    expect(plotLineStyleEditable({}, { key: 'a' })).toBe(true)
  })
})
