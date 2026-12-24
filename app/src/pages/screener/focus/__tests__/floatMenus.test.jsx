// A menu inside a widget is drawn over the page, in the window its button is in, and stays on screen.
// Without a host asking for that, nothing about a menu changes.
import { useRef } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import useFloatMenu, { FloatMenusContext, placeMenu } from '../floatMenus'

const view = { width: 1000, height: 800 }
const btn = (left, top, w = 80, h = 30) => ({ left, top, right: left + w, bottom: top + h })

describe('where it goes', () => {
  it('under its button, from the side it was asked for', () => {
    expect(placeMenu(btn(100, 50), { view })).toMatchObject({ position: 'fixed', left: 100, top: 86, width: 220 })
    expect(placeMenu(btn(500, 50), { align: 'right', view })).toMatchObject({ left: 360 })
  })
  it('never off either side, and never wider than the window', () => {
    expect(placeMenu(btn(950, 50), { view }).left).toBe(772)
    expect(placeMenu(btn(20, 50), { align: 'right', view }).left).toBe(8)
    expect(placeMenu(btn(0, 50), { width: 600, view: { width: 390, height: 800 } })).toMatchObject({ left: 8, width: 374 })
  })
  it('over the button when there is no room under it and more above', () => {
    expect(placeMenu(btn(100, 700), { view })).toMatchObject({ top: 'auto', bottom: 106, maxHeight: 686 })
    expect(placeMenu(btn(100, 50), { view: { width: 1000, height: 200 } })).toMatchObject({ top: 86, maxHeight: 120 })
  })
})

function Host({ open = true }) {
  const ref = useRef(null)
  const float = useFloatMenu(open, ref, { width: 200 })
  return <div data-testid="frame"><button ref={ref}>Open</button>{open && float.draw(<div data-testid="menu" style={float.style || undefined}>menu</div>)}</div>
}
describe('where it is drawn', () => {
  it('beside its button when nobody asked otherwise', () => {
    render(<Host />)
    expect(screen.getByTestId('frame')).toContainElement(screen.getByTestId('menu'))
    expect(screen.getByTestId('menu')).not.toHaveAttribute('style')
  })
  it('on the body inside a widget, and gone when it is closed', () => {
    const r = render(<FloatMenusContext.Provider value={true}><Host /></FloatMenusContext.Provider>)
    expect(screen.getByTestId('menu').parentElement).toBe(document.body)
    expect(screen.getByTestId('menu').style.position).toBe('fixed')
    r.rerender(<FloatMenusContext.Provider value={true}><Host open={false} /></FloatMenusContext.Provider>)
    expect(screen.queryByTestId('menu')).toBeNull()
  })
  it('in the window its button is in', () => {
    const frame = document.body.appendChild(document.createElement('iframe'))
    const inside = frame.contentDocument.body.appendChild(frame.contentDocument.createElement('div'))
    const r = render(<FloatMenusContext.Provider value={true}><Host /></FloatMenusContext.Provider>, { container: inside, baseElement: frame.contentDocument.body })
    expect(frame.contentDocument.querySelector('[data-testid="menu"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="menu"]')).toBeNull()
    r.unmount()
    frame.remove()
  })
})
