// The Charts title names the linked symbol (owner 2026-12-13).
//   C1 the title follows group A, and a switch rewrites it without any render
//   C2 hidden board or another page: nothing is written
//   C3 anything that is not a plain ticker falls back to the plain Charts title
//   C4 (2026-12-19, the imperative swap) a group swapped in the press is titled at once, before its write
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useEffect } from 'react'
import { render, cleanup, act } from '@testing-library/react'
import ChartsTitleSync from './ChartsTitleSync'
import { chartsTitle } from './chartsTitle'
import { createGroupSymsStore } from './groupSymsStore'
import { getPlaceDetail, setPlaceDetail } from '../../lib/places'

const frame = () => act(() => new Promise((r) => requestAnimationFrame(() => r())))
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); document.title = '' })

describe('ChartsTitleSync', () => {
  // Lane Y4 (D5): the chart on screen is the member's place for their other devices (lib/places.js).
  it('C5 publishes the place: group A\'s symbol and the main chart\'s timeframe; off /charts, nothing', async () => {
    setPlaceDetail(null)
    window.history.replaceState(null, '', '/charts')
    const store = createGroupSymsStore({ A: 'QQQ', B: 'SPY' })
    const { rerender } = render(<ChartsTitleSync store={store} active tf="D" />)
    await frame()
    expect(getPlaceDetail()).toEqual({ path: '/charts', sym: 'QQQ', tf: 'D' })
    act(() => store.set({ A: 'NVDA', B: 'SPY' }))
    expect(getPlaceDetail()).toEqual({ path: '/charts', sym: 'NVDA', tf: 'D' })
    rerender(<ChartsTitleSync store={store} active tf="60" />)
    await frame()
    expect(getPlaceDetail()).toEqual({ path: '/charts', sym: 'NVDA', tf: '60' })
    cleanup()
    setPlaceDetail(null)
    window.history.replaceState(null, '', '/breadth')
    render(<ChartsTitleSync store={store} active tf="D" />)
    await frame()
    expect(getPlaceDetail()).toBe(null)
  })
  it('C4 a swapped group names its symbol at once, before the write; a shell rewrite does not take it back', async () => {
    window.history.replaceState(null, '', '/charts')
    const store = createGroupSymsStore({ A: 'QQQ', B: 'SPY' })
    render(<ChartsTitleSync store={store} active />)
    await frame()
    act(() => store.showAhead('A', 'NVDA'))
    expect(document.title).toBe('Charts · NVDA — UCT Intelligence')
    document.title = 'Charts — UCT Intelligence'
    await frame()
    expect(document.title).toBe('Charts · NVDA — UCT Intelligence')
    act(() => { store.showAhead('A', null, { quiet: true }); store.set((s) => ({ ...s, A: 'NVDA' })) })
    expect(document.title).toBe('Charts · NVDA — UCT Intelligence')
  })
  it('C1 follows group A', async () => {
    window.history.replaceState(null, '', '/charts')
    const store = createGroupSymsStore({ A: 'QQQ', B: 'SPY' })
    render(<ChartsTitleSync store={store} active />)
    await frame()
    expect(document.title).toBe('Charts · QQQ — UCT Intelligence')
    act(() => store.set({ A: 'NVDA', B: 'SPY' }))
    expect(document.title).toBe('Charts · NVDA — UCT Intelligence')
    act(() => store.set((s) => ({ ...s, B: 'IWM' })))
    expect(document.title).toBe('Charts · NVDA — UCT Intelligence')
    // the shell writes the plain title later (Layout): the symbol title comes back
    document.title = 'Charts — UCT Intelligence'
    await frame()
    expect(document.title).toBe('Charts · NVDA — UCT Intelligence')
  })

  it('C2 writes nothing while hidden or off /charts', async () => {
    const store = createGroupSymsStore({ A: 'QQQ' })
    window.history.replaceState(null, '', '/charts')
    document.title = 'kept'
    render(<ChartsTitleSync store={store} active={false} />)
    await frame()
    act(() => store.set({ A: 'NVDA' }))
    expect(document.title).toBe('kept')
    cleanup()
    window.history.replaceState(null, '', '/breadth')
    render(<ChartsTitleSync store={store} active />)
    await frame()
    act(() => store.set({ A: 'TSLA' }))
    expect(document.title).toBe('kept')
  })

  it('C4 off /charts a symbol title is replaced by that page\'s own title', async () => {
    window.history.replaceState(null, '', '/charts')
    const store = createGroupSymsStore({ A: 'QQQ' })
    render(<ChartsTitleSync store={store} active />)
    await frame()
    expect(document.title).toBe('Charts · QQQ — UCT Intelligence')
    window.history.replaceState(null, '', '/breadth')
    document.title = 'Charts · QQQ — UCT Intelligence' // a write that raced the page change
    await frame()
    expect(document.title).toBe('Breadth — UCT Intelligence')
  })

  it('C5 inside a router, a page change puts that page\'s title up at once', async () => {
    const { MemoryRouter, useNavigate } = await import('react-router-dom')
    const nav = { go: null }
    const Grab = () => { const n = useNavigate(); useEffect(() => { nav.go = n }, [n]); return null }
    window.history.replaceState(null, '', '/charts')
    const store = createGroupSymsStore({ A: 'QQQ' })
    render(<MemoryRouter initialEntries={['/charts']}><Grab /><ChartsTitleSync store={store} active /></MemoryRouter>)
    await frame()
    expect(document.title).toBe('Charts · QQQ — UCT Intelligence')
    window.history.replaceState(null, '', '/breadth')
    act(() => nav.go('/breadth'))
    expect(document.title).toBe('Breadth — UCT Intelligence')
  })

  it('C3 only a plain ticker is named', () => {
    expect(chartsTitle('qqq')).toBe('Charts · QQQ — UCT Intelligence')
    expect(chartsTitle('BRK.B')).toBe('Charts · BRK.B — UCT Intelligence')
    expect(chartsTitle('')).toBe('Charts — UCT Intelligence')
    expect(chartsTitle('<img src=x>')).toBe('Charts — UCT Intelligence')
    expect(chartsTitle(null)).toBe('Charts — UCT Intelligence')
    expect(chartsTitle('A'.repeat(30))).toBe('Charts — UCT Intelligence')
  })
})

// QA pass 3 follow-up (O3): the phone and tablet shell (MobileChartsApp) returns from ChartsWorkspace BEFORE the desktop
// board's ChartsTitleSync, so a phone or iPad visit was recorded as "Charts", never "NVDA 1D chart". Rendering the
// whole workspace is out of reach here; the rail reads the source: the mobile branch mounts its own sync.
describe('ChartsTitleSync on the phone and tablet shell', () => {
  it('the isMobile branch mounts ChartsTitleSync before MobileChartsApp', () => {
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ChartsWorkspace.jsx'), 'utf8')
    const start = src.indexOf('  if (isMobile) {')
    expect(start).toBeGreaterThan(0)
    const branch = src.slice(start, src.indexOf('<MobileChartsApp', start))
    expect(branch).toMatch(/<ChartsTitleSync store=\{groupSymsStore\} active=\{!boardHidden\} tf=\{placeTf\} \/>/)
  })
})
