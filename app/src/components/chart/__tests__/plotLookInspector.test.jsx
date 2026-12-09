// app/src/components/chart/__tests__/plotLookInspector.test.jsx — visual step 8
//
// The settings panel offers EACH output its own Line width (line / step) and Opacity (any
// shape) beside Plot style and Line style. A pick lands on that output alone, draws, and is
// UNDOABLE: the chart's indicator history records a per-output restyle (it used to record
// only inputs, so #4333's Line style had no Undo), and Undo restores the settings exactly.
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled, addInstance } from '../engine/instanceControls'
import { presentedPlot } from '../engine/presentation'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, setRuntimeKillList } from '../engine/runtimeKill'

const ID = 'u_plotlook01'
const SRC = '//@version=5\nindicator("Look lines")\nplot(ta.sma(close, 10), "Fast", linewidth = 1)\nplot(ta.sma(close, 20), "Slow", linewidth = 1)\nplot(close - open, "Body", style = plot.style_histogram)\n'
const HK = 'chart:look'

beforeEach(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  setRuntimeKillList([])
  _resetIndicatorHistoryForTests()
  try { window.sessionStorage.clear() } catch { /* jsdom */ }
  const minted = memberPaneDefinition({ source: SRC, id: ID, name: 'Look lines' })
  expect(minted.ok, minted.reason).toBe(true)
  const { installed, errors } = registry.installUserDefinitions([minted.definition])
  expect(installed.length, errors.join(' | ')).toBe(1)
})
afterEach(() => {
  cleanup()
  registry.uninstallUserDefinition(ID)
  __resetRuntimePanePermission()
  vi.unstubAllEnvs()
})

// The pane's own sink (`ChartPane.updateFromSettingsModal`): every panel write is recorded.
let latest = null
function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}}
    onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
}
const inspector = () => document.body.querySelector('[data-inspector-for]')
const instOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === ID)
const open = () => {
  const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
  render(<Host initial={cs} />)
  fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
  fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Look lines/.test(r.textContent || '')))
  return cs
}

describe('per-output Line width and Opacity in the settings panel', () => {
  it('a Pine line whose width a setting owns offers no second width; opacity on every output, one output changes', () => {
    latest = null
    open()
    expect(inspector().querySelectorAll('[data-field^="__lineWidth__:"]')).toHaveLength(0)
    const ops = [...inspector().querySelectorAll('[data-field^="__opacity__:"]')]
    expect(ops).toHaveLength(3)
    const key = ops[1].getAttribute('data-field').split(':')[1]
    fireEvent.change(ops[1].querySelector('select'), { target: { value: '0.5' } })
    const inst = instOf(latest)
    expect(inst.presentation.plots).toEqual({ [key]: { opacity: 0.5 } })
    const plot = registry.getDefinition(ID).plots.find((p) => p.key === key)
    expect(presentedPlot(plot, inst).opacity).toBe(0.5)
  })

  it('a native line with a literal width (RSI) offers its own Line width, and it draws', () => {
    latest = null
    const cs = addInstance(mergeChartSettings(null), 'rsi', registry)
    render(<Host initial={cs} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Relative Strength/.test(r.textContent || '')))
    const w = inspector().querySelector('[data-field="__lineWidth__:rsi"] select')
    expect(w).toBeTruthy()
    fireEvent.change(w, { target: { value: '3' } })
    const inst = (latest.indicatorInstances || []).find((i) => i && i.defId === 'rsi')
    expect(inst.presentation.plots.rsi.lineWidth).toBe(3)
    const plot = registry.getDefinition('rsi').plots.find((p) => p.key === 'rsi')
    expect(presentedPlot(plot, inst).width).toBe(3)
  })

  it('⭐ Undo restores a per-output restyle exactly (line style, width, opacity)', () => {
    latest = null
    const before = open()
    const key = inspector().querySelectorAll('[data-field^="__lineStyle__:"]')[0].getAttribute('data-field').split(':')[1]
    fireEvent.change(inspector().querySelector(`[data-field="__lineStyle__:${key}"] select`), { target: { value: 'dotted' } })
    expect(instOf(latest).presentation.plots[key].lineStyle).toBe('dotted')
    let restored = null
    const r = undoIndicatorChange(HK, latest, (x) => { restored = x })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(JSON.stringify(instOf(restored))).toBe(JSON.stringify(instOf(mergeChartSettings(JSON.stringify(before)))))
  })
})
