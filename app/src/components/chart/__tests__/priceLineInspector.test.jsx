// app/src/components/chart/__tests__/priceLineInspector.test.jsx — visual step 19
//
// PRICE LINE (TradingView's "track price") per output, from the settings panel: shown, colour, style.
// Reaches the series options LWC draws; off is today exactly (same plot object, same options); Undo
// restores exactly.
import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { addInstance, setInstancePlotLook } from '../engine/instanceControls'
import { presentedPlot } from '../engine/presentation'
import { seriesOptionsForPlot } from '../engine/pool'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'

const HK = 'chart:priceline'
beforeEach(() => { _resetIndicatorHistoryForTests(); try { window.sessionStorage.clear() } catch { /* jsdom */ } })
afterEach(() => cleanup())

let latest = null
function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}}
    onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
}
const macdOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === 'macd')
const plotOf = (key) => registry.getDefinition('macd').plots.find((p) => p.key === key)
const ins = () => document.body.querySelector('[data-inspector-for]')
const LS = { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 }

describe('per-output price line', () => {
  it('MACD signal: on (dotted, series colour), coloured, dashed; options follow; off clears all; Undo restores', () => {
    latest = null
    const before = addInstance(mergeChartSettings(null), 'macd', registry)
    const plot = plotOf('signal')
    expect(presentedPlot(plot, macdOf(before))).toBe(plot)
    const offOpts = seriesOptionsForPlot(plot, { LineStyle: LS })
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /MACD/.test(r.textContent || '')))
    expect(ins().querySelector('[data-field="__priceLineColor__:signal"]')).toBeNull()
    fireEvent.click(ins().querySelector('[data-field="__priceLine__:signal"] [role="switch"]'))
    let inst = macdOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.plots.signal).toEqual({ priceLine: true })
    let o = seriesOptionsForPlot(presentedPlot(plot, inst), { LineStyle: LS })
    expect([o.priceLineVisible, o.priceLineColor, o.priceLineStyle]).toEqual([true, '', 1])
    fireEvent.change(ins().querySelector('[data-field="__priceLineColor__:signal"] input'), { target: { value: '#aa00bb' } })
    fireEvent.change(ins().querySelector('[data-field="__priceLineStyle__:signal"] select'), { target: { value: 'dashed' } })
    inst = macdOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.plots.signal).toEqual({ priceLine: true, priceLineColor: '#aa00bb', priceLineStyle: 'dashed' })
    o = seriesOptionsForPlot(presentedPlot(plot, inst), { LineStyle: LS })
    expect([o.priceLineVisible, o.priceLineColor, o.priceLineStyle]).toEqual([true, '#aa00bb', 2])
    // the other output is untouched
    expect(presentedPlot(plotOf('macd'), inst)).toBe(plotOf('macd'))
    // off takes colour and style with it: today's options, exactly
    fireEvent.click(ins().querySelector('[data-field="__priceLine__:signal"] [role="switch"]'))
    expect((macdOf(latest).presentation || {}).plots).toBeUndefined()
    expect(seriesOptionsForPlot(presentedPlot(plot, macdOf(latest)), { LineStyle: LS })).toEqual(offOpts)
    expect(offOpts.priceLineVisible).toBe(false)
    expect('priceLineColor' in offOpts).toBe(false)
    let cur = latest
    const want = JSON.stringify(macdOf(mergeChartSettings(JSON.stringify(before))))
    for (let n = 0; n < 6 && JSON.stringify(macdOf(cur)) !== want; n++) {
      expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    }
    expect(JSON.stringify(macdOf(cur))).toBe(want)
  })

  it('refuses a style or colour off the list', () => {
    const cs = addInstance(mergeChartSettings(null), 'macd', registry)
    const id = macdOf(cs).instanceId
    expect(setInstancePlotLook(cs, id, 'signal', 'priceLineStyle', 'wavy', registry)).toBe(cs)
    expect(setInstancePlotLook(cs, id, 'signal', 'priceLineColor', 'red', registry)).toBe(cs)
    expect(setInstancePlotLook(cs, id, 'signal', 'priceLine', false, registry)).toBe(cs)
  })
})
