// A link inside a widget or a note goes to its page without loading the whole app again.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, createEvent } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import InAppLink from './InAppLink'

const Where = () => <output data-testid="where">{useLocation().pathname}</output>
const press = (el, more = {}) => {
  const e = createEvent.click(el, { button: 0, ...more })
  // jsdom cannot load a page: what the browser would do is read from whether the press was taken, then stopped here.
  let taken = null
  const last = (ev) => { taken = ev.defaultPrevented; ev.preventDefault() }
  window.addEventListener('click', last, { once: true })
  fireEvent(el, e)
  return taken
}

describe('a link inside the app', () => {
  it('a plain press goes there inside the app and tells its caller', () => {
    const gone = vi.fn()
    render(<MemoryRouter initialEntries={['/journal']}><InAppLink href="/journal/trades" className="x" onClick={gone}>Log a trade</InAppLink><Where /></MemoryRouter>)
    const link = screen.getByRole('link', { name: 'Log a trade' })
    expect([link.getAttribute('href'), link.className]).toEqual(['/journal/trades', 'x'])
    expect(press(link)).toBe(true)
    expect(screen.getByTestId('where').textContent).toBe('/journal/trades')
    expect(gone).toHaveBeenCalledTimes(1)
  })
  it.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])('%j stays the browser\'s', (how) => {
    render(<MemoryRouter initialEntries={['/journal']}><InAppLink href="/journal/trades">Log a trade</InAppLink><Where /></MemoryRouter>)
    expect(press(screen.getByRole('link'), how)).toBe(false)
    expect(screen.getByTestId('where').textContent).toBe('/journal')
  })
  it('without a router it is a plain link', () => {
    render(<InAppLink href="/journal/trades">Log a trade</InAppLink>)
    expect(press(screen.getByRole('link'))).toBe(false)
  })
})
