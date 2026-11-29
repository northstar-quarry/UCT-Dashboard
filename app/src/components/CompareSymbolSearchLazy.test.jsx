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
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import { Component, forwardRef, useImperativeHandle, Suspense } from 'react'

const openWith = vi.fn()
vi.mock('./CompareSymbolSearch', () => ({
  default: forwardRef(function Stub({ sym }, ref) {
    useImperativeHandle(ref, () => ({ openWith }))
    return <div><button data-real="" aria-label={`Compare ${sym} with another ticker`}>+ Compare</button></div>
  }),
}))

import { lazyDoor, DoorBoundary, DoorBody } from './lazyDoor'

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
        <Suspense fallback={<p>loading door</p>}><DoorBody door={door} /></Suspense>
      </DoorBoundary>,
    )
    await flush()
    expect(screen.getByText('retry door')).toBeTruthy()
    expect(reloaded()).toBe(false)
    fail = false
    fireEvent.click(screen.getByText('retry door'))
    expect(await screen.findByText('loaded door')).toBeTruthy()
    expect(reloaded()).toBe(false)
  })

  it("L3 a render error of the LOADED door is not swallowed: it reaches the app's own boundary", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const door = lazyDoor(() => Promise.resolve({ default: () => { throw new Error('door render bug') } }))
    class Outer extends Component {
      constructor(p) { super(p); this.state = { e: null } }
      static getDerivedStateFromError(e) { return { e } }
      render() { return this.state.e ? <p>app boundary: {this.state.e.message}</p> : this.props.children }
    }
    render(
      <Outer>
        <DoorBoundary door={door} fallback={() => <p>door fallback</p>}>
          <Suspense fallback={<p>loading door</p>}><door.Component /></Suspense>
        </DoorBoundary>
      </Outer>,
    )
    await flush()
    expect(screen.queryByText('door fallback')).toBeNull()
    expect(screen.getByText('app boundary: door render bug')).toBeTruthy()
  })

  it('L4 a load that failed, then succeeded elsewhere, renders the real door on the next render: no old error thrown', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let fail = true
    const door = lazyDoor(() => (fail ? Promise.reject(new Error('Failed to fetch dynamically imported module')) : Promise.resolve({ default: () => <p>loaded door</p> })))
    class Outer extends Component {
      constructor(p) { super(p); this.state = { e: null } }
      static getDerivedStateFromError(e) { return { e } }
      render() { return this.state.e ? <p>app boundary: {this.state.e.message}</p> : this.props.children }
    }
    const tree = (tick) => (
      <Outer>
        <DoorBoundary door={door} fallback={() => <p>door fallback {tick}</p>}>
          <Suspense fallback={<p>loading door</p>}><door.Component /></Suspense>
        </DoorBoundary>
      </Outer>
    )
    const r = render(tree(0))
    await flush()
    expect(screen.getByText('door fallback 0')).toBeTruthy()
    fail = false
    await door.preload()          // another popup's preload loads the shared module
    r.rerender(tree(1))           // a price tick re-renders this popup
    await flush()
    expect(screen.queryByText(/app boundary/)).toBeNull()
    expect(screen.getByText('loaded door')).toBeTruthy()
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
    await waitFor(() => expect(document.querySelector('[data-real]')).toBeTruthy())
    await waitFor(() => expect(openWith).toHaveBeenCalledTimes(1))
  })

  it('C4 a press the member moved away from is NOT carried out: the focus stays where they put it', async () => {
    vi.resetModules()
    const { default: Lazy } = await import('./CompareSymbolSearchLazy')
    render(<div><Lazy sym="NVDA" onSymbolChange={() => {}} /><input aria-label="other field" /></div>)
    fireEvent.click(document.querySelector('[data-compare-placeholder]'))
    const other = screen.getByLabelText('other field')
    act(() => { other.focus() })
    await flush()
    expect(document.querySelector('[data-real]')).toBeTruthy()
    expect(openWith).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(other)
  })

  it('C5 inside a modal, focus on the dialog itself (the trap took it back) still counts as free', async () => {
    vi.resetModules()
    const { default: Lazy } = await import('./CompareSymbolSearchLazy')
    render(<div role="dialog" aria-modal="true" tabIndex={-1} data-testid="dlg"><Lazy sym="NVDA" onSymbolChange={() => {}} /></div>)
    fireEvent.click(document.querySelector('[data-compare-placeholder]'))
    act(() => { screen.getByTestId('dlg').focus() })
    await flush()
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
