// app/src/components/chart/__tests__/lookPresetInspector.test.jsx — visual step 10
//
// The settings panel's "Look" applies one of the five word presets to ONE indicator: a
// colour or width a setting owns is written to that setting (the form shows what the chart
// draws), anything else to the output's own entry; one pick is one Undo step.
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { addInstance } from '../engine/instanceControls'
import { presentedPlot } from '../engine/presentation'
import { STYLE_PRESETS } from '../builder/authoring/stylePresets'
import { applyInstanceStylePreset } from '../instanceStylePreset'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'

const HK = 'chart:lookpreset'
beforeEach(() => { _resetIndicatorHistoryForTests(); try { window.sessionStorage.clear() } catch { /* jsdom */ } })
afterEach(() => cleanup())

let latest = null
function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}}
    onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
}
const rsiOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === 'rsi')

describe('Look presets in the settings panel', () => {
  it('Neon on RSI: the colour setting takes the palette, the literal width goes to the output, one Undo restores', () => {
    latest = null
    const before = addInstance(mergeChartSettings(null), 'rsi', registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Relative Strength/.test(r.textContent || '')))
    const pick = document.body.querySelector('[data-inspector-for] [data-field="__lookPreset__"] select')
    expect(pick).toBeTruthy()
    fireEvent.change(pick, { target: { value: 'neon' } })
    const inst = rsiOf(mergeChartSettings(JSON.stringify(latest)))
    const plot = registry.getDefinition('rsi').plots.find((p) => p.key === 'rsi')
    expect(inst.inputs[plot.$refs.color]).toBe(STYLE_PRESETS.neon.palette[0])
    expect(inst.presentation.plots.rsi.color).toBeUndefined()
    expect(inst.presentation.plots.rsi.lineWidth).toBe(STYLE_PRESETS.neon.width)
    expect(presentedPlot(plot, inst).width).toBe(STYLE_PRESETS.neon.width)
    let cur = latest
    expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    expect(JSON.stringify(rsiOf(cur))).toBe(JSON.stringify(rsiOf(mergeChartSettings(JSON.stringify(before)))))
  })

  it('an output whose colour no setting owns stores its own, and it draws', () => {
    const def = { id: 'x', plots: [{ key: 'a', style: 'line', color: '#123456', width: 1 }] }
    const reg = { getDefinition: () => def }
    const cs = { indicatorInstances: [{ instanceId: 'i1', defId: 'x', inputs: {} }] }
    const next = applyInstanceStylePreset(cs, 'i1', 'print', reg)
    const inst = next.indicatorInstances[0]
    expect(inst.presentation.plots.a.color).toBe(STYLE_PRESETS.print.palette[0])
    expect(presentedPlot(def.plots[0], inst).color).toBe(STYLE_PRESETS.print.palette[0])
    expect(applyInstanceStylePreset(cs, 'i1', 'sparkly', reg)).toBe(cs)
  })
})
