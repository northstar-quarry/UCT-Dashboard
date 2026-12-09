// (owner 2026-12-08) "edit every plot. the color, opacity, line style, area": the legend's dot opens a line's look.
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { ChartLegend } from './ChartReadouts'
import LineStyleEditor from './LineStyleEditor'
import { createStore } from './chartStore'

const hoverStore = createStore(null)
const viewStore = createStore(null)

function Harness({ onChange }) {
  const [editing, setEditing] = useState(null)
  const [style, setStyle] = useState(null)
  const items = [{ key: 'a', label: 'Alpha', colour: '#6fbf73' }]
  return (
    <ChartLegend items={items} valuesByKey={{ a: [1, 2] }} fallback={{ start: 0, end: 1 }} hidden={new Set()} hoverStore={hoverStore} viewStore={viewStore}
                 onToggle={vi.fn()} editing={editing} onEditStyle={setEditing}
                 renderEditor={item => (
                   <LineStyleEditor label={item.label} colour={style?.color ?? item.colour} style={style}
                                    onChange={st => { setStyle(st); onChange(st) }} onReset={() => setStyle(null)}
                                    onClose={() => setEditing(null)} />
                 )} />
  )
}

describe('LineStyleEditor', () => {
  it('opens from the dot, changes apply, Escape closes it', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    expect(screen.queryByTestId('v2-line-style')).toBeNull()
    fireEvent.click(screen.getByTestId('v2-style-a'))
    expect(screen.getByTestId('v2-line-style')).toHaveTextContent('Alpha')
    fireEvent.click(screen.getByTestId('v2-style-dash-dashed'))
    expect(onChange).toHaveBeenLastCalledWith({ dash: 'dashed' })
    fireEvent.click(screen.getByTestId('v2-style-width-3'))
    fireEvent.click(screen.getByTestId('v2-style-area'))
    expect(onChange).toHaveBeenLastCalledWith({ dash: 'dashed', width: 3, area: true })
    fireEvent.change(screen.getByTestId('v2-style-opacity'), { target: { value: '40' } })
    expect(onChange.mock.lastCall[0].opacity).toBeCloseTo(0.4)
    fireEvent.click(screen.getAllByRole('button', { name: /^Color #/ })[1])
    expect(onChange.mock.lastCall[0].color).toMatch(/^#[0-9a-f]{6}$/i)
    // the ui kit's Input (any color) and Slider (fill opacity) keep the native value / onChange semantics
    fireEvent.change(screen.getByTestId('v2-style-color'), { target: { value: '#123abc' } })
    expect(onChange.mock.lastCall[0].color).toBe('#123abc')
    fireEvent.change(screen.getByTestId('v2-style-area-opacity'), { target: { value: '30' } })
    expect(onChange.mock.lastCall[0].areaOpacity).toBeCloseTo(0.3)
    expect(onChange.mock.lastCall[0].opacity).toBeCloseTo(0.4)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('v2-line-style')).toBeNull()
  })
})
