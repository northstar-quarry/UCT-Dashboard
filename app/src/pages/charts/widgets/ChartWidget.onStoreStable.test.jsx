import { render, act, cleanup } from '@testing-library/react'
import { Profiler } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import { BoardVisibilityContext, createBoardVisibility } from '../../../components/chart/boardVisibility'

const paneProps = vi.hoisted(() => ({ stock: null, onStore: [] }))
vi.mock('../../../components/chart/pane/ChartPane', async () => {
  const { forwardRef, useEffect, useImperativeHandle } = await import('react')
  const api = new Proxy({}, { get: () => () => null })
  return {
    // the pane marks its widget active on mount (in the product: on hover / focus)
    default: forwardRef(({ onActivate, stockChartProps, onStore }, ref) => {
      paneProps.stock = stockChartProps
      paneProps.onStore.push(onStore)
      useImperativeHandle(ref, () => api)
      useEffect(() => { onActivate?.() }, [])   // eslint-disable-line react-hooks/exhaustive-deps
      return <div data-testid="pane" />
    }),
  }
})
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    default: forwardRef((_p, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
      return <span />
    }),
  }
})
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => null }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => null }))
vi.mock('./ChartDayGain', () => ({ default: () => null }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => ({ name: 'Apple' }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))
vi.mock('../../journal-2-0/lib/embedArchive', () => ({ kickSnapshotWarm: () => {} }))

// the group-decision members registered right now, by scope (J2)
const members = vi.hoisted(() => new Map())
vi.mock('../../../hooks/handoffGroups', async (orig) => {
  const m = await orig()
  return {
    ...m,
    registerMember: (scope, group, id, member) => {
      const off = m.registerMember(scope, group, id, member)
      members.set(scope, (members.get(scope) || 0) + 1)
      return () => { members.set(scope, (members.get(scope) || 0) - 1); off() }
    },
  }
})

import ChartWidget from './ChartWidget'

beforeEach(() => {
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
  paneProps.onStore.length = 0
})
afterEach(() => { cleanup(); delete globalThis.fetch })

function board(opts, onOptsChange) {
  const value = {
    groupSyms: { A: 'AAPL', B: null, C: null, D: null }, setGroupSym: () => {}, chartsTheme: 'default',
    crosshairBus: { emit: () => {}, subscribe: () => () => {} }, aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null },
  }
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        <BoardVisibilityContext.Provider value={createBoardVisibility({ layer: false })}>
          <ChartWidget color="A" opts={opts} onOptsChange={onOptsChange} />
        </BoardVisibilityContext.Provider>
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

// ⚡ (2026-11-30, the 40 ms flip program) the pane is memo'd on its props (ChartPane samePaneProps); `onStore` changed
// identity with every settings write (`persistActiveSettings` keys on opts), re-rendering every layer's pane (a third of
// a flip's pane renders, the React profile build). One sink per widget, calling the newest writer.
test('W1 (red first) the pane onStore keeps its identity across new opts, and writes through the newest onOptsChange', () => {
  const first = vi.fn()
  const view = render(board({ settings: { chartType: 'candles' } }, first))
  const s0 = paneProps.onStore.at(-1)
  expect(typeof s0).toBe('function')
  const second = vi.fn()
  view.rerender(board({ settings: { chartType: 'bars' } }, second))
  expect(paneProps.onStore.at(-1), 'a new opts handed the pane a new onStore').toBe(s0)
  act(() => { s0({ chartType: 'line' }) })
  expect(first).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalled()
})
