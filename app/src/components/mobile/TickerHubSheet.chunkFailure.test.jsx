// The iPad crash of 2026-12-27: a hub block whose chunk will not load must not take the page down.
//
// Production report (/today, 22:46Z, iPad app, landscape): "TypeError: Importing a module script failed.", component stack
// TickerHubSheet -> Lazy, caught by the app's OUTERMOST boundary, so the whole screen became "Something went wrong on this
// page" with no tab bar. A deploy had deleted the chunk files of the build the page loaded (StockPage-*.js 404). The hub's
// blocks were bare React.lazy, which rethrows a failed import to the nearest boundary. Now each block is a lazyDoor: the
// failure stays in its own box with a "Try again", and the update toast is asked for.
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: vi.fn() }) }))
vi.mock('../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: vi.fn(), hasAlert: () => false }) }))
vi.mock('../../hooks/useTickerTweets', () => ({ default: () => ({ data: undefined }) }))
vi.mock('../../hooks/useFilingWatch', () => ({
  default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null, createOrReactivate: vi.fn(), suspend: vi.fn() }),
}))
vi.mock('../voice/CompassAssistButton', () => ({ default: ({ label }) => <button>{label}</button> }))
vi.mock('../CompareSymbolSearch', () => ({ default: () => <button>Compare</button> }))
const announce = vi.hoisted(() => vi.fn())
vi.mock('../../lib/reloadGuard', async (orig) => ({ ...(await orig()), announceUpdateRequired: announce }))

// The stock page chunk: the first import fails the way WebKit words a deleted chunk; a later one (the retry, after the
// file is back or the module loaded elsewhere) succeeds.
const chunk = vi.hoisted(() => ({ fail: true, imports: 0 }))
vi.mock('./StockPage', () => {
  chunk.imports += 1
  if (chunk.fail) throw new TypeError('Importing a module script failed.')
  return {
    StockChartBlock: ({ sym }) => <div data-testid="stock-chart">{`chart ${sym}`}</div>,
    StockSections: () => <div data-testid="stock-sections">sections</div>,
  }
})

import ErrorBoundary from '../ErrorBoundary'
import { TickerHubProvider, useTickerHub } from './TickerHubContext'
import TickerHubSheet from './TickerHubSheet'

function Opener() {
  const { openTicker } = useTickerHub()
  return <button onClick={() => openTicker('NVDA')}>open NVDA</button>
}

function renderHub() {
  return render(
    <MemoryRouter>
      <ErrorBoundary fallback={<div>APP BOUNDARY: Something went wrong on this page</div>}>
        <TickerHubProvider><Opener /><TickerHubSheet /></TickerHubProvider>
      </ErrorBoundary>
    </MemoryRouter>,
  )
}

describe('Ticker hub: a block whose chunk does not load stays inside the hub', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

  it('the page and the hub stay up; the chart box says it did not load and offers Try again; the update toast is asked for', async () => {
    renderHub()
    fireEvent.click(screen.getByText('open NVDA'))
    expect(await screen.findByText(/The chart didn.t load/)).toBeTruthy()
    expect(screen.queryByText(/APP BOUNDARY/), 'the failure reached the app boundary (the crash)').toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    // the rest of the hub is still usable: its action row rendered
    expect(screen.getAllByRole('button', { name: /Alert/i }).length).toBeGreaterThan(0)
    expect(announce).toHaveBeenCalled()

    // the file is back (or a reload fetched the new build): Try again draws the real chart
    chunk.fail = false
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]) })
    expect(await screen.findByTestId('stock-chart')).toBeTruthy()
    expect(screen.queryByText(/APP BOUNDARY/)).toBeNull()
  })
})
