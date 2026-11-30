/**
 * ⚡ (2026-11-30, the 40 ms flip program) The list inside a Watchlist widget learns whether its colour group's symbol is a
 * STORE (the /charts board, groupSymsStore.js: rendered blocking), so an arrow press sets the row in the same render as
 * the symbol (Watchlists' `syncSym`, rail: Watchlists.flipOneCommit). A host with a plain `groupSyms` (the breadth
 * drill, the screener) says no, and the list keeps both updates in the press's transition.
 */
import { render, cleanup } from '@testing-library/react'
import { vi, describe, it, expect, afterEach } from 'vitest'

const seen = vi.hoisted(() => ({ syncSym: undefined }))
vi.mock('../useListSubscribeEnabled', () => ({ default: () => false }))
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../Watchlists', async () => {
  const { useChartsSym } = await import('../ChartsSymContext')
  return { default: function ListProbe() { seen.syncSym = useChartsSym().syncSym; return null } }
})
vi.mock('./WatchlistPicker', () => ({ default: () => null }))
vi.mock('./LibraryRail', () => ({ default: () => null }))

import WatchlistWidget from './WatchlistWidget'
import { WorkspaceContext, WORKSPACE_FALLBACK } from '../WorkspaceContext'
import { createGroupSymsStore } from '../groupSymsStore'

afterEach(() => { cleanup(); seen.syncSym = undefined })
const opts = { watchKey: 'flagged', watchName: 'Flagged', watchTab: 'mine', libraryRail: false }

describe('the Watchlist widget tells its list whether the group symbol renders blocking', () => {
  it('a board whose group symbols are a store: syncSym true', () => {
    const store = createGroupSymsStore({ A: 'AAPL', B: null, C: null, D: null })
    render(
      <WorkspaceContext.Provider value={{ ...WORKSPACE_FALLBACK, groupSymsStore: store, setGroupSym: () => {}, activeWatchlistRef: { current: null } }}>
        <WatchlistWidget color="A" opts={opts} onOptsChange={() => {}} />
      </WorkspaceContext.Provider>,
    )
    expect(seen.syncSym).toBe(true)
  })
  it('a host with plain group symbols: syncSym false', () => {
    render(
      <WorkspaceContext.Provider value={{ ...WORKSPACE_FALLBACK, groupSyms: { A: 'AAPL', B: null, C: null, D: null }, activeWatchlistRef: { current: null } }}>
        <WatchlistWidget color="A" opts={opts} onOptsChange={() => {}} />
      </WorkspaceContext.Provider>,
    )
    expect(seen.syncSym).toBe(false)
  })
})
