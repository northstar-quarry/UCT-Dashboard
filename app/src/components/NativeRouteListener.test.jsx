// The phone app's quick actions applied in the page (owner decision D4, 2026-12-20): components/NativeRouteListener.jsx.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import NativeRouteListener from './NativeRouteListener'
import { QUICK_ACTION_OPEN_ALERTS } from '../lib/quickActions'

afterEach(() => { delete window.uctNative })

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
})
