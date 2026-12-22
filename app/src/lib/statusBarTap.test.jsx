// The iOS status-bar tap (top-tier audit #11, lib/statusBarTap.js): the top-most scroller goes to its top, smooth unless
// reduced motion, and a scroll restore still retrying (lib/scrollMemo.js) gives way to the tap.
import { vi, test, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import Sheet from '../components/mobile/Sheet'
import { tapScroller, scrollToTop, wireStatusBarTap } from './statusBarTap'
import { restoreScroll } from './scrollMemo'

// unmount what Testing Library rendered BEFORE emptying <body> (its own cleanup would find its nodes gone)
afterEach(() => { cleanup(); document.body.innerHTML = ''; delete window.uctNative; vi.unstubAllGlobals() })

function scrolled(el, y = 500) { el.scrollTop = y; return el }
function sheet({ body = true } = {}) {
  const panel = document.createElement('div')
  panel.setAttribute('data-sheet-panel', '')
  panel.setAttribute('role', 'dialog')
  const inner = document.createElement('div')
  if (body) inner.setAttribute('data-sheet-body', '')
  panel.appendChild(inner)
  document.body.appendChild(panel)
  return { panel, inner }
}
const ios9 = (onTap) => ({ platform: 'ios', bridgeVersion: 9, capabilities: ['status-bar-tap'], statusBar: { setStyle: vi.fn(), onTap } })

test('no sheet open: the tap scrolls <main>', () => {
  const main = scrolled(document.createElement('main'))
  expect(tapScroller(main)).toBe(main)
})

test('a sheet open: the tap scrolls its body, never <main> behind it', () => {
  const main = scrolled(document.createElement('main'))
  const { inner } = sheet()
  scrolled(inner, 300)
  expect(tapScroller(main)).toBe(inner)
})

test('the real Sheet marks its scrolling body (red if Sheet.jsx drops data-sheet-body)', () => {
  const main = scrolled(document.createElement('main'))
  render(<Sheet open onClose={() => {}} title="Tap">sheet content</Sheet>)
  const body = screen.getByText('sheet content')
  expect(body.hasAttribute('data-sheet-body')).toBe(true)
  scrolled(body, 250)
  expect(tapScroller(main)).toBe(body)
})

test('the TOP sheet wins when two are open', () => {
  const a = sheet(); scrolled(a.inner)
  const b = sheet(); scrolled(b.inner)
  expect(tapScroller(null)).toBe(b.inner)
})

test('a sheet whose body does not scroll: the first scroller inside it; none at all: nothing scrolls', () => {
  const main = scrolled(document.createElement('main'))
  const { inner } = sheet()
  expect(tapScroller(main), 'nothing in the sheet scrolls').toBe(null)
  const list = document.createElement('div')
  inner.appendChild(list)
  scrolled(list, 40)
  expect(tapScroller(main)).toBe(list)
})

test('a non-modal popup (data-escape-layer) does not cover the page', () => {
  const main = scrolled(document.createElement('main'))
  const menu = document.createElement('div')
  menu.setAttribute('data-escape-layer', '')
  document.body.appendChild(menu)
  expect(tapScroller(main)).toBe(main)
})

test('smooth by default, instant under reduced motion', () => {
  const el = document.createElement('div')
  el.scrollTo = vi.fn()
  scrollToTop(el, { reducedMotion: false })
  expect(el.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' })
  scrollToTop(el, { reducedMotion: true })
  expect(el.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'auto' })
  vi.stubGlobal('matchMedia', (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' }))
  scrollToTop(el)
  expect(el.scrollTo, 'the phone setting is read').toHaveBeenLastCalledWith({ top: 0, behavior: 'auto' })
})

test('a tap stops a scroll restore that is still retrying', () => {
  let cb = null
  vi.stubGlobal('requestAnimationFrame', (f) => { cb = f; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { cb = null })
  const el = document.createElement('div')
  let max = 100 // the list is still loading
  Object.defineProperty(el, 'scrollTop', { get() { return this._y || 0 }, set(v) { this._y = Math.min(v, max) }, configurable: true })
  restoreScroll(el, 900)
  expect(el.scrollTop, 'NON-VACUITY: the restore is retrying').toBe(100)
  scrollToTop(el, { reducedMotion: true })
  expect(el.scrollTop).toBe(0)
  max = 2000
  cb?.()
  expect(el.scrollTop, 'the restore gave the page up to the tap').toBe(0)
})

test('wireStatusBarTap subscribes through the shell and scrolls on each tap', () => {
  let tap = null
  const off = vi.fn()
  window.uctNative = ios9(vi.fn((cb) => { tap = cb; return off }))
  const main = scrolled(document.createElement('main'), 800)
  const unsubscribe = wireStatusBarTap(() => main)
  expect(typeof tap).toBe('function')
  tap()
  expect(main.scrollTop).toBe(0)
  unsubscribe()
  expect(off).toHaveBeenCalled()
})
