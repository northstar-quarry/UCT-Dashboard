// The open book is asked for every 15 seconds. ONE failed answer took every position off the screen (and the figures off
// the board) until the next good one, and the notice printed the status code.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mockRefresh = vi.fn()
let mockPositions
let mockOptions
const HELD = [{ id: 1, symbol: 'AAPL', side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-06-01', stopPrice: 95 }]
vi.mock('../hooks/useJ2Positions', () => ({ default: () => ({ isLoading: false, refresh: mockRefresh, ...mockPositions }) }))
vi.mock('../hooks/useJ2OptionStrategies', () => ({ default: () => ({ strategies: [], isLoading: false, refresh: vi.fn(), ...mockOptions }) }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', account: { id: 'a1', name: 'Test' }, accounts: [] }) }))
vi.mock('../hooks/useJ2Nudges', () => ({ default: () => ({ nudges: null }) }))
vi.mock('../hooks/useBrokerWarming', () => ({ default: () => ({ warming: false, broker: null }) }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: { AAPL: { price: 110, change_pct: 2 } }, isStreaming: false }) }))
vi.mock('../components/BrokerAccountHero', () => ({ default: () => null }))
vi.mock('../components/BrokerReviewNudge', () => ({ default: () => null }))
vi.mock('../components/NudgesBanner', () => ({ default: () => null }))
vi.mock('../components/HoldingsList', () => ({ default: () => <div data-testid="holdings" /> }))

import OpenPositionsTab from './OpenPositionsTab'
import { OpenBookSummary } from '../components/OpenBookStats'

const e500 = new Error('500')
afterEach(() => { cleanup(); mockRefresh.mockClear(); mockOptions = {} })

describe('Open positions when a read fails', () => {
  it('a refresh that failed keeps the positions on screen and says it did not refresh', async () => {
    mockPositions = { positions: HELD, error: e500, failed: false }
    render(<OpenPositionsTab settings={{}} />)
    expect(screen.getByTestId('holdings')).toBeInTheDocument()
    expect(screen.getByText("Couldn't refresh your open positions. What you see is from the last time it loaded.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/500/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(mockRefresh).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled())
  })

  it('a book that was never read is the notice alone: no table, no "no open positions"', () => {
    mockPositions = { positions: [], error: e500, failed: true }
    render(<OpenPositionsTab settings={{}} />)
    expect(screen.getByText("Couldn't load your open positions.")).toBeInTheDocument()
    expect(screen.queryByTestId('holdings')).toBeNull()
    expect(document.body.textContent).not.toMatch(/no open positions|500/i)
  })

  it('option strategies that did not load are said; the shares stay', () => {
    mockPositions = { positions: HELD, error: null, failed: false }
    mockOptions = { error: e500, failed: true }
    render(<OpenPositionsTab settings={{}} />)
    expect(screen.getByText("Couldn't load your open options.")).toBeInTheDocument()
    expect(screen.getByTestId('holdings')).toBeInTheDocument()
  })

  it('CONTROL: nothing failed, nothing said', () => {
    mockPositions = { positions: HELD, error: null, failed: false }
    render(<OpenPositionsTab settings={{}} />)
    expect(document.querySelector('[data-load-failed]')).toBeNull()
  })

  it("the board's figures stay through a failed refresh too, and a book never read says so", () => {
    mockPositions = { positions: HELD, error: e500, failed: false }
    const { unmount } = render(<OpenBookSummary settings={{}} />)
    expect(document.querySelector('[data-load-failed]')).toBeNull()
    expect(screen.getByText('Unrealized')).toBeInTheDocument()
    unmount()
    mockPositions = { positions: [], error: e500, failed: true }
    render(<OpenBookSummary settings={{}} />)
    expect(screen.getByText("Couldn't load your open positions.")).toBeInTheDocument()
  })
})
