// (2026-12-30) Under "What it draws", a program's line is named at the settings this copy is on, as its legend names it.
import { useState } from 'react'
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled } from '../engine/instanceControls'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer'

const ID = 'u_a1b2c3d4e5f6'
const META = { name: 'Two averages', pane: 'price',
  inputs: { fast: { type: 'int', default: 20, label: 'Fast' }, slow: { type: 'int', default: 50, label: 'Slow' } },
  outputs: { f: { type: 'line', label: 'EMA 20' }, s: { type: 'line', label: 'EMA 50' } } }

afterEach(() => { cleanup(); registry.clearUserDefinitions() })
function Host({ initial }) {
  const [cs, set] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}} onChange={set} scrollTo={`ind:${cs.indicatorInstances.at(-1).instanceId}`} />
}
const namesAt = (inputs) => {
  const definition = definitionFromScript({ source: 'indicator({})', name: META.name }, META, { id: ID })
  expect(registry.installUserDefinitions([definition]).errors).toEqual([])
  const cs = setIndicatorEnabled(mergeChartSettings(JSON.stringify({})), ID, true, registry)
  const inst = cs.indicatorInstances.at(-1)
  render(<Host initial={{ ...cs, indicatorInstances: [...cs.indicatorInstances.slice(0, -1), { ...inst, inputs: { ...inst.inputs, ...inputs } }] }} />)
  return [...document.body.querySelectorAll('[data-drawn] [class*="drawnName"]')].map((e) => e.textContent)
}

describe('a program\'s lines in its settings', () => {
  it('NS1 ⭐ a changed length is in the line\'s name', () => {
    expect(namesAt({ fast: 9 })).toEqual(['EMA 9', 'EMA 50'])
  })
  it('NS2 control: nothing changed, the names as written', () => {
    expect(namesAt({})).toEqual(['EMA 20', 'EMA 50'])
  })
})
