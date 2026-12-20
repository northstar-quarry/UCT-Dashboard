// app/src/components/chart/__tests__/outputValueFormatInspector.test.jsx — visual step 12
//
// Each output can be read as a price (decimals), a volume (K / M / B) or a percent, from the
// settings panel: the axis and crosshair label (`priceFormat.type`) and the legend chip follow.
// Undoable through the indicator history.
import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { addInstance } from '../engine/instanceControls'
import { presentedPlot } from '../engine/presentation'
import { seriesOptionsForPlot } from '../engine/pool'
import { chipsFrom } from '../engine/readout'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'

const HK = 'chart:fmt'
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
const chipText = (inst, key, value) => {
  const e = { defId: 'macd', plotKey: key, series: { k: key }, instanceId: inst.instanceId }
  const [c] = chipsFrom([e], new Map([[e.series, { value }]]), registry, () => ({}), undefined, [inst])
  return c ? c.text : null
}

describe('per-output value Format', () => {
  it('MACD: the line reads as volume, the signal as percent; axis, chip follow; undo restores', () => {
    latest = null
    const before = addInstance(mergeChartSettings(null), 'macd', registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /MACD/.test(r.textContent || '')))
    const ins = () => document.body.querySelector('[data-inspector-for]')
    fireEvent.change(ins().querySelector('[data-field="__valueFormat__:macd"] select'), { target: { value: 'volume' } })
    fireEvent.change(ins().querySelector('[data-field="__valueFormat__:signal"] select'), { target: { value: 'percent' } })
    const inst = macdOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.plots.macd.valueFormat).toBe('volume')
    expect(inst.presentation.plots.signal.valueFormat).toBe('percent')
    // axis + crosshair label: LWC's own formatter type
    expect(seriesOptionsForPlot(presentedPlot(plotOf('macd'), inst), {}).priceFormat.type).toBe('volume')
    // (2026-12-20) a percent is formatted by our own formatter (LWC's own `type: 'percent'` prints NaN%): read the TEXT
    const pf = seriesOptionsForPlot(presentedPlot(plotOf('signal'), inst), {}).priceFormat
    expect(pf.type).toBe('custom')
    expect(pf.formatter(12.5)).toMatch(/^12\.50?%$/)
    expect(seriesOptionsForPlot(presentedPlot(plotOf('signal'), macdOf(before)), {}).priceFormat.type).toBe('price')
    // legend chip
    expect(chipText(inst, 'macd', 2500000)).toMatch(/2\.5M$/)
    expect(chipText(inst, 'signal', 12.3)).toMatch(/12\.3\d*%$/)
    expect(chipText(macdOf(before), 'signal', 12.3)).not.toMatch(/%/)
    // back to As drawn clears the key
    fireEvent.change(ins().querySelector('[data-field="__valueFormat__:signal"] select'), { target: { value: '' } })
    expect(macdOf(latest).presentation.plots.signal).toBeUndefined()
    let cur = latest
    const want = JSON.stringify(macdOf(mergeChartSettings(JSON.stringify(before))))
    for (let n = 0; n < 4 && JSON.stringify(macdOf(cur)) !== want; n++) {
      expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    }
    expect(JSON.stringify(macdOf(cur))).toBe(want)
  })
})
