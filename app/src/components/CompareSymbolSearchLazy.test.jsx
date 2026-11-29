// app/src/components/CompareSymbolSearchLazy.test.jsx
//
// ─── (2026-11-29, review of #3180) THE LAZY "+ Compare" DOOR, AND THE DOOR LOADER UNDER IT ───────────────────────
//   L1 a door whose chunk fails to load NEVER reloads the page (an offline member keeps the Notebook): the boundary
//      draws the fallback, and a retry loads it once the network is back
//   L2 once loaded, the door is handed over synchronously: a second render never shows the fallback
//   C1 until the chunk lands the placeholder draws the door, with the door's accessible name and visible label
//   C2 a press on the placeholder is remembered: the door OPENS when it lands (one press, not two)
//   C3 a placeholder that held the focus hands it to the real badge, never to <body>
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { forwardRef, useImperativeHandle, Suspense } from 'react'

const openWith = vi.fn()
vi.mock('./CompareSymbolSearch', () => ({
  default: forwardRef(function Stub({ sym }, ref) {
    useImperativeHandle(ref, () => ({ openWith }))
    return <div><button data-real="" aria-label={`Compare ${sym} with another ticker`}>+ Compare</button></div>
  }),
}))

import { lazyDoor, DoorBoundary } from './lazyDoor'

afterEach(() => { cleanup(); openWith.mockClear(); vi.restoreAllMocks() })
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }) }

describe('the door loader never reloads the page', () => {
  it('L1 a failed load draws the fallback, reloads nothing, and a retry loads it', async () => {
    // (a reload is a navigation: jsdom reports it as "Not implemented: navigation", and lazyWithRetry's reload path
    // then hangs on a never-resolving promise, so the fallback would never be drawn)
    let fail = true
    const door = lazyDoor(() => (fail ? Promise.reject(new Error('Failed to fetch dynamically imported module')) : Promise.resolve({ default: () => <p>loaded door</p> })))
    const errs = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reloaded = () => errs.mock.calls.some((c) => /navigation/i.test(String(c[0] && (c[0].message || c[0]))))
    render(
      <DoorBoundary door={door} fallback={(retry) => <button onClick={retry}>retry door</button>}>
        <Suspense fallback={<p>loading door</p>}><door.Component /></Suspense>
      </DoorBoundary>,
    )
    await flush()
    expect(screen.getByText('retry door')).toBeTruthy()
    expect(reloaded()).toBe(false)
    fail = false
    fireEvent.click(screen.getByText('retry door'))
    await flush()
    expect(screen.getByText('loaded door')).toBeTruthy()
    expect(reloaded()).toBe(false)
  })

  it('L2 once loaded, a new render never suspends', async () => {
    const door = lazyDoor(() => Promise.resolve({ default: () => <p>loaded door</p> }))
    await door.preload()
    render(<Suspense fallback={<p>loading door</p>}><door.Component /></Suspense>)
    expect(screen.getByText('loaded door')).toBeTruthy()
    expect(screen.queryByText('loading door')).toBeNull()
  })
})

describe('the lazy compare door', () => {
  it('C1-C2 the placeholder draws the door; a press on it opens the door when it lands', async () => {
    vi.resetModules()
    const { default: Lazy } = await import('./CompareSymbolSearchLazy')
    render(<Lazy sym="NVDA" onSymbolChange={() => {}} />)
    const ph = document.querySelector('[data-compare-placeholder]')
    expect(ph).toBeTruthy()
    expect(ph.getAttribute('aria-label')).toBe('Compare NVDA with another ticker')
    expect(ph.textContent).toContain('+ Compare')
    fireEvent.click(ph)
    await flush()
    expect(document.querySelector('[data-real]')).toBeTruthy()
    expect(openWith).toHaveBeenCalledTimes(1)
  })

  it('C3 the focus moves from the placeholder to the real badge', async () => {
    vi.resetModules()
    const { default: Lazy } = await import('./CompareSymbolSearchLazy')
    render(<Lazy sym="NVDA" onSymbolChange={() => {}} />)
    const ph = document.querySelector('[data-compare-placeholder]')
    act(() => { ph.focus() })
    expect(document.activeElement).toBe(ph)
    await flush()
    expect(document.activeElement).toBe(document.querySelector('[data-real]'))
    expect(openWith).not.toHaveBeenCalled()   // focus alone is no press
  })
})
