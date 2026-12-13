// app/src/components/chart/ChartSettingsIndicators.typedScript.test.jsx
//
// ⭐⭐ (2026-12-12, plan-beat-deepvue S1) A JAVASCRIPT INDICATOR'S TYPED SETTINGS IN THE CHART SETTINGS INSPECTOR (the
// settings surface the phone sheet shares): every type the lane declares renders a real control, and a session setting,
// which rendered NO control here before ("A session input renders with no control": decisions-59), is a text box that
// commits only a session and says why it refuses anything else.
// ⛔ Drives the REAL modal; the probe is the stored definition `jsScriptAnswer.definitionFromScript` makes from a
// program's declaration, registered beside the shipped ones by mocking `nativeRegistry`.
import { useState } from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from './ChartSettingsModal'
import { mergeChartSettings } from './chartDefaults'
import { findInstance } from './engine/instanceControls'
import { SESSION_INPUT_HINT } from './indicatorRegistry'

const PROBE = 'u_typedprobe'
const INST = `inst:${PROBE}:1`

vi.mock('./engine/nativeRegistry', async (importOriginal) => {
  const PROBE = 'u_typedprobe'
  const actual = await importOriginal()
  const { validateDefinition } = await import('./engine/defSchema')
  const { definitionFromScript } = await import('./builder/authoring/jsScriptAnswer.js')
  const meta = {
    name: 'Typed probe', pane: 'own', outputs: { v: { type: 'line', label: 'V', color: '#2962ff' } },
    inputs: {
      len: { type: 'int', default: 14, min: 1, max: 200, label: 'Length' },
      on: { type: 'bool', default: true, label: 'Show signals' },
      src: { type: 'source', default: 'close', label: 'Source' },
      kind: { type: 'select', default: 'EMA', options: ['EMA', 'SMA', 'WMA'], label: 'Average' },
      up: { type: 'color', default: '#26a69a', label: 'Rising colour' },
      vs: { type: 'symbol', default: 'SPY', label: 'Compare with' },
      htf: { type: 'timeframe', default: 'W', label: 'Higher timeframe' },
      rth: { type: 'session', default: '0930-1600', label: 'Session' },
      note: { type: 'text', default: 'Breakout', label: 'Label text' },
    },
  }
  const res = validateDefinition(definitionFromScript({ source: "indicator({ outputs: { v: {} }, compute(bar) { return { v: bar.close } } })" }, meta, { id: PROBE }))
  if (!res.ok) throw new Error(res.errors.join(' | '))
  const probe = res.def
  return {
    ...actual,
    getDefinition: (id) => (id === PROBE ? probe : actual.getDefinition(id)),
    listDefinitions: () => [...actual.listDefinitions(), probe],
    listAllDefinitions: () => [...actual.listAllDefinitions(), probe],
  }
})

afterEach(() => cleanup())

function Host({ initial, onSeen }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onChange={(next) => { onSeen(next); setCs(next) }} onClose={() => {}} />
}
const rows = () => [...document.body.querySelectorAll('[data-structure-row]')]
const nameOf = (r) => (r.querySelector('[class*="insRowName"]')?.textContent || '').trim()
const field = (key) => document.body.querySelector('[data-inspector-for]').querySelector(`[data-field="${key}"]`)

function mount(inputs = {}) {
  const seen = { cs: { ...mergeChartSettings(null), indicatorInstances: [{ instanceId: INST, defId: PROBE, inputs, hidden: false }] }, writes: 0 }
  render(<Host initial={seen.cs} onSeen={(next) => { seen.cs = next; seen.writes += 1 }} />)
  fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
  const row = rows().find((r) => /^Typed probe/.test(nameOf(r)))
  if (!row) throw new Error(`no probe row; rows: ${rows().map(nameOf).join(' | ')}`)
  fireEvent.click(row)
  return seen
}

describe('⭐⭐ a JavaScript indicator\'s typed settings in the Inspector', () => {
  it('every type renders its control', () => {
    mount()
    expect(field('len').querySelector('input[type="number"]')).toBeTruthy()
    expect(field('on').querySelector('[role="switch"]')).toBeTruthy()
    const src = field('src').querySelector('select')
    expect([...src.options].map((o) => o.value)).toEqual(['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'volume'])
    expect(src.value).toBe('close')
    expect(field('kind').querySelector('select').value).toBe('EMA')
    expect(field('up')).toBeTruthy()
    expect(field('vs').querySelector('input[type="text"]').value).toBe('SPY')
    expect([...field('htf').querySelector('select').options].map((o) => o.value)).toContain('M')
    expect(field('rth').querySelector('input[type="text"]').value).toBe('0930-1600')
    expect(field('note').querySelector('input[type="text"]').value).toBe('Breakout')
  })

  it('⭐⭐ a session commits only a session, and says why it refuses anything else', () => {
    const seen = mount()
    const box = () => field('rth').querySelector('input[type="text"]')
    fireEvent.change(box(), { target: { value: '9:30-4' } })
    fireEvent.blur(box())
    expect(seen.writes).toBe(0)
    expect(box().getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(box().getAttribute('aria-describedby')).textContent).toBe(SESSION_INPUT_HINT)
    fireEvent.change(box(), { target: { value: '0930-1130:23456' } })
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(seen.writes).toBe(1)
    expect(findInstance(seen.cs, INST).inputs.rth).toBe('0930-1130:23456')
  })

  it('a symbol setting is upper-cased and only a ticker the bar store holds is taken', () => {
    const seen = mount()
    const box = () => field('vs').querySelector('input[type="text"]')
    fireEvent.change(box(), { target: { value: 'qqq' } })
    fireEvent.blur(box())
    expect(findInstance(seen.cs, INST).inputs.vs).toBe('QQQ')
    fireEvent.change(box(), { target: { value: '$spx' } })
    fireEvent.blur(box())
    expect(findInstance(seen.cs, INST).inputs.vs).toBe('QQQ')
  })
})
