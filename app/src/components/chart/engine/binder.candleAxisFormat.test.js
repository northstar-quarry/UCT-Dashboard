// app/src/components/chart/engine/binder.candleAxisFormat.test.js
//
// (2026-12-30) THE CANDLES' AXIS IS WRITTEN IN PRICES, whatever an indicator on it is written in. The library formats an
// axis with the series added to it first, and an indicator is usually added before the candles, so a header value in
// percent on the price pane printed the candles' own scale as "780.00%". On an axis of its own it keeps its own format.
import { describe, it, expect } from 'vitest'
import { createBinder } from './binder'
import { createFakeChart, makeBars } from './__tests__/fakeChart'
import { resolvePlacement } from './placement'
import { computePaneLayout, SEPARATOR_PX } from './paneLayout'
import * as nativeRegistry from './nativeRegistry'

const bars = makeBars(60)
const definition = (target) => {
  const atr = nativeRegistry.getDefinition('atr')
  return { ...atr, placement: target === 'price' ? { target: 'price' } : { target: 'pane', pane: { height: 0.2 } },
    plots: atr.plots.map((p) => ({ ...p, valueFormat: 'percent' })) }
}
function formatOn(target, extra = {}) {
  const def = definition(target)
  const registry = { ...nativeRegistry, getDefinition: (id) => (id === 'atr' ? def : nativeRegistry.getDefinition(id)) }
  const instances = [{ instanceId: 'legacy:atr', defId: 'atr', inputs: {}, hidden: false }]
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  binder.sync({ enabled: true, registry, instances, bars, adjustTime: (t) => t, resolvePlacement, paneMargins: {},
    paneLayout: computePaneLayout(instances, { chartHeight: 600, hasVolumeBand: false, separatorPx: SEPARATOR_PX, registry }),
    volOverlaySet: new Set(), volSeparatePane: false, VOL_PANE_INDEX: 1, plan: { fresh: true },
    applyData: (series, data) => { if (series && data) series.setData(data) }, ...extra })
  const [first] = binder.bindings()
  expect(first, 'nothing was drawn: vacuous').toBeTruthy()
  return first.series.options().priceFormat
}

describe("an indicator on the candles' axis", () => {
  it('AX1 takes the price format when the chart gives none', () => {
    expect(formatOn('price')).toEqual({ type: 'price', precision: 2, minMove: 0.01 })
  })
  it('AX2 takes the format the chart gives', () => {
    const four = { type: 'price', precision: 4, minMove: 0.0001 }
    expect(formatOn('price', { mainPriceFormat: four })).toEqual(four)
  })
  it('AX3 keeps its own percent in a pane of its own', () => {
    expect(formatOn('pane').formatter(12.5)).toBe('12.50%')
  })
})
