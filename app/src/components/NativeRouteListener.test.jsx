// The phone app's quick actions applied in the page (owner decision D4, 2026-12-20): components/NativeRouteListener.jsx.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import NativeRouteListener from './NativeRouteListener'
import { QUICK_ACTION_OPEN_ALERTS } from '../lib/quickActions'

afterEach(() => { delete window.uctNative })

function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname + l.search}</div> }

const mount = (entry, paletteRef) => render(
  <MemoryRouter initialEntries={[entry]}><NativeRouteListener paletteRef={paletteRef} /></MemoryRouter>,
)

describe('NativeRouteListener', () => {
  it('opens the palette for ?qa=search, once', () => {
    const paletteRef = { current: { open: vi.fn() } }
    const view = mount('/today?qa=search', paletteRef)
    view.rerender(<MemoryRouter initialEntries={['/today?qa=search']}><NativeRouteListener paletteRef={paletteRef} /></MemoryRouter>)
    expect(paletteRef.current.open).toHaveBeenCalledTimes(1)
  })
  it('opens the alert list for ?qa=alerts and nothing for a plain address', () => {
    const heard = vi.fn()
    window.addEventListener(QUICK_ACTION_OPEN_ALERTS, heard)
    const paletteRef = { current: { open: vi.fn() } }
    mount('/today?qa=alerts', paletteRef)
    mount('/today', paletteRef)
    window.removeEventListener(QUICK_ACTION_OPEN_ALERTS, heard)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(paletteRef.current.open).not.toHaveBeenCalled()
  })
  it('subscribes to the shell\'s onRoute and routes a same-origin path in place', () => {
    let handler
    const off = vi.fn()
    window.uctNative = {
      platform: 'ios', bridgeVersion: 4, shellVersion: '0.1.0', billingMode: 'none',
      capabilities: ['quick-actions'], quickActions: { setRecent: vi.fn() },
      onRoute: vi.fn((cb) => { handler = cb; return off }),
    }
    const view = mount('/today', { current: null })
    expect(typeof handler).toBe('function')
    expect(() => handler({ path: '//evil.example/x' })).not.toThrow()
    view.unmount()
    expect(off).toHaveBeenCalledTimes(1)
  })
  it('Lane P: on a touch screen a /research/SYM link opens the hub over this page, on a desktop window the page', () => {
    let handler
    window.uctNative = {
      platform: 'ios', bridgeVersion: 4, shellVersion: '0.1.0', billingMode: 'none',
      capabilities: ['quick-actions'], quickActions: { setRecent: vi.fn() },
      onRoute: vi.fn((cb) => { handler = cb; return () => {} }),
    }
    const mq = window.matchMedia
    let touch = true
    window.matchMedia = (q) => ({ matches: touch && q === '(max-width: 1024px)', addEventListener() {}, removeEventListener() {} })
    try {
      const view = render(<MemoryRouter initialEntries={['/breadth']}><NativeRouteListener paletteRef={{ current: null }} /><Where /></MemoryRouter>)
      act(() => { handler({ path: '/research/NVDA' }) })
      expect(view.getByTestId('where').textContent).toBe('/breadth?hub=NVDA')
      touch = false
      act(() => { handler({ path: '/research/AMD' }) })
      expect(view.getByTestId('where').textContent).toBe('/research/AMD')
    } finally { window.matchMedia = mq }
  })
})
