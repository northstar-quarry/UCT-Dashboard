// A rotation is not a keyboard (iPad app, 2026-12-27). The baseline was read once at mount, so portrait 1365 ->
// landscape 768 (the app's 1024-wide layout viewport) read as a 597px keyboard and MobileNav hid the top bar and the
// tab bar for as long as the iPad stayed sideways: Search and every tab out of reach.
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import useKeyboardVisible, { deviceOrientation } from './useKeyboardVisible'

let vv
let orient
const saved = {}

function setWindow(h, o) {
  orient = o
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: h })
}
function viewport(h) {
  vv.height = h
  vv.dispatchEvent(new Event('resize'))
}

beforeEach(() => {
  saved.vv = Object.getOwnPropertyDescriptor(window, 'visualViewport')
  saved.h = Object.getOwnPropertyDescriptor(window, 'innerHeight')
  saved.o = Object.getOwnPropertyDescriptor(window.screen, 'orientation')
  vv = new EventTarget()
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
  Object.defineProperty(window.screen, 'orientation', { configurable: true, get: () => ({ type: `${orient}-primary` }) })
})
afterEach(() => {
  for (const [k, d, o] of [['visualViewport', saved.vv, window], ['innerHeight', saved.h, window], ['orientation', saved.o, window.screen]]) {
    if (d) Object.defineProperty(o, k, d); else delete o[k]
  }
})

describe('useKeyboardVisible: a rotation is not a keyboard', () => {
  it('portrait -> landscape (1365 -> 768) stays "no keyboard"; a keyboard in landscape still reads as one', () => {
    setWindow(1365, 'portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    act(() => { setWindow(768, 'landscape'); viewport(768) })
    expect(result.current, 'the rotation read as a keyboard (top bar + tab bar hidden)').toBe(false)
    act(() => viewport(768 - 320))
    expect(result.current).toBe(true)
    act(() => viewport(768))
    expect(result.current).toBe(false)
  })

  it('back to portrait: its own baseline, and a portrait keyboard still reads as one', () => {
    setWindow(1365, 'portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    act(() => { setWindow(768, 'landscape'); viewport(768) })
    act(() => { setWindow(1365, 'portrait'); viewport(1365) })
    expect(result.current).toBe(false)
    act(() => viewport(1365 - 400))
    expect(result.current).toBe(true)
  })

  it('CONTROL: on one orientation a 300px drop is a keyboard (the detector can fire)', () => {
    setWindow(844, 'portrait')
    const { result } = renderHook(() => useKeyboardVisible())
    act(() => viewport(544))
    expect(result.current).toBe(true)
  })

  it('deviceOrientation reads the device, falling back to window.orientation, then the screen sides', () => {
    expect(deviceOrientation({ screen: { orientation: { type: 'landscape-secondary' } } })).toBe('landscape')
    expect(deviceOrientation({ screen: { width: 1032, height: 1376 }, orientation: -90 })).toBe('landscape')
    expect(deviceOrientation({ screen: { width: 1032, height: 1376 }, orientation: 0 })).toBe('portrait')
    expect(deviceOrientation({ screen: { width: 1376, height: 1032 } })).toBe('landscape')
  })
})
