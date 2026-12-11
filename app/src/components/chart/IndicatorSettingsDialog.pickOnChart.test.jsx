// app/src/components/chart/IndicatorSettingsDialog.pickOnChart.test.jsx
//
// ⭐⭐ PICK ON THE CHART (Pine `confirm = true`, 2026-12-10) in the ONE settings dialog. A pick input
// (`runtimeInputs.js::pickOf`, no default) shows its ordinary control (the UTC date-time field for a
// time, a number for a price), "Not set" while there is no value, and a "Pick on chart" button that
// hands the host the instance and the input (the chart closes the dialog and arms its pick).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import IndicatorSettingsDialog, { DEBOUNCE_MS } from './IndicatorSettingsDialog'
import { mergeChartSettings } from './chartDefaults'
import { setIndicatorEnabled, findInstance } from './engine/instanceControls'
import { legacyInstanceId } from './engine/instances'
import { fieldFromInput } from './indicatorRegistry'
import * as registry from './engine/nativeRegistry'
import { memberPaneDefinition } from './builder/memberPane/memberPaneDefinition'

const ID = 'u_member-pane-pick-dialog'
const SRC = `//@version=5
indicator("Pick dialog")
startDate = input.time(timestamp("01 Jan 2021 00:00 +0000"), "Start", confirm = true)
level = input.price(100.5, "Level", confirm = true)
n = input.int(3, "N")
float s = 0.0
for i = 0 to n - 1
    s += close[i]
plot(time >= startDate ? s : level)
`
afterEach(() => { cleanup(); registry.uninstallUserDefinition(ID); vi.unstubAllEnvs(); vi.useRealTimers() })

function Harness({ initial, instanceId, spy, onPick }) {
  const [cs, setCs] = useState(initial)
  return (
    <IndicatorSettingsDialog open instanceId={instanceId} settings={cs} registry={registry}
      onChange={(next) => { setCs(next); spy(next) }} onClose={() => {}} onPickOnChart={onPick} />
  )
}
function open(onPick) {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  const built = memberPaneDefinition({ source: SRC, id: ID })
  expect(built.ok, built.reason).toBe(true)
  expect(built.lane).toBe('runtime')
  const { errors } = registry.installUserDefinitions([built.definition])
  expect(errors).toEqual([])
  const initial = setIndicatorEnabled(mergeChartSettings(null), ID, true, registry)
  const instanceId = legacyInstanceId(ID)
  const spy = vi.fn()
  render(<Harness initial={initial} instanceId={instanceId} spy={spy} onPick={onPick} />)
  const last = () => (spy.mock.calls.length ? spy.mock.calls[spy.mock.calls.length - 1][0] : initial)
  return { instanceId, last, initial, row: (k) => screen.getByRole('dialog').querySelector(`[data-input-key="${k}"]`) }
}

describe('a pick input in the settings dialog', () => {
  it('the field carries its pick kind', () => {
    expect(fieldFromInput({ key: 't', type: 'time', label: 'T', pick: 'time' })).toEqual({ key: 't', label: 'T', type: 'datetime', pick: 'time' })
    expect(fieldFromInput({ key: 'p', type: 'float', label: 'P', pick: 'price' })).toMatchObject({ type: 'number', pick: 'price' })
  })

  it('added, nothing is stored for it, and each row reads "Not set" with a Pick on chart button', () => {
    const onPick = vi.fn()
    const { instanceId, initial, row } = open(onPick)
    expect(findInstance(initial, instanceId).inputs).not.toHaveProperty('startDate')
    expect(findInstance(initial, instanceId).inputs).not.toHaveProperty('level')
    for (const k of ['startDate', 'level']) {
      const r = row(k)
      expect(r, k).toBeTruthy()
      expect(r.querySelector('[data-pick-unset]'), k).not.toBeNull()
      expect(r.textContent).toContain('Not set')
      expect(r.querySelector(`[data-pick-on-chart="${k}"]`).textContent).toBe('Pick on chart')
    }
    expect(row('startDate').querySelector('input[type="datetime-local"]').value).toBe('')
    expect(row('n').querySelector('[data-pick-on-chart]'), 'an ordinary input has no pick button').toBeNull()
    fireEvent.click(row('level').querySelector('[data-pick-on-chart]'))
    expect(onPick).toHaveBeenCalledWith(instanceId, 'level')
  })

  it('a time typed in the field is stored and "Not set" goes', () => {
    vi.useFakeTimers()
    const { instanceId, last, row } = open(vi.fn())
    fireEvent.change(row('startDate').querySelector('input[type="datetime-local"]'), { target: { value: '2021-06-01T13:30' } })
    act(() => { vi.advanceTimersByTime(DEBOUNCE_MS + 10) })
    expect(findInstance(last(), instanceId).inputs.startDate).toBe(Date.UTC(2021, 5, 1, 13, 30))
    expect(row('startDate').querySelector('[data-pick-unset]')).toBeNull()
  })

  it('no host handler, no button (a surface that cannot arm a pick does not offer one)', () => {
    const { row } = open(undefined)
    expect(row('startDate').querySelector('[data-pick-on-chart]')).toBeNull()
    expect(row('startDate').textContent).toContain('Not set')
  })
})
