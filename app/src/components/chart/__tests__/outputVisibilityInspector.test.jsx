// app/src/components/chart/__tests__/outputVisibilityInspector.test.jsx — visual step 11
//
// Each output of a multi-output indicator can be switched off on its own, and given its own
// decimals (axis, crosshair and chip), from the settings panel. A hidden output is not
// planned (its column still computes); the next visible output carries the guides. Undoable.
import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { addInstance } from '../engine/instanceControls'
import { presentedPlot } from '../engine/presentation'
import { planBindings } from '../engine/pool'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'

const HK = 'chart:vis'
beforeEach(() => { _resetIndicatorHistoryForTests(); try { window.sessionStorage.clear() } catch { /* jsdom */ } })
afterEach(() => cleanup())

let latest = null
function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}}
    onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
}
const macdOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === 'macd')

describe('per-output Shown and Decimals', () => {
  it('MACD: switch the signal line off, give the histogram 4 decimals; undo restores', () => {
    latest = null
    const before = addInstance(mergeChartSettings(null), 'macd', registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /MACD/.test(r.textContent || '')))
    const ins = document.body.querySelector('[data-inspector-for]')
    const sw = ins.querySelector('[data-drawn="signal"] [role="switch"]')   // layout A: the line's own eye
    expect(sw.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(sw)
    fireEvent.change(ins.querySelector('[data-field="__precision__:histogram"] select'), { target: { value: '4' } })
    const inst = macdOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.plots.signal).toEqual({ hidden: true })
    expect(inst.presentation.plots.histogram.precision).toBe(4)
    const hist = registry.getDefinition('macd').plots.find((p) => p.key === 'histogram')
    const drawn = presentedPlot(hist, inst)
    expect(drawn.precision).toBe(4)
    expect(drawn.legend.decimals).toBe(4)
    const keys = JSON.stringify(planBindings([inst], registry, null, {}).bind)
    expect(keys).not.toMatch(/::signal"/)
    expect(JSON.stringify(planBindings([macdOf(before)], registry, null, {}).bind)).toMatch(/::signal"/)
    // and back on: shown is the absent key
    fireEvent.click(document.body.querySelector('[data-inspector-for] [data-drawn="signal"] [role="switch"]'))
    expect(macdOf(latest).presentation.plots.signal).toBeUndefined()
    let cur = latest
    for (let n = 0; n < 3 && JSON.stringify(macdOf(cur)) !== JSON.stringify(macdOf(mergeChartSettings(JSON.stringify(before)))); n++) {
      expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    }
    expect(JSON.stringify(macdOf(cur))).toBe(JSON.stringify(macdOf(mergeChartSettings(JSON.stringify(before)))))
  })
})
