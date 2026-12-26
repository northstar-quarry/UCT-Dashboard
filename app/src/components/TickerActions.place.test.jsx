// Where the menu stands: at the pointer and whole on the screen, by its own measured size, on a page drawn larger (Options Flow
// is at 118%) and inside something that moves it. jsdom lays nothing out, so the box here answers as a browser's does.
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuthContext } from '../context/AuthContext'
import TickerActionsMenu, { useTickerActions } from './TickerActions'

const page = { scale: 1, dx: 0, dy: 0, w: 210, h: 330 }
let sized = []
const isMenu = el => typeof el.className === 'string' && /(^|[_\s])menu([_\s]|$)/.test(el.className)
const css = v => parseFloat(v) || 0
beforeEach(() => {
  Object.assign(page, { scale: 1, dx: 0, dy: 0, w: 210, h: 330 }); sized = []
  vi.stubGlobal('innerWidth', 1600); vi.stubGlobal('innerHeight', 950)
  vi.stubGlobal('fetch', vi.fn(async url => ({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => (String(url).startsWith('/api/watchlist') ? [] : {}) })))
  vi.stubGlobal('ResizeObserver', class { constructor(f) { this.f = f } observe(el) { if (isMenu(el)) sized.push(this.f) } unobserve() {} disconnect() { sized = sized.filter(f => f !== this.f) } })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function () { return isMenu(this) ? page.w : 0 })
  const plain = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
    if (!isMenu(this)) return plain.call(this)
    const left = page.dx + css(this.style.left) * page.scale, top = page.dy + css(this.style.top) * page.scale
    return { left, top, width: page.w * page.scale, height: page.h * page.scale, right: left + page.w * page.scale, bottom: top + page.h * page.scale, x: left, y: top }
  })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function Page() {
  const t = useTickerActions()
  return <><button {...t.longPressProps('AMD')}>AMD</button>{t.menu && <TickerActionsMenu menu={t.menu} onClose={t.closeMenu} />}</>
}
const open = (clientX, clientY) => {
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map() }}><Page /></SWRConfig></AuthContext.Provider></MemoryRouter>)
  fireEvent.contextMenu(screen.getByRole('button', { name: 'AMD' }), { clientX, clientY })
  return screen.getByRole('button', { name: /^compare amd with/i }).closest('[tabindex="-1"]')
}
const at = box => { const r = box.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round) }

test.each([
  ['a page at its own size', {}],
  ['a page drawn at 118%', { scale: 1.18 }],
  ['a page drawn at 90%', { scale: 0.9 }],
  ['inside something that has moved', { dx: 120, dy: -40, scale: 1.18 }],
])('%s: the menu opens at the pointer', (_, how) => {
  Object.assign(page, how)
  expect(at(open(300, 200)).slice(0, 2)).toEqual([300, 200])
})

test.each([[1, 1590, 940], [1.18, 1590, 940], [1.18, 114, 634]])('at %s, opened at %s, %s: whole on the screen', (scale, x, y) => {
  page.scale = scale
  const [left, top, right, bottom] = at(open(x, y))
  expect(right).toBeLessThanOrEqual(1592); expect(bottom).toBeLessThanOrEqual(942); expect(left).toBeGreaterThanOrEqual(8); expect(top).toBeGreaterThanOrEqual(8)
})

test('taller than the screen: its top is what is seen', () => {
  page.h = 1200
  expect(at(open(300, 700))[1]).toBe(8)
})

test('it stays whole on the screen when it opens to something larger, and is not watched once closed', () => {
  const box = open(300, 600)
  expect(at(box)).toEqual([300, 600, 510, 930])
  page.h = 520; sized.forEach(f => f())
  expect(at(box)).toEqual([300, 422, 510, 942])
  fireEvent.keyDown(box, { key: 'Escape' })
  expect(sized).toHaveLength(0)
})
