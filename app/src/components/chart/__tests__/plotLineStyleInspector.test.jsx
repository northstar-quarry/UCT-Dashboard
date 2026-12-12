// app/src/components/chart/__tests__/plotLineStyleInspector.test.jsx — visual step 7
//
// The indicator's settings panel offers EACH line output its own Line style beside its
// Plot style, and the pick lands on that output alone (`presentation.plots[key].lineStyle`).
// "As drawn" clears it. A histogram output offers none (it has no stroke to dash).
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled } from '../engine/instanceControls'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { __permitRuntimePaneForTests, __resetRuntimePanePermission } from '../engine/runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, setRuntimeKillList } from '../engine/runtimeKill'

const ID = 'u_linestyle01'
const SRC = '//@version=5\nindicator("Two lines")\nplot(ta.sma(close, 10), "Fast")\nplot(ta.sma(close, 20), "Slow")\nplot(close - open, "Body", style = plot.style_histogram)\n'

beforeEach(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  setRuntimeKillList([])
  const minted = memberPaneDefinition({ source: SRC, id: ID, name: 'Two lines' })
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
  return <ChartSettingsModal open settings={cs} onChange={(n) => { latest = n; setCs(n) }} onClose={() => {}} />
}
const inspector = () => document.body.querySelector('[data-inspector-for]')
const instOf = (cs) => (cs.indicatorInstances || []).find((i) => i && i.defId === ID)

describe('per-output Line style in the settings panel', () => {
  it('the second line output goes dashed alone; "As drawn" clears it; the histogram offers no stroke', () => {
    latest = null
    const cs = setIndicatorEnabled(mergeChartSettings({}), ID, true, registry)
    render(<Host initial={cs} />)
    fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
    fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => /Two lines/.test(r.textContent || '')))
    const rows = [...inspector().querySelectorAll('[data-field^="__lineStyle__:"]')]
    // layout A: each sits in its own line's entry, under the line's name
    expect(rows.map((r) => r.querySelector('[class*="insFieldLabel"]').textContent.trim())).toEqual(['Line style', 'Line style'])
    expect(rows.map((r) => r.closest('[role="group"]').getAttribute('aria-label'))).toEqual(['Fast', 'Slow'])
    const fast = rows[1].querySelector('select')
    expect(fast.value).toBe('')
    fireEvent.change(fast, { target: { value: 'dashed' } })
    const key = rows[1].getAttribute('data-field').split(':')[1]
    const inst = instOf(latest)
    expect(inst.presentation.plots[key].lineStyle).toBe('dashed')
    expect(Object.values(inst.presentation.plots).filter((e) => e.lineStyle)).toHaveLength(1)
    const again = inspector().querySelector(`[data-field="__lineStyle__:${key}"] select`)
    expect(again.value).toBe('dashed')
    fireEvent.change(again, { target: { value: '' } })
    expect(instOf(latest).presentation?.plots?.[key]?.lineStyle).toBeUndefined()
  })
})
