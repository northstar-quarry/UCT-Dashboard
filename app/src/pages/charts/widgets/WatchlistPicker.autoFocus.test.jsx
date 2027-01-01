// The chooser's search field must not take the focus by itself on a touch screen. On an iPad, opening Charts with the
// watchlist panel left on its list chooser put the focus in the search field, and the screen keyboard came up over
// half the chart (iOS app punch list, 2027-01-01). Under a mouse the field keeps the focus it always took.
import { render, screen } from '@testing-library/react'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import WatchlistPicker from './WatchlistPicker'
import { MQ } from '../../../styles/breakpoints'

vi.mock('../../../hooks/useFlagged', () => ({
  useFlagged: () => ({ flagged: ['NVDA'], flaggedName: 'Flagged' }),
}))
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { display_name: 'Test' } }),
}))

// The pointer the browser reports: a finger is coarse, a mouse is not (hooks/useBreakpoint useHasCoarsePointer).
const realMatchMedia = window.matchMedia
const pointer = (coarse) => {
  window.matchMedia = (query) => ({
    matches: coarse && query === MQ.coarsePointer, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
  })
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve([]) })))
})
afterEach(() => { window.matchMedia = realMatchMedia; vi.unstubAllGlobals() })

test('the search field takes the focus by itself under a mouse, and never under a finger', () => {
  pointer(false)
  const desktop = render(<WatchlistPicker onPick={() => {}} />)
  expect(screen.getByRole('textbox', { name: 'Search' })).toHaveFocus()   // as before this change
  desktop.unmount()

  pointer(true)
  render(<WatchlistPicker onPick={() => {}} />)
  const field = screen.getByRole('textbox', { name: 'Search' })
  expect(field).toBeInTheDocument()                    // non-vacuity: the chooser and its field are drawn
  expect(field).not.toHaveFocus()
  expect(document.activeElement).toBe(document.body)   // and nothing else took it
})
