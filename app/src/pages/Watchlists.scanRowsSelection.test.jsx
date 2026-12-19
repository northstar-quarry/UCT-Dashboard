// ⭐ (2026-12-18, lever 2 S2) ScanRows FOLLOWS THE LIST'S SELECTION STORE (`selection`, watchlist/listSelection.js): a
// selection change scrolls the virtualized list as `scrollToSym` did (Watchlists.scanRowsScroll.test.jsx, unchanged), and
// the rows' body does not run for it.
//   SS1 a pick far off-screen centres it, once; a pick already in view scrolls nothing; neither runs ScanRows' body
//   SS2 a click selection (`noScrollRef`) never moves the list; an inactive list (`follow` false) never scrolls
//   SS3 a row that is not rendered yet (its rows arrive later: a group opening) is scrolled to when `items` brings it
//   SS4 (S3) `follow` as a function is asked when the selection moves: a list made the active one without a render
//       (a pointer press, a focus) scrolls for the next selection
// The virtualizer is a stand-in (jsdom does no layout), as in Watchlists.scanRowsScroll.test.jsx.
import { render, act } from '@testing-library/react'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { useRef } from 'react'
import { createListSelection } from './watchlist/listSelection'

const V = vi.hoisted(() => ({ calls: [], offset: 0, height: 300, size: 30, bodies: 0 }))

vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const real = await importOriginal()
  return {
    ...real,
    useVirtualizer: (opts) => {
      V.bodies += 1
      const n = opts.count
      const m0 = opts.scrollMargin || 0
      const rows = Array.from({ length: n }, (_, i) => ({ index: i, key: i, start: m0 + i * V.size, end: m0 + (i + 1) * V.size, size: V.size, lane: 0 }))
      return {
        scrollOffset: V.offset,
        scrollRect: { width: 200, height: V.height },
        measurementsCache: rows,
        getVirtualItems: () => rows.slice(0, Math.min(n, 20)),
        getTotalSize: () => n * V.size,
        measureElement: () => {},
        scrollToIndex: (index, o) => { V.calls.push({ index, align: o && o.align }) },
        getOffsetForIndex: (index, align) => {
          const r = rows[index]
          if (!r) return undefined
          if (align === 'center') return [Math.max(0, r.start - (V.height - V.size) / 2), 'center']
          const below = r.end >= V.offset + V.height
          return [below ? Math.max(0, r.end - V.height) : Math.max(0, r.start), below ? 'end' : 'start']
        },
      }
    },
  }
})
vi.mock('../components/StockChart', () => ({ default: () => null }))
vi.mock('../components/chart/SymbolSearch', () => ({ default: () => null }))
vi.mock('../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../components/chart/pane/ChartPane', () => ({ default: () => null }))
vi.mock('../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {},
  prefetchBarOnIntent: () => {}, prefetchListAllTimeframes: () => {}, warmMemFromIDB: () => {},
  prewarmVisibleList: () => {},
}))
vi.mock('swr', () => ({ default: () => ({ data: [], mutate: () => {} }) }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'user', display_name: 'Pat' } }),
}))

import { ScanRows } from './Watchlists'

const ITEMS = Array.from({ length: 100 }, (_, i) => ({ id: `S${i}`, sym: `S${i}` }))
const renderRow = (it) => <span>{it.sym}</span>

function List({ store, items = ITEMS, noScroll = null, follow = true }) {
  const scrollRef = useRef(null)
  const noScrollRef = useRef(noScroll)
  noScrollRef.current = noScroll
  return (
    <div ref={scrollRef} style={{ height: 300, overflowY: 'auto' }}>
      <ScanRows scrollRef={scrollRef} items={items} renderRow={renderRow} emptyText="none"
        selection={store} noScrollRef={noScrollRef} follow={follow} />
    </div>
  )
}

beforeEach(() => { V.calls.length = 0; V.offset = 0; V.height = 300; V.bodies = 0 })

describe('ScanRows follows the list\'s selection store', () => {
  it('SS1 a far pick centres once, a near one scrolls nothing, and neither runs the rows\' body', () => {
    const store = createListSelection(null)
    store.pick('S4')
    render(<List store={store} />)
    V.calls.length = 0
    const bodies = V.bodies
    act(() => { store.pick('S5') })
    act(() => { store.pick('S9') })
    expect(V.calls, 'a row in view').toEqual([])
    act(() => { store.pick('S10') })
    expect(V.calls, 'one row past the bottom: the least scroll').toEqual([{ index: 10, align: 'auto' }])
    act(() => { store.pick('S60') })
    expect(V.calls.slice(1)).toEqual([{ index: 60, align: 'center' }])
    expect(V.bodies - bodies, 'ScanRows rendered for a selection change').toBe(0)
  })

  it('SS2 a click selection never moves the list; an inactive list never scrolls', () => {
    const store = createListSelection(null)
    const view = render(<List store={store} noScroll="S70" />)
    V.calls.length = 0
    act(() => { store.pick('S70') })
    expect(V.calls, 'a clicked row moved the list').toEqual([])
    view.rerender(<List store={store} follow={false} />)
    act(() => { store.pick('S80') })
    expect(V.calls, 'an inactive list moved').toEqual([])
    view.rerender(<List store={store} follow />)
    act(() => { store.pick('S90') })
    expect(V.calls).toEqual([{ index: 90, align: 'center' }])
  })

  it('SS3 a selection whose row arrives later is scrolled to when it does', () => {
    const store = createListSelection(null)
    const few = ITEMS.slice(0, 10)
    const view = render(<List store={store} items={few} />)
    V.calls.length = 0
    act(() => { store.pick('S50') })
    expect(V.calls, 'no row yet').toEqual([])
    view.rerender(<List store={store} items={ITEMS} />)
    expect(V.calls).toEqual([{ index: 50, align: 'center' }])
  })

  it('SS4 `follow` as a function is asked when the selection moves', () => {
    const store = createListSelection(null)
    const active = { on: false }
    render(<List store={store} follow={() => active.on} />)
    V.calls.length = 0
    act(() => { store.pick('S60') })
    expect(V.calls, 'an inactive list moved').toEqual([])
    active.on = true                                   // made the active one: no render of the list
    act(() => { store.pick('S80') })
    expect(V.calls).toEqual([{ index: 80, align: 'center' }])
  })
})
