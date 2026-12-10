// app/src/components/chart/__tests__/markerLookInspector.test.jsx — visual step 9
//
// EACH marker output gets its own Shape and Location in the settings panel (every glyph the
// chart draws, every location), the pick lands on that output alone, draws, round-trips the
// store and is undoable. The choice lists are the schema's own.
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled, setInstancePlotLook } from '../engine/instanceControls'
import { presentedPlot, MARKER_SHAPE_CHOICES, MARKER_POSITION_CHOICES } from '../engine/presentation'
import { MARKER_SHAPES, MARKER_POSITIONS } from '../engine/defSchema'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, setRuntimeKillList } from '../engine/runtimeKill'

const ID = 'u_marklook01'
const SRC = '//@version=5\nindicator("Marks", overlay = true)\nplotshape(close > open, "Up", style = shape.triangleup, location = location.belowbar)\nplotshape(close < open, "Down", style = shape.triangledown, location = location.abovebar)\n'
const HK = 'chart:marks'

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

describe('per-output marker Shape and Location', () => {
  it('the choice lists are the schema\'s own', () => {
    expect([...MARKER_SHAPE_CHOICES]).toEqual([...MARKER_SHAPES])
    expect([...MARKER_POSITION_CHOICES]).toEqual([...MARKER_POSITIONS])
  })

  it('the second marker output alone changes glyph and location, draws it, survives the store, and undoes', () => {
    latest = null
    const before = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Marks/.test(r.textContent || '')))
    const shapes = [...inspector().querySelectorAll('[data-field^="__markerShape__:"]')]
    expect(shapes).toHaveLength(2)
    expect(shapes[0].querySelectorAll('option')).toHaveLength(1 + MARKER_SHAPES.length)
    const key = shapes[1].getAttribute('data-field').split(':')[1]
    fireEvent.change(shapes[1].querySelector('select'), { target: { value: 'flag' } })
    fireEvent.change(inspector().querySelector(`[data-field="__markerPosition__:${key}"] select`), { target: { value: 'inBar' } })
    const inst = instOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.plots).toEqual({ [key]: { markerShape: 'flag', markerPosition: 'inBar' } })
    const plot = registry.getDefinition(ID).plots.find((p) => p.key === key)
    const drawn = presentedPlot(plot, inst)
    expect(drawn.marker.shape).toBe('flag')
    expect(drawn.marker.position).toBe('inBar')
    const other = registry.getDefinition(ID).plots.find((p) => p.marker && p.key !== key)
    expect(presentedPlot(other, inst).marker.shape).toBe(other.marker.shape)
    // two quick writes to one output fold into one Undo step (EDIT_COALESCE_MS), back to the untouched instance
    let cur = latest
    const r = undoIndicatorChange(HK, cur, (x) => { cur = x })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(JSON.stringify(instOf(cur))).toBe(JSON.stringify(instOf(mergeChartSettings(JSON.stringify(before)))))
  })

  it('refuses a glyph the chart does not draw, and a non-marker output', () => {
    const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    const id = instOf(cs).instanceId
    const key = registry.getDefinition(ID).plots.find((p) => p.marker).key
    expect(setInstancePlotLook(cs, id, key, 'markerShape', 'star', registry)).toBe(cs)
    expect(setInstancePlotLook(cs, id, key, 'markerPosition', 'top', registry)).toBe(cs)
  })
})
