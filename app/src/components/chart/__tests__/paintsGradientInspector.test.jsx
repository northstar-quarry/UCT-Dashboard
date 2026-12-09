// app/src/components/chart/__tests__/paintsGradientInspector.test.jsx — visual step 17
//
// In the indicator's settings panel: an output's per-bar colours on / off, a band's gradient
// fill (top / bottom colours), and the script's bgcolor / barcolor (shown, opacity). Each is
// written through the real panel, draws, survives the store, and Undo restores exactly. With
// nothing stored every reader hands back today's object unchanged.
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { addInstance, setIndicatorEnabled, setInstancePaintLook, setInstancePlotLook } from '../engine/instanceControls'
import { presentedPlot, paintLookOf } from '../engine/presentation'
import { memberPaintColours } from '../engine/binder'
import { memberGradientSpan } from '../engine/fillPrimitive'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, setRuntimeKillList } from '../engine/runtimeKill'

const ID = 'u_paints01'
const SRC = [
  '//@version=5',
  'indicator("Paints", overlay = true)',
  'a = plot(close, "Close", color = close > open ? color.green : color.red)',
  'b = plot(open, "Open", color = color.blue)',
  'fill(a, b, color = color.new(color.orange, 80))',
  'bgcolor(close > open ? color.new(color.green, 90) : na)',
  'barcolor(close > open ? color.lime : na)',
  '',
].join('\n')
const HK = 'chart:paints'

beforeEach(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  setRuntimeKillList([])
  _resetIndicatorHistoryForTests()
  try { window.sessionStorage.clear() } catch { /* jsdom */ }
  const minted = memberPaneDefinition({ source: SRC, id: ID, name: 'Paints' })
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
const open = (before) => {
  render(<Host initial={before} />)
  fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
  fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Paints/.test(r.textContent || '')))
}
const undoAll = (before) => {
  let cur = latest
  const want = JSON.stringify(instOf(mergeChartSettings(JSON.stringify(before))))
  for (let n = 0; n < 12 && JSON.stringify(instOf(cur)) !== want; n++) {
    expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
  }
  expect(JSON.stringify(instOf(cur))).toBe(want)
}
const sw = (field) => inspector().querySelector(`[data-field="${field}"] [role="switch"]`)


describe('per-bar colours, off and on', () => {
  it('the per-bar output draws in one colour when switched off; Undo restores exactly', () => {
    latest = null
    const before = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    open(before)
    const field = inspector().querySelector('[data-field^="__perBarColor__:"]')
    expect(field).toBeTruthy()
    const key = field.getAttribute('data-field').split(':')[1]
    const plot = registry.getDefinition(ID).plots.find((p) => p.key === key)
    expect(plot.colorMode.startsWith('column:')).toBe(true)
    // nothing stored: the very same object
    expect(presentedPlot(plot, instOf(before))).toBe(plot)
    expect(sw(`__perBarColor__:${key}`).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(sw(`__perBarColor__:${key}`))
    const inst = instOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.plots[key]).toEqual({ perBarColor: false })
    expect(presentedPlot(plot, inst).colorMode).toBeUndefined()
    undoAll(before)
  })
})

describe('gradient fill', () => {
  it('on writes top / bottom from the band colour; colours edit; off clears; Undo restores', () => {
    latest = null
    const before = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    open(before)
    const field = inspector().querySelector('[data-field^="__fillGradient__:"]')
    expect(field).toBeTruthy()
    const key = field.getAttribute('data-field').split(':')[1]
    const plot = registry.getDefinition(ID).plots.find((p) => p.key === key)
    expect(presentedPlot(plot, instOf(before))).toBe(plot)
    fireEvent.click(sw(`__fillGradient__:${key}`))
    const g = instOf(latest).presentation.plots[key].fillGradient
    expect(g.bottom).toBe(`${g.top}00`)
    fireEvent.change(inspector().querySelector(`[data-field="__fillGradient_bottom__:${key}"] input`), { target: { value: '#112233' } })
    const inst = instOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.plots[key].fillGradient).toEqual({ top: g.top, bottom: '#112233' })
    expect(presentedPlot(plot, inst).fill.gradient).toEqual({ auto: true, topColor: g.top, bottomColor: '#112233' })
    expect(presentedPlot(plot, inst).fill.with).toBe(plot.fill.with)
    fireEvent.click(sw(`__fillGradient__:${key}`))
    expect((instOf(latest).presentation || {}).plots).toBeUndefined()
    undoAll(before)
  })

  it('the span runs from the band\'s highest edge to its lowest, under the band opacity', () => {
    const s = memberGradientSpan({ topColor: '#ff0000', bottomColor: '#0000ff' }, [3, NaN, 5], [1, 2, null], 0.5)
    expect(s).toEqual({ topValue: 5, bottomValue: 1, topColor: '#FF000080', bottomColor: '#0000FF80' })
    expect(memberGradientSpan({ topColor: '#ff0000', bottomColor: '#0000ff' }, [NaN], [NaN], 1)).toBeNull()
  })

  it('refuses a malformed gradient', () => {
    const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    const key = registry.getDefinition(ID).plots.find((p) => p.fill && p.fill.with).key
    const id = instOf(cs).instanceId
    expect(setInstancePlotLook(cs, id, key, 'fillGradient', { top: '#fff', bottom: '#000000' }, registry)).toBe(cs)
    expect(setInstancePlotLook(cs, id, key, 'fillGradient', { top: '#ffffff' }, registry)).toBe(cs)
  })
})

describe('bgcolor / barcolor: shown and opacity', () => {
  it('each kind hides and dims on its own; Undo restores exactly', () => {
    latest = null
    const before = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    open(before)
    expect(paintLookOf(instOf(before), 'bgcolor')).toBeNull()
    fireEvent.click(sw('__paintShown__:bgcolor'))
    fireEvent.change(inspector().querySelector('[data-field="__paintOpacity__:barcolor"] select'), { target: { value: '0.5' } })
    const inst = instOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.paints).toEqual({ bgcolor: { hidden: true }, barcolor: { opacity: 0.5 } })
    expect(paintLookOf(inst, 'bgcolor')).toEqual({ hidden: true, opacity: null })
    expect(paintLookOf(inst, 'barcolor')).toEqual({ hidden: false, opacity: 0.5 })
    fireEvent.click(sw('__paintShown__:bgcolor'))
    expect(instOf(latest).presentation.paints).toEqual({ barcolor: { opacity: 0.5 } })
    undoAll(before)
  })

  it('opacity multiplies each colour\'s alpha, keeps na; nothing stored is the same array', () => {
    const cols = ['#00ff00', null, '#00ff0080', 'rgba(0, 0, 0, 0)']
    expect(memberPaintColours(cols, null)).toBe(cols)
    expect(memberPaintColours(cols, { hidden: false, opacity: null })).toBe(cols)
    // a fully transparent colour is Pine's na: it stays na, never a black at half alpha
    expect(memberPaintColours(cols, { hidden: false, opacity: 0.5 })).toEqual(['#00FF0080', null, '#00FF0040', 'rgba(0, 0, 0, 0)'])
  })

  it('refuses a kind the script does not paint, and an opacity off the list', () => {
    const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    const id = instOf(cs).instanceId
    expect(setInstancePaintLook(cs, id, 'bgcolor', 'opacity', 0.4, registry)).toBe(cs)
    expect(setInstancePaintLook(cs, id, 'nope', 'hidden', true, registry)).toBe(cs)
    // an indicator that paints no background has no background to hide
    const macd = addInstance(mergeChartSettings(null), 'macd', registry)
    const mid = macd.indicatorInstances.find((i) => i.defId === 'macd').instanceId
    expect(setInstancePaintLook(macd, mid, 'bgcolor', 'hidden', true, registry)).toBe(macd)
    // the control: the script that paints one does take it
    expect(setInstancePaintLook(cs, id, 'bgcolor', 'hidden', true, registry)).not.toBe(cs)
  })
})
