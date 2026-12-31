// The canvas faults the picture tests found on the live chart (2026-12-31): the price pane's Log leaking into the panes below
// it, a volume average on an axis of its own (a blank strip on the left), and axes printing 120000000000.00.
import { describe, it, expect } from 'vitest'
import { createChart, LineSeries } from 'lightweight-charts'
import { resolvePlacement } from '../placement'
import { seriesOptionsForPlot } from '../pool'
import { getDefinition } from '../nativeRegistry'

const paneLayout = { mode: 'panes', panes: [{ key: 'm', index: 1 }], priceIndex: 0, bands: {} }
const at = (id, instance, more = {}) => resolvePlacement({ instanceId: 'm', defId: id, ...instance }, getDefinition(id), { paneLayout, VOL_PANE_INDEX: 1, volOverlaySet: new Set(), ...more })

it('a pane under a log price chart is on its own plain scale, on a real chart', () => {
  const el = document.body.appendChild(document.createElement('div'))
  const chart = createChart(el, { width: 400, height: 400 })
  const price = chart.addSeries(LineSeries, {}, 0)
  price.priceScale().applyOptions({ mode: 1 })
  const lower = chart.addSeries(LineSeries, {}, 1)
  expect(lower.priceScale().options().mode).toBe(1)          // the library's own behaviour, which the placement answers
  const placed = at('macd')
  lower.priceScale().applyOptions(placed.scaleOptions)
  expect([price.priceScale().options().mode, lower.priceScale().options().mode]).toEqual([1, 0])
  chart.remove(); el.remove()
})

describe('in the volume pane', () => {
  const guest = (id, inputs) => at(id, { inputs }, { volSeparatePane: true, nativeVolumeInPane: true, targetOf: () => 'volume' })
  it('an average of volume reads on the bars\' own scale; an oscillator keeps its own', () => {
    expect(guest('movingAverage', { source: 'volume' })).toMatchObject({ paneIndex: 1, scaleId: 'right', scaleOptions: null })
    expect(guest('movingAverage', { source: 'close' }).scaleId).toBe('left')
    expect(guest('rsi', {}).scaleId).toBe('left')
  })
})

it('a magnitude prints short on its axis', () => {
  const plot = getDefinition('dollarVolume').plots[0]
  expect(seriesOptionsForPlot(plot, {}).priceFormat).toMatchObject({ type: 'volume' })
  expect(seriesOptionsForPlot(getDefinition('rsi').plots[0], {}).priceFormat.type).toBe('price')
})
