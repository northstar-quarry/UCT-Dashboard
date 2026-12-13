// ⭐⭐ (2026-12-12, plan V1) ONE INDICATOR, MANY PANES, IN THE SETTINGS PANEL: each pane the indicator draws in has a row,
// its switch shows or hides that pane (`presentation.hiddenPanes`, nothing else of the instance changes), and an own pane
// moves up or down in the chart's one pane order (`cs.paneOrder`, keyed by the part's pane key).
import { useState } from 'react'
import { describe, it, expect, afterEach } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import ChartSettingsModal from './ChartSettingsModal'
import { mergeChartSettings } from './chartDefaults'
import { setIndicatorEnabled } from './engine/instanceControls'
import * as registry from './engine/nativeRegistry'

afterEach(() => { cleanup(); registry.clearUserDefinitions() })

const BB = registry.getDefinition('bb')
const ID = 'u_0000000000e7'
const DEF = Object.freeze({
  schemaVersion: 1, id: ID, version: 1, compute: BB.compute,
  meta: { name: 'Three panes', shortName: 'TP', category: 'Custom', repaint: 'non-repainting' },
  placement: { target: 'pane', pane: { height: 0.2 } },
  inputs: BB.inputs,
  plots: [
    { key: 'upper', label: 'Upper', style: 'line', color: '#ff9800', pane: 'price' },
    { key: 'middle', label: 'Middle', style: 'line', color: '#7e57c2' },
    { key: 'lower', label: 'Lower', style: 'line', color: '#26a69a', pane: 'own2' },
  ],
  events: [],
})
let latest
function Host({ initial }) {
  const [cs, set] = useState(initial)
  latest = cs
  return <ChartSettingsModal open settings={cs} onClose={() => {}} onChange={set} scrollTo={`ind:${cs.indicatorInstances.at(-1).instanceId}`} />
}
const open = () => {
  expect(registry.installUserDefinitions([DEF]).errors).toEqual([])
  render(<Host initial={setIndicatorEnabled(mergeChartSettings(JSON.stringify({})), ID, true, registry)} />)
  return document.body
}
const inst = () => latest.indicatorInstances.at(-1)
const field = (part) => document.body.querySelector(`[data-field="__panePart__:${part}"]`)

describe('the Panes rows of a multi-pane indicator', () => {
  it('one row per pane, in the indicator\'s own pane first', () => {
    open()
    expect([...document.body.querySelectorAll('[data-field^="__panePart__:"]')].map((f) => f.dataset.field))
      .toEqual(['__panePart__:own', '__panePart__:price', '__panePart__:own2'])
  })
  it('a pane\'s switch hides it and shows it again, and writes nothing else', () => {
    open()
    const before = { ...inst() }
    fireEvent.click(field('price').querySelector('[role="switch"], button'))
    expect(inst().presentation).toEqual({ hiddenPanes: ['price'] })
    fireEvent.click(field('price').querySelector('[role="switch"], button'))
    expect(inst()).toEqual(before)
  })
  it('the second own pane moves up above the indicator\'s own pane in the chart\'s pane order', () => {
    open()
    const id = inst().instanceId
    fireEvent.click(field('own2').querySelector('button[aria-label$=" up"]'))
    const order = latest.paneOrder
    expect(order.indexOf(`${id}~own2`)).toBeGreaterThanOrEqual(0)
    expect(order.indexOf(`${id}~own2`)).toBeLessThan(order.indexOf(id))
  })
})
