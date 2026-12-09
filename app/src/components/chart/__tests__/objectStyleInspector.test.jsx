// app/src/components/chart/__tests__/objectStyleInspector.test.jsx — visual step 18
//
// A script's drawings (line.new / label.new / box.new) restyled per instance in the settings panel:
// colour, width, text size. Written through the real panel, applied to the render state (never a
// coordinate or a text), Undo restores exactly; nothing stored is the very same state.
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled, setInstanceObjectStyle } from '../engine/instanceControls'
import { objectStyleOf, withObjectStyle, objectStyleSig } from '../engine/presentation'
import { styledObjectLayer } from '../engine/binder'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { recordIndicatorChange, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../indicatorHistoryStore'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, setRuntimeKillList } from '../engine/runtimeKill'

const ID = 'u_objstyle01'
const SRC = [
  '//@version=5',
  'indicator("Drawn", overlay = true)',
  'var line l = line.new(bar_index, close, bar_index + 5, close, color = color.red)',
  'var label b = label.new(bar_index, high, "Hi", color = color.blue)',
  'var box x = box.new(bar_index, high, bar_index + 3, low, border_color = color.green, text = "Zone")',
  'plot(close, "Close")',
  '',
].join('\n')
const HK = 'chart:objstyle'

beforeEach(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  setRuntimeKillList([])
  _resetIndicatorHistoryForTests()
  try { window.sessionStorage.clear() } catch { /* jsdom */ }
  const minted = memberPaneDefinition({ source: SRC, id: ID, name: 'Drawn' })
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
const ctl = (fam, field) => inspector().querySelector(`[data-field="__objectStyle__:${fam}:${field}"] ${field === 'color' ? 'input' : 'select'}`)

const STATE = Object.freeze({
  lines: [{ id: 1, x1: 1, y1: 2, x2: 3, y2: 4, color: '#ff0000', width: 1 }],
  labels: [{ id: 2, x: 1, y: 5, text: 'Hi', color: '#0000ff', size: 'normal' }],
  boxes: [{ id: 3, left: 1, top: 6, right: 4, bottom: 2, border_color: '#00ff00', border_width: 1, text: 'Zone', text_size: 'auto' },
    { id: 4, left: 1, top: 6, right: 4, bottom: 2, border_color: '#00ff00', border_width: 1 }],
  dropped: {},
})

describe('drawing styles in the panel', () => {
  it('lines, labels and boxes each restyle; the store round-trips; Undo restores exactly', () => {
    latest = null
    const before = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    render(<Host initial={before} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Drawn/.test(r.textContent || '')))
    expect(objectStyleOf(instOf(before))).toBeNull()
    fireEvent.change(ctl('line', 'color'), { target: { value: '#112233' } })
    fireEvent.change(ctl('line', 'width'), { target: { value: '3' } })
    fireEvent.change(ctl('label', 'textSize'), { target: { value: 'large' } })
    fireEvent.change(ctl('box', 'color'), { target: { value: '#445566' } })
    fireEvent.change(ctl('box', 'width'), { target: { value: '2' } })
    const inst = instOf(mergeChartSettings(JSON.stringify(latest)))
    expect(inst.presentation.objects).toEqual({
      line: { color: '#112233', width: 3 }, label: { textSize: 'large' }, box: { color: '#445566', width: 2 },
    })
    // "As drawn" on the width returns that one field
    fireEvent.change(ctl('line', 'width'), { target: { value: '' } })
    expect(instOf(latest).presentation.objects.line).toEqual({ color: '#112233' })
    let cur = latest
    const want = JSON.stringify(instOf(mergeChartSettings(JSON.stringify(before))))
    for (let n = 0; n < 10 && JSON.stringify(instOf(cur)) !== want; n++) {
      expect(undoIndicatorChange(HK, cur, (x) => { cur = x }).ok).toBe(true)
    }
    expect(JSON.stringify(instOf(cur))).toBe(want)
  })
})

describe('the render state', () => {
  it('nothing stored: the very same state, no signature', () => {
    expect(withObjectStyle(STATE, null)).toBe(STATE)
    expect(objectStyleSig(null)).toBe('')
  })
  it('restyles each family\'s colour, width, text size; coordinates and text untouched', () => {
    const s = withObjectStyle(STATE, { line: { color: '#111111', width: 3 }, label: { color: '#222222', textSize: 'huge' }, box: { color: '#333333', width: 2, textSize: 'small' } })
    expect(s.lines[0]).toEqual({ ...STATE.lines[0], color: '#111111', width: 3 })
    expect(s.labels[0]).toEqual({ ...STATE.labels[0], color: '#222222', size: 'huge' })
    expect(s.boxes[0]).toEqual({ ...STATE.boxes[0], border_color: '#333333', border_width: 2, text_size: 'small' })
    // a box with no text gains no text size
    expect(s.boxes[1]).toEqual({ ...STATE.boxes[1], border_color: '#333333', border_width: 2 })
    expect(STATE.lines[0].color).toBe('#ff0000')
  })
  it('a style touches only its own family', () => {
    const s = withObjectStyle(STATE, { label: { textSize: 'tiny' } })
    expect(s.lines).toBe(STATE.lines)
    expect(s.boxes).toBe(STATE.boxes)
  })
  it('the signature changes with the style, so the layer repaints', () => {
    expect(objectStyleSig({ line: { width: 2 } })).not.toBe(objectStyleSig({ line: { width: 3 } }))
  })
  it('the binder hands the layer the styled state and a signature that moves with it', () => {
    const inst = { instanceId: 'i', presentation: { objects: { line: { width: 4 } } } }
    const [st, sig] = styledObjectLayer(STATE, 'base', inst)
    expect(st.lines[0].width).toBe(4)
    expect(sig).toBe(`base${objectStyleSig({ line: { width: 4 } })}`)
    const [same, sameSig] = styledObjectLayer(STATE, 'base', { instanceId: 'i' })
    expect(same).toBe(STATE)
    expect(sameSig).toBe('base')
  })
  it('the writer refuses an unknown family, field or value', () => {
    const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    const id = instOf(cs).instanceId
    expect(setInstanceObjectStyle(cs, id, 'table', 'color', '#ffffff')).toBe(cs)
    expect(setInstanceObjectStyle(cs, id, 'label', 'width', 2)).toBe(cs)
    expect(setInstanceObjectStyle(cs, id, 'line', 'width', 9)).toBe(cs)
    expect(setInstanceObjectStyle(cs, id, 'line', 'color', 'red')).toBe(cs)
  })
})
