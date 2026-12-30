import { describe, it, expect, vi } from 'vitest'
import { standAt } from '../../../testing/clock'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// PortfolioAttentionBanner is a thin, read-only display over
// useJ2PositionsAttention's SWR fetch — the endpoint's own contract (dedupe,
// auth, degrade-gracefully) is covered server-side in
// tests/test_journal_two_positions_attention.py. These tests exercise only
// the render logic: empty → null, data → per-symbol facts/context.
const mockUseAttention = vi.fn()
vi.mock('../hooks/useJ2PositionsAttention', () => ({
  default: () => mockUseAttention(),
}))

import PortfolioAttentionBanner from './PortfolioAttentionBanner'

standAt('2026-12-28T15:00:00Z')

// Cards are react-router Links (Attention Signal Propagation V1 click-through)
// — every render needs a Router ancestor, matching the HoldingsList.test.jsx
// convention for the same reason.
const renderBanner = () => render(<MemoryRouter><PortfolioAttentionBanner /></MemoryRouter>)

describe('PortfolioAttentionBanner', () => {
  it('renders nothing when there are no open positions (empty attention map)', () => {
    mockUseAttention.mockReturnValue({ attention: {}, isLoading: false, error: null })
    const { container } = renderBanner()
    expect(container.firstChild).toBeNull()
  })

  it('renders nothing while still loading', () => {
    mockUseAttention.mockReturnValue({ attention: {}, isLoading: true, error: null })
    const { container } = renderBanner()
    expect(container.firstChild).toBeNull()
  })

  // S8 / Attention Freshness Propagation V1 — a total fetch failure must NOT
  // collapse into the same rendered-nothing state as "no open positions": a
  // real outage previously read as reassuring silence.
  it('a fetch error says so with a way to ask again, never silence', () => {
    const retry = vi.fn()
    mockUseAttention.mockReturnValue({ attention: {}, isLoading: false, error: new Error('500'), retry })
    renderBanner()
    expect(screen.getByTestId('portfolio-attention-banner')).toBeInTheDocument()
    expect(screen.getByText("Couldn't load what is new with your positions.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('a row for each name something happened to, with the facts and their day; none for a quiet one', () => {
    mockUseAttention.mockReturnValue({
      isLoading: false,
      error: null,
      attention: {
        NVDA: {
          status: 'ok',
          notable: true,
          facts: [
            { kind: 'price_move', label: 'Moving +5.2% today', as_of: '2026-09-05', source: 'live price', freshness: 'fresh' },
            { kind: 'earnings_proximity', label: 'Reports in 2 days', as_of: '2026-09-07', source: 'calendar', freshness: 'stale' },
          ],
          context: { composite_rating: 92, rs_rank: 88 },
        },
        MSFT: {
          status: 'ok',
          notable: false,
          facts: [],
          context: { composite_rating: null, rs_rank: null },
        },
      },
    })
    renderBanner()

    expect(screen.getByTestId('portfolio-attention-banner')).toBeInTheDocument()
    // facts + context, with evidence dates (never a rendered "now")
    const nvdaCard = screen.getByTestId('attention-card-NVDA')
    expect(nvdaCard).toHaveTextContent('Moving +5.2% today')
    expect(nvdaCard).toHaveTextContent('Sep 5')
    expect(nvdaCard).toHaveTextContent('Reports in 2 days')
    expect(nvdaCard).toHaveTextContent('Rating 92')
    expect(nvdaCard).toHaveTextContent('RS 88')
    // S8 / Attention Freshness Propagation V1 — where a fact comes from is in its tooltip (and in words on the position's
    // own page); one that is out of date says so in the row.
    expect(screen.getByTitle('Source: live price · fresh')).toHaveTextContent('Moving +5.2% today')
    expect(screen.getByTitle('Source: calendar · out of date')).toHaveTextContent('Reports in 2 days Sep 7 out of date')
    expect(nvdaCard.textContent.match(/out of date/g)).toHaveLength(1)

    expect(screen.queryByTestId('attention-card-MSFT')).toBeNull()
  })

  it('with nothing new anywhere there is no list at all', () => {
    mockUseAttention.mockReturnValue({ isLoading: false, error: null, attention: { MSFT: { status: 'ok', notable: false, facts: [], context: { rs_rank: 60 } } } })
    expect(renderBanner().container).toBeEmptyDOMElement()
  })

  it('a name that could be checked only in part says so, never hiding it silently', () => {
    mockUseAttention.mockReturnValue({
      isLoading: false,
      error: null,
      attention: {
        TSLA: { status: 'partial', notable: false, facts: [], context: {} },
      },
    })
    renderBanner()
    expect(screen.getByTestId('attention-card-TSLA')).toHaveTextContent('Not everything could be checked')
  })

  it('links each row into PositionDetailPage for the same symbol (Attention Signal Propagation V1)', () => {
    mockUseAttention.mockReturnValue({
      isLoading: false,
      error: null,
      attention: {
        NVDA: { status: 'ok', notable: true, facts: [{ kind: 'filing', label: 'New filing', as_of: '2026-09-07' }], context: {} },
      },
    })
    renderBanner()
    const card = screen.getByTestId('attention-card-NVDA')
    expect(card.tagName).toBe('A')
    expect(card).toHaveAttribute('href', '/journal-2-0/position/NVDA')
  })
})
