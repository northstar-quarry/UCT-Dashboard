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

  it('the custom color saves once, when the native picker commits (not on every drag tick)', () => {
    const { getByLabelText, calls } = setup()
    const input = getByLabelText('Custom...')
    fireEvent.input(input, { target: { value: '#123abd' } })
    fireEvent.input(input, { target: { value: '#123abe' } })
    expect(calls.pick).toEqual([])
    input.value = '#123abc'
    input.dispatchEvent(new Event('change', { bubbles: true }))
    expect(calls.pick).toEqual(['#123abc'])
  })

  it('a popped-out chart: the picker opens in, listens to and closes from the document the chart is in', () => {
    const other = document.implementation.createHTMLDocument('popout')
    const calls = { close: 0 }
    render(<ChartMarginColorMenu x={10} y={10} doc={other} current={null} onPick={() => {}} onResetMargin={() => {}}
      onClose={() => { calls.close++ }} />)
    expect(other.body.querySelector('[role="menu"]')).toBeTruthy()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    fireEvent.pointerDown(document.body)
    expect(calls.close).toBe(0)
    other.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(calls.close).toBe(1)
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
    fireEvent.keyDown(getByRole('menu'), { key: 'Escape' })
    expect(calls.close).toBe(1)
    fireEvent.pointerDown(document.body)
    expect(calls.close).toBe(2)
  })

  it('opens with focus on the menu, so Escape reaches it; Escape stops at the menu and never reaches the chart', () => {
    const outer = vi.fn()
    document.addEventListener('keydown', outer)
    const { getByRole, calls } = setup()
    const menu = getByRole('menu')
    expect(document.activeElement).toBe(menu)
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(calls.close).toBe(1)
    expect(outer).not.toHaveBeenCalled()
    fireEvent.keyDown(menu, { key: 'a' })
    expect(calls.close).toBe(1)
    document.removeEventListener('keydown', outer)
  })

  it('keyboard: an arrow key from the opened menu lands on the current choice; arrows step and wrap; Home/End; Enter picks', () => {
    const { getByRole, getByLabelText, calls } = setup({ current: '#2f6bff' })
    const menu = getByRole('menu')
    const key = (k) => fireEvent.keyDown(document.activeElement, { key: k })
    key('ArrowDown')
    expect(document.activeElement).toBe(getByLabelText('Arrow color #2f6bff'))
    key('ArrowRight')
    expect(document.activeElement).toBe(getByLabelText('Arrow color #ff7a00'))
    key('ArrowLeft'); key('ArrowUp')
    expect(document.activeElement).toBe(getByLabelText('Arrow color #000000'))
    key('End')
    expect(document.activeElement).toBe(getByRole('menuitem', { name: 'Reset this margin' }))
    key('ArrowDown')
    expect(document.activeElement).toBe(getByLabelText('Arrow color #c9a227'))     // wraps to the first
    key('ArrowUp')
    expect(document.activeElement).toBe(getByRole('menuitem', { name: 'Reset this margin' }))
    key('Home')
    expect(document.activeElement).toBe(getByLabelText('Arrow color #c9a227'))
    key('ArrowDown'); key('ArrowDown'); key('ArrowDown'); key('ArrowDown'); key('ArrowDown'); key('ArrowDown'); key('ArrowDown'); key('ArrowDown')
    expect(document.activeElement).toBe(getByLabelText('Custom...'))             // the custom color is a stop too
    key('ArrowDown')
    expect(document.activeElement).toBe(getByRole('menuitem', { name: 'Auto color' }))
    expect(menu.contains(document.activeElement)).toBe(true)
    fireEvent.click(document.activeElement)
    expect(calls.pick).toEqual([null])
  })

  it('keyboard: with nothing saved, the first arrow key lands on Auto; Escape still closes from any item', () => {
    const { getByRole, calls } = setup()
    fireEvent.keyDown(getByRole('menu'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(getByRole('menuitem', { name: 'Auto color' }))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(calls.close).toBe(1)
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
