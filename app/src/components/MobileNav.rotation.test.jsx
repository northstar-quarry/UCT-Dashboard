// The top bar and the tab bar after the iPad is turned, in the order the real app sends things (2026-12-29: in the
// app, Today sideways had no top bar and no tab bar until it was turned back). MobileNav slides the top bar away and
// stamps html[data-keyboard-open], which hides the tab bar (mobile/AppTabBar.module.css), while a keyboard is up.
// A turn must do neither. The hook's own cases: hooks/useKeyboardVisible.rotation.test.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import MobileNav from './MobileNav'

// the bell brings its own requests and sounds: not what is under test here
vi.mock('./AlertBell', () => ({ default: () => <button type="button" aria-label="Alerts" /> }))

let vv
let orient
let made = []
const saved = {}

// The 13" iPad in the app: the window in points; the page is always 1024 wide and scaled to fit (lib/appViewport.js).
const PAD = { portrait: [1032, 1376], landscape: [1376, 1032] }
function pad(o, heightPt = PAD[o][1]) {
  const scale = PAD[o][0] / 1024
  vv.width = 1024
  vv.scale = scale
  vv.height = heightPt / scale
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: heightPt / scale })
}
const resized = () => act(() => { vv.dispatchEvent(new Event('resize')) })
const topBar = () => screen.getByRole('banner')
const tabBarHidden = () => document.documentElement.hasAttribute('data-keyboard-open')

beforeEach(() => {
  saved.vv = Object.getOwnPropertyDescriptor(window, 'visualViewport')
  saved.h = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  saved.o = Object.getOwnPropertyDescriptor(window.screen, 'orientation')
  made = []
  orient = 'portrait'
  vv = new EventTarget()
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  Object.defineProperty(window.screen, 'orientation', { configurable: true, get: () => ({ type: `${orient}-primary` }) })
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }))
})
afterEach(() => {
  vi.restoreAllMocks()
  made.forEach((el) => el.remove())
  for (const [k, d, o] of [['visualViewport', saved.vv, window], ['innerHeight', saved.h, window], ['orientation', saved.o, window.screen]]) {
    if (d) Object.defineProperty(o, k, d); else delete o[k]
  }
})

function today() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 8000 }}>
      <MemoryRouter initialEntries={['/today']}><MobileNav /></MemoryRouter>
    </SWRConfig>,
  )
}

describe('the top bar and the tab bar when the iPad is turned (the app)', () => {
  it('sideways and back, three times: the top bar stays in place and the tab bar is never hidden', () => {
    pad('portrait')
    today()
    expect(topBar().style.transform).toBe('none')
    for (let turn = 1; turn <= 3; turn++) {
      pad('landscape'); resized()                     // the new size arrives while the orientation value is still the old one
      expect(topBar().style.transform, `turn ${turn}: the top bar slid off the screen`).toBe('none')
      expect(tabBarHidden(), `turn ${turn}: the tab bar was hidden`).toBe(false)
      act(() => { orient = 'landscape'; window.dispatchEvent(new Event('orientationchange')) })
      expect(topBar().style.transform).toBe('none')
      expect(tabBarHidden()).toBe(false)

      pad('portrait'); resized()
      act(() => { orient = 'portrait'; window.dispatchEvent(new Event('orientationchange')) })
      expect(topBar().style.transform, `turn ${turn}: upright again`).toBe('none')
      expect(tabBarHidden()).toBe(false)
    }
  })

  it('CONTROL: a real keyboard, sideways, still moves both out of the way, and they come back when it leaves', () => {
    pad('portrait')
    today()
    pad('landscape'); resized()
    orient = 'landscape'
    const input = document.createElement('input')
    document.body.appendChild(input)
    made.push(input)
    act(() => { input.focus() })
    pad('landscape', 1032 - 420); resized()
    expect(topBar().style.transform).toBe('translateY(-100%)')
    expect(tabBarHidden()).toBe(true)
    act(() => { input.blur() })
    pad('landscape'); resized()
    expect(topBar().style.transform).toBe('none')
    expect(tabBarHidden()).toBe(false)
  })
})
