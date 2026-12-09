// app/src/components/chart/__tests__/markerTextInspector.test.jsx — visual step 13
//
// EACH marker output's own text (plotshape / plotchar `text`) in the settings panel: written on
// blur, lands on that output alone, draws, survives the store, empty returns to the author's
// text, and is undoable.
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled, setInstancePlotLook } from '../engine/instanceControls'
import { presentedPlot } from '../engine/presentation'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, setRuntimeKillList } from '../engine/runtimeKill'

const ID = 'u_marktext01'
const SRC = '//@version=5\nindicator("Marks", overlay = true)\nplotshape(close > open, "Up", style = shape.triangleup, location = location.belowbar, text = "B")\nplotshape(close < open, "Down", style = shape.triangledown, location = location.abovebar)\n'
const HK = 'chart:marktext'

beforeEach(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  setRuntimeKillList([])
  _resetIndicatorHistoryForTests()
  try { window.sessionStorage.clear() } catch { /* jsdom */ }
  const minted = memberPaneDefinition({ source: SRC, id: ID, name: 'Marks' })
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

let latest = null
function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}}
    onChange={(n) => { recordIndicatorChange(HK, cs, n); latest = n; setCs(n) }} />
}
const inspector = () => document.body.querySelector('[data-inspector-for]')
const instOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === ID)

describe('per-output marker text', () => {
  it('the first marker reads "Buy", the second gains "S"; draws, round-trips, empty restores, undoes', () => {
    latest = null
    const before = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Marks/.test(r.textContent || '')))
    const boxes = [...inspector().querySelectorAll('[data-field^="__markerText__:"]')]
    expect(boxes).toHaveLength(2)
    const [k1, k2] = boxes.map((b) => b.getAttribute('data-field').split(':')[1])
    const plots = registry.getDefinition(ID).plots
    const p1 = plots.find((p) => p.key === k1)
    const p2 = plots.find((p) => p.key === k2)
    expect(p1.marker.text).toBe('B')
    const typeInto = (k, v) => {
      const el = inspector().querySelector(`[data-field="__markerText__:${k}"] input`)
      fireEvent.change(el, { target: { value: v } })
      fireEvent.blur(el)
    }
    typeInto(k1, 'Buy')
    typeInto(k2, 'S')
    const inst = instOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.plots).toEqual({ [k1]: { markerText: 'Buy' }, [k2]: { markerText: 'S' } })
    expect(presentedPlot(p1, inst).marker.text).toBe('Buy')
    expect(presentedPlot(p2, inst).marker.text).toBe('S')
    expect(presentedPlot(p1, instOf(before)).marker.text).toBe('B')
    // emptying the box returns the output to its author's text (both: one with, one without)
    typeInto(k2, '')
    expect(instOf(latest).presentation.plots[k2]).toBeUndefined()
    typeInto(k1, '')
    expect((instOf(latest).presentation || {}).plots).toBeUndefined()
    expect(presentedPlot(p1, instOf(latest)).marker.text).toBe('B')
    let cur = latest
    const want = JSON.stringify(instOf(mergeChartSettings(JSON.stringify(before))))
    for (let n = 0; n < 4 && JSON.stringify(instOf(cur)) !== want; n++) {
      expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    }
    expect(JSON.stringify(instOf(cur))).toBe(want)
  })

  it('refuses a text longer than 24 characters', () => {
    const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    const id = instOf(cs).instanceId
    const key = registry.getDefinition(ID).plots.find((p) => p.marker).key
    expect(setInstancePlotLook(cs, id, key, 'markerText', 'x'.repeat(25), registry)).toBe(cs)
  })
})
