/**
 * D25 (Lane L3, 2026-12-20): a member with no trades on a touch tier (phone, tablet, the iPhone / iPad app) gets ONE
 * compact getting-started card with today's note under it, not the first-screen-high funnel. Closing the card writes
 * the `journal_onboarding_dismissed` server preference and it never shows again, on any device. The desktop tier
 * keeps the full funnel until the member has closed it somewhere.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const { setPrefSpy } = vi.hoisted(() => ({ setPrefSpy: vi.fn() }))

let touch = true
let prefs = {}
const account = { id: 'a1', name: 'Default', balanceSource: 'manual' }

vi.mock('../../../hooks/useBreakpoint', async (importOriginal) => ({ ...(await importOriginal()), useIsTouch: () => touch }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs, setPref: setPrefSpy, setPrefMerged: vi.fn() }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: 'a1', account, accounts: [account], setAccount: vi.fn(), isLoading: false }),
}))
vi.mock('../hooks/useJ2Positions', () => ({ default: () => ({ positions: [], isLoading: false, error: null, refresh: vi.fn() }) }))
vi.mock('../hooks/useJ2OptionStrategies', () => ({ default: () => ({ strategies: [], isLoading: false, error: null, refresh: vi.fn() }) }))
vi.mock('../hooks/useJ2AccountComparison', () => ({
  default: () => ({ accounts: [{ id: 'a1', tradeCount: 0 }], isLoading: false, error: null, refresh: vi.fn() }),
}))
vi.mock('../hooks/useCompassOverview', () => ({ default: () => ({ overview: null, isLoading: false, error: null, refresh: vi.fn() }) }))
vi.mock('../hooks/useScope', () => ({ default: () => ({ isActive: false, scope: {}, activeCount: 0 }) }))
vi.mock('../hooks/useFirstReport', () => ({ default: () => ({ show: false, dismiss: vi.fn() }) }))
vi.mock('../components/CoachStrip', () => ({ default: () => null }))
vi.mock('../components/DisciplineLockStrip', () => ({ default: () => null }))
vi.mock('./today/panels/TodayNotePanel', () => ({ default: () => <div data-testid="today-note-panel" /> }))
vi.mock('./today/panels/RegimePanel', () => ({ default: () => null }))
vi.mock('./today/panels/NoticesPanel', () => ({ default: () => null }))

import TodaySurface from './TodaySurface'

const renderToday = () => render(<MemoryRouter><TodaySurface /></MemoryRouter>)

beforeEach(() => {
  touch = true
  prefs = {}
  setPrefSpy.mockClear()
  global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
})

describe('Journal Today, no trades', () => {
  it('touch tier: one compact card with the three doors, and today\'s note under it', () => {
    renderToday()
    expect(screen.getByTestId('today-zero-compact')).toBeInTheDocument()
    expect(screen.queryByTestId('today-zero-data'), 'the full funnel is not on a touch tier').toBeNull()
    for (const name of [/connect broker/i, /import csv/i, /log a trade/i]) expect(screen.getByRole(name.source.includes('connect') ? 'link' : 'button', { name })).toBeInTheDocument()
    expect(screen.getByTestId('today-note-panel')).toBeInTheDocument()
  })

  it('closing it writes the server preference', () => {
    renderToday()
    fireEvent.click(screen.getByRole('button', { name: /close getting started/i }))
    expect(setPrefSpy).toHaveBeenCalledWith('journal_onboarding_dismissed', '1')
  })

  it('once closed it never shows again, on a touch tier or the desktop; the note stays', () => {
    prefs = { journal_onboarding_dismissed: '1' }
    for (const t of [true, false]) {
      touch = t
      const { unmount } = renderToday()
      expect(screen.queryByTestId('today-zero-compact')).toBeNull()
      expect(screen.queryByTestId('today-zero-data')).toBeNull()
      expect(screen.getByTestId('today-note-panel')).toBeInTheDocument()
      unmount()
    }
  })

  it('control: the desktop tier keeps the full funnel while it has not been closed', () => {
    touch = false
    renderToday()
    expect(screen.getByTestId('today-zero-data')).toBeInTheDocument()
    expect(screen.queryByTestId('today-zero-compact')).toBeNull()
    expect(screen.queryByTestId('today-note-panel')).toBeNull()
  })
})
