import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderWithProviders, screen, fireEvent } from '../../test-utils'
import ResearchHeader from './ResearchHeader'

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useNavigate: () => mockNavigate }
})

// SymbolSearch's real dropdown/fetch behavior isn't the point of this test --
// stub it to a minimal control that exposes onSymbolChange directly, mirroring
// how other header tests in this app isolate SymbolSearch (it already has its
// own dedicated test coverage elsewhere).
//
// Identity Normalization Hardening V1: the two instances are distinguished by
// `displayLabel` (exactly how the real component tells them apart to decide
// what the trigger button shows), NOT by `sym` truthiness -- both instances
// now receive the same real, current `sym` (the Compare picker used to get
// sym={null}, which defeated SymbolSearch's own self-exclusion guard).
vi.mock('../../components/chart/SymbolSearch', () => ({
  default: ({ sym, onSymbolChange, displayLabel }) => (
    <button
      data-testid={displayLabel ? 'symbol-search-compare' : 'symbol-search-primary'}
      data-sym={sym == null ? '' : String(sym)}
      onClick={() => onSymbolChange(displayLabel ? 'MSFT' : 'TSLA')}
    >
      {displayLabel || sym || 'search'}
    </button>
  ),
}))

describe('ResearchHeader — Compare entry point', () => {
  beforeEach(() => mockNavigate.mockClear())

  it('renders a Compare entry point distinct from the primary symbol search', () => {
    renderWithProviders(
      <ResearchHeader sym="AAPL" meta={{}} live={{}} ratings={null} onSymbolChange={() => {}} />,
    )
    expect(screen.getByTestId('research-compare-entry')).toBeInTheDocument()
    expect(screen.getByTestId('symbol-search-compare')).toHaveTextContent('+ Compare')
  })

  it('choosing a comparator navigates to the canonical compare route for the current sym', () => {
    renderWithProviders(
      <ResearchHeader sym="AAPL" meta={{}} live={{}} ratings={null} onSymbolChange={() => {}} />,
    )
    fireEvent.click(screen.getByTestId('symbol-search-compare'))
    expect(mockNavigate).toHaveBeenCalledWith('/research/AAPL/compare/MSFT')
  })

  it('the Compare picker receives the real current sym, not null (Identity Normalization Hardening V1)', () => {
    // Passing sym={null} to the Compare instance used to defeat SymbolSearch's
    // own `clean !== sym` self-exclusion guard and shipped a literal
    // "null — click to search" tooltip.
    renderWithProviders(
      <ResearchHeader sym="AAPL" meta={{}} live={{}} ratings={null} onSymbolChange={() => {}} />,
    )
    expect(screen.getByTestId('symbol-search-compare')).toHaveAttribute('data-sym', 'AAPL')
  })

  it('the primary symbol search still calls onSymbolChange, not the compare navigator', () => {
    const onSymbolChange = vi.fn()
    renderWithProviders(
      <ResearchHeader sym="AAPL" meta={{}} live={{}} ratings={null} onSymbolChange={onSymbolChange} />,
    )
    fireEvent.click(screen.getByTestId('symbol-search-primary'))
    expect(onSymbolChange).toHaveBeenCalledWith('TSLA')
    expect(mockNavigate).not.toHaveBeenCalled()
  })
})

// (UX audit 2026-12-27, finding 5) On a phone the stock page had no chart and no actions near the top. The price line,
// its range chips and Chart / Alert / Watchlist (ResearchPhoneBar.jsx, its own tests beside it) sit right under the
// price, before the symbol search. Wider than a phone, the header is exactly what it was.
describe('ResearchHeader: the phone bar under the price', () => {
  const realMM = window.matchMedia
  const realFetch = globalThis.fetch
  afterEach(() => { window.matchMedia = realMM; globalThis.fetch = realFetch })
  const viewport = (px) => {
    window.matchMedia = (q) => {
      const max = /max-width:\s*(\d+)px/.exec(q), min = /min-width:\s*(\d+)px/.exec(q)
      return { matches: (!max || px <= +max[1]) && (!min || px >= +min[1]), media: q, addEventListener: () => {}, removeEventListener: () => {} }
    }
  }
  const header = () => renderWithProviders(
    <ResearchHeader sym="NVDA" meta={{ name: 'NVIDIA Corporation' }} live={{ price: 141.83, change_pct: 0.72 }} ratings={null} onSymbolChange={() => {}} />,
  )

  it('at 390 px it is drawn after the price and before the symbol search', () => {
    viewport(390)
    globalThis.fetch = vi.fn(() => new Promise(() => {}))
    header()
    const bar = screen.getByTestId('research-phone-bar')
    expect(bar.previousElementSibling.textContent).toContain('$141.83')
    expect(bar.nextElementSibling.querySelector('[data-testid="symbol-search-primary"]')).toBeTruthy()
    for (const name of ['Chart', 'Alert', 'Watchlist']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
  })

  it.each([820, 1280])('at %i px (tablet, desktop) it is not drawn and nothing is asked for', (px) => {
    viewport(px)
    globalThis.fetch = vi.fn(() => new Promise(() => {}))
    header()
    expect(screen.queryByTestId('research-phone-bar')).toBeNull()
    expect(globalThis.fetch.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/api/screener/sparks'))).toEqual([])
    expect(screen.getByTestId('symbol-search-primary')).toBeInTheDocument()
  })
})
