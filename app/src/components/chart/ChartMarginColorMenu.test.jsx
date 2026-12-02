// @vitest-environment jsdom
// The margin-arrow color picker a right-click (or a touch long-press) on an arrow opens (owner 12-02: the color must be
// changeable "in the settings and via right click easily").
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import ChartMarginColorMenu from './ChartMarginColorMenu'
import { MARGIN_ARROW_PRESETS } from './marginArrowInk'

afterEach(cleanup)

const setup = (props = {}) => {
  const calls = { pick: [], reset: 0, close: 0 }
  const r = render(
    <ChartMarginColorMenu x={300} y={200} which="bottom" current={null}
      onPick={(v) => calls.pick.push(v)} onResetMargin={() => { calls.reset++ }} onClose={() => { calls.close++ }} {...props} />,
  )
  return { ...r, calls }
}

describe('ChartMarginColorMenu', () => {
  it('offers the eight presets, a custom color, Auto color and Reset this margin', () => {
    const { getByRole, getAllByRole, getByLabelText } = setup()
    expect(getByRole('menu')).toBeTruthy()
    expect(MARGIN_ARROW_PRESETS).toEqual(['#c9a227', '#ffffff', '#000000', '#2f6bff', '#ff7a00', '#e3008c', '#16a34a', '#dc2626'])
    const swatches = getAllByRole('menuitemradio')
    expect(swatches.map((b) => b.getAttribute('aria-label'))).toEqual(MARGIN_ARROW_PRESETS.map((c) => `Arrow color ${c}`))
    expect(getByLabelText('Custom...').getAttribute('type')).toBe('color')
    expect(getByRole('menuitem', { name: 'Auto color' })).toBeTruthy()
    expect(getByRole('menuitem', { name: 'Reset this margin' })).toBeTruthy()
  })

  it('a swatch picks its color and closes', () => {
    const { getByLabelText, calls } = setup()
    fireEvent.click(getByLabelText('Arrow color #2f6bff'))
    expect(calls.pick).toEqual(['#2f6bff'])
    expect(calls.close).toBe(1)
  })

  it('the custom color picks what was chosen', () => {
    const { getByLabelText, calls } = setup()
    fireEvent.change(getByLabelText('Custom...'), { target: { value: '#123abc' } })
    expect(calls.pick).toEqual(['#123abc'])
  })

  it('Auto color picks null (the canvas-fitted ink); Reset this margin resets the margin', () => {
    const { getByRole, calls } = setup()
    fireEvent.click(getByRole('menuitem', { name: 'Auto color' }))
    expect(calls.pick).toEqual([null])
    fireEvent.click(getByRole('menuitem', { name: 'Reset this margin' }))
    expect(calls.reset).toBe(1)
    expect(calls.close).toBe(2)
  })

  it('the current color is marked; Auto is marked when nothing is saved', () => {
    const a = setup({ current: '#e3008c' })
    expect(a.getByLabelText('Arrow color #e3008c').getAttribute('aria-checked')).toBe('true')
    expect(a.getByLabelText('Arrow color #2f6bff').getAttribute('aria-checked')).toBe('false')
    cleanup()
    const b = setup()
    expect(b.getByRole('menuitem', { name: 'Auto color' }).getAttribute('aria-current')).toBe('true')
  })

  it('Escape and a press outside close it; a press inside does not', () => {
    const { getByRole, calls } = setup()
    fireEvent.pointerDown(getByRole('menu'))
    expect(calls.close).toBe(0)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(calls.close).toBe(1)
    fireEvent.pointerDown(document.body)
    expect(calls.close).toBe(2)
  })

  it('stays inside the window near its right and bottom edges', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(800)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(600)
    const { getByRole } = setup({ x: 790, y: 590 })
    const st = getByRole('menu').style
    expect(parseFloat(st.left)).toBeLessThanOrEqual(800 - 196)
    expect(parseFloat(st.top)).toBeLessThanOrEqual(600 - 150)
    vi.restoreAllMocks()
  })
})
