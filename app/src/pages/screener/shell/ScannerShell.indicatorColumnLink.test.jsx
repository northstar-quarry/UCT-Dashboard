// A link that opens the Screener with one indicator column added (`?indicatorColumn=`).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'

// ── hoisted, stable fixtures ────────────────────────────────────────────────
// META/SAVED must be stable OBJECT IDENTITIES across renders: ScannerShell's
// `viewColumnsFor` is memoized on `[meta]` (load-bearing — useScreenSpec's
// column stability depends on that callback keeping its identity across
// renders that don't change meta), so a mock that returns a fresh literal
// every call would defeat the memo the same way ScannerPro.test.jsx's own
// comment warns about for useScreenerScan's `result`.
const { META, SAVED, scanMock, exportMock, metaMock } = vi.hoisted(() => ({
  META: {
    categories: [{ key: 'descriptive', label: 'Descriptive' }],
    filters: [{ key: 'price', label: 'Price', category: 'descriptive',
      type: 'range', allow_custom: true, presets: [{ label: 'Any' }] }],
    views: [
      { key: 'overview', label: 'Overview', columns: ['ticker', 'company', 'price', 'chg_pct_1d'] },
      { key: 'momentum', label: 'Momentum', columns: ['ticker', 'price', 'rs_rank'] },
    ],
  },
  SAVED: { saved: [], starters: [], create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  scanMock: vi.fn(),
  exportMock: vi.fn(),
  metaMock: vi.fn(),
}))

// ⚠️ THE TOOLBAR NOW CARRIES A REVIEW-CHARTS ACTION, AND IT NAVIGATES, so this
// shell needs a router. Mocked rather than wrapped in a `MemoryRouter`: these
// cases are about the shell's own states, and real routing here would be
// scaffolding that asserts nothing. Entering a review is owned by
// `pages/charts/review/reviewEntry.test.jsx`, where it is the subject.
// No <Router> is rendered here, so the router context is absent, as `useInRouterContext` reports it.
// ScreensManager asks since eb0689c961 (the scan hint leaves the address through the router).
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {}, useInRouterContext: () => false }))

vi.mock('../hooks/useScreenerMeta', () => ({ default: metaMock }))
vi.mock('../hooks/useScreenerScan', () => ({ default: scanMock }))
vi.mock('../hooks/useSavedScreens', () => ({ default: () => SAVED }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('./csvExport', () => ({ exportScreen: exportMock }))
vi.mock('../../../components/TickerPopup', () => ({ default: ({ children }) => <span>{children}</span> }))
vi.mock('../../../components/TickerActions', () => ({
  default: () => null,
  useTickerActions: () => ({ longPressProps: () => ({}), menu: null, closeMenu: () => {} }),
}))
vi.mock('../../../components/PatternFeedbackChip', () => ({ default: () => null }))

import ScannerShell from './ScannerShell'

// Resolve any stray fetch (ScreensManager's useSavedScreens is mocked above,
// but prefetchBars / ticker-meta warmers still fire relative-URL fetches) so
// jsdom never raises an unhandled URL-parse error after a test completes —
// same guard as ScannerPro.test.jsx.
beforeEach(() => {
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  scanMock.mockReset()
  exportMock.mockReset()
  metaMock.mockReset()
  metaMock.mockReturnValue({ meta: META, isLoading: false, error: undefined, retry: vi.fn() })
})

const READY = { result: { total: 1, rows: [{ ticker: 'AAA', price: 10, chg_pct_1d: 1 }], page: 1, snapshot_date: '2026-08-21' },
  isLoading: false, error: null }
const KEY = 'ind:u_0123456789ab.sig'
const STORE = 'uct.screener.indicatorColumns'
const kept = () => JSON.parse(localStorage.getItem(STORE) || '[]')

// ⭐ (2026-12-09) Create Indicator's save receipt links here with `?indicatorColumn=<key>`
describe('ScannerShell — a link that adds an indicator column', () => {
  beforeEach(() => {
    localStorage.removeItem(STORE)
    scanMock.mockReturnValue(READY)
  })
  afterEach(() => { window.history.replaceState(null, '', '/') })

  it('⭐ the asked column is added to the kept columns, and the word leaves the address', () => {
    localStorage.setItem(STORE, JSON.stringify(['ind:h:rsi']))
    window.history.replaceState(null, '', `/screener?tab=stocks&indicatorColumn=${encodeURIComponent(KEY)}`)
    render(<ScannerShell />)
    expect(kept()).toEqual(['ind:h:rsi', KEY])
    expect(window.location.search).toBe('?tab=stocks')
  })
  it('CONTROL: no word, a malformed key, or an embedded shell leaves the columns as they were', () => {
    localStorage.setItem(STORE, JSON.stringify(['ind:h:rsi']))
    window.history.replaceState(null, '', '/screener')
    const a = render(<ScannerShell />)
    a.unmount()
    window.history.replaceState(null, '', '/screener?indicatorColumn=ind%3Anope')
    const b = render(<ScannerShell />)
    b.unmount()
    window.history.replaceState(null, '', `/screener?indicatorColumn=${encodeURIComponent(KEY)}`)
    render(<ScannerShell embedded />)
    expect(kept()).toEqual(['ind:h:rsi'])
  })
})
