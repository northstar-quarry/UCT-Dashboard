// app/src/components/chart/__tests__/asDrawnInspector.test.jsx
//
// A member asked for a small marker; the script set it; the settings panel says so. The row for a style the script set
// shows the script's value while the member has chosen nothing, the member's pick replaces it, and picking the script's
// own entry again stores nothing.
import { useState } from 'react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from '../ChartSettingsModal'
import { mergeChartSettings } from '../chartDefaults'
import * as registry from '../engine/nativeRegistry'
import { setIndicatorEnabled } from '../engine/instanceControls'
import { presentedPlot, DOT_GLYPH_SCALE } from '../engine/presentation'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer'

const SMALL = 'u_asdrawnsmall'
const PLAIN = 'u_asdrawnplain'
const LINE = 'u_asdrawnline1'
const mint = (id, name, outputs) => definitionFromScript({ source: 'indicator({})', name }, { name, pane: 'price', inputs: {}, outputs }, { id })
const DEFS = [
  mint(SMALL, 'Small buy', { buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'triangleUp', color: '#26a69a', size: 0.8 } }),
  mint(PLAIN, 'Plain buy', { buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'triangleUp', color: '#26a69a' } }),
  mint(LINE, 'Dashed avg', { avg: { type: 'line', label: 'Average', color: '#ffaa00', width: 3, lineStyle: 'dashed' } }),
]

beforeEach(() => {
  const { installed, errors } = registry.installUserDefinitions(DEFS)
  expect(installed.length, errors.join(' | ')).toBe(DEFS.length)
})
afterEach(() => {
  cleanup()
  for (const d of DEFS) registry.uninstallUserDefinition(d.id)
})

let latest = null
function Host({ initial }) {
  const [cs, setCs] = useState(initial)
  return <ChartSettingsModal open settings={cs} onClose={() => {}} onChange={(n) => { latest = n; setCs(n) }} />
}
const inspector = () => document.body.querySelector('[data-inspector-for]')
const open = (id, name) => {
  latest = null
  const cs = setIndicatorEnabled(mergeChartSettings({}), id, true, registry)
  render(<Host initial={cs} />)
  fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
  fireEvent.click([...document.body.querySelectorAll('[data-structure-row]')].find((r) => (r.textContent || '').includes(name)))
  return cs
}
const select = (field) => inspector().querySelector(`[data-field="${field}"] select`)
const shownIn = (sel) => sel.options[sel.selectedIndex].textContent
const instOf = (cs, id) => (cs.indicatorInstances || []).find((i) => i && i.defId === id)

describe('the settings row shows what the script set', () => {
  it('a marker the script made small reads Size "As drawn: Small", with its shape and place', () => {
    open(SMALL, 'Small buy')
    expect(shownIn(select('__dotSize__'))).toBe('As drawn: Small')
    expect([...select('__dotSize__').options].map((o) => o.textContent)).toEqual(['Smaller', 'As drawn: Small', 'Larger'])
    expect(shownIn(select('__markerShape__:buy'))).toBe('As drawn: Triangle up')
    expect(shownIn(select('__markerPosition__:buy'))).toBe('As drawn: Below bar')
  })

  it('CONTROL: the same marker with no size set keeps Small / Default / Large', () => {
    open(PLAIN, 'Plain buy')
    expect(shownIn(select('__dotSize__'))).toBe('Default')
    expect([...select('__dotSize__').options].map((o) => o.textContent)).toEqual(['Small', 'Default', 'Large'])
  })

  it('a member\'s pick replaces the script\'s value, and picking the script\'s entry again stores nothing', () => {
    const before = open(SMALL, 'Small buy')
    const plot = registry.getDefinition(SMALL).plots.find((p) => p.key === 'buy')
    fireEvent.change(select('__dotSize__'), { target: { value: 'large' } })
    expect(shownIn(select('__dotSize__'))).toBe('Larger')
    expect(presentedPlot(plot, instOf(latest, SMALL)).marker.size).toBeCloseTo(0.8 * DOT_GLYPH_SCALE.large, 6)
    fireEvent.change(select('__markerShape__:buy'), { target: { value: 'diamond' } })
    expect(shownIn(select('__markerShape__:buy'))).toBe('Diamond')
    expect(presentedPlot(plot, instOf(latest, SMALL)).marker.shape).toBe('diamond')
    // back to the script's own
    fireEvent.change(select('__dotSize__'), { target: { value: 'medium' } })
    fireEvent.change(select('__markerShape__:buy'), { target: { value: '' } })
    expect(shownIn(select('__dotSize__'))).toBe('As drawn: Small')
    expect(shownIn(select('__markerShape__:buy'))).toBe('As drawn: Triangle up')
    const after = instOf(latest, SMALL)
    expect(presentedPlot(plot, after)).toBe(plot)
    expect(after.presentation || {}).toEqual(instOf(before, SMALL).presentation || {})
  })

  it('a line\'s stroke and width read as the script set them', () => {
    open(LINE, 'Dashed avg')
    expect(shownIn(select('__lineStyle__:avg'))).toBe('As drawn: Dashed')
    expect(shownIn(select('__lineWidth__:avg'))).toBe('As drawn: 3px')
    expect(shownIn(select('__opacity__:avg'))).toBe('As drawn')
    fireEvent.change(select('__lineStyle__:avg'), { target: { value: 'dotted' } })
    expect(shownIn(select('__lineStyle__:avg'))).toBe('Dotted')
  })
})
