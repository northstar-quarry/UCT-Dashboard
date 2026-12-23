// Lane M2: every long-press / right-click menu on a ticker reaches the symbol's chart. "Open chart" is the menu's
// FIRST item, on touch (the bottom sheet) and on desktop (the anchored menu), and it opens the app's one chart deep
// link, `/charts?sym=` (lib/chartDeepLink.js): on touch /charts is the phone chart shell, on desktop the workspace.
import { render, screen, fireEvent } from '@testing-library/react'
import { vi, beforeEach, describe, test, expect } from 'vitest'

const navigateMock = vi.fn()
let touch = false
vi.mock('react-router-dom', () => ({ useNavigate: () => navigateMock }))
vi.mock('../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: vi.fn(), isFlagged: () => false }) }))
vi.mock('../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }) }))
vi.mock('../hooks/useWatchlistAlerts', () => ({
  default: () => ({ createAlert: vi.fn(), deleteAlert: vi.fn(), getAlertsForSym: () => [], hasAlert: () => false }),
}))
vi.mock('../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('../hooks/useBreakpoint', () => ({ useIsTouch: () => touch }))

import TickerActionsMenu from './TickerActions'

const MENU = { sym: 'nvda', x: 100, y: 100 }

beforeEach(() => {
  navigateMock.mockClear()
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => [] }))
})

describe.each([['desktop', false], ['touch', true]])('Open chart (%s)', (_, isTouch) => {
  test('is the first item, opens /charts?sym=, and closes the menu', () => {
    touch = isTouch
    const onClose = vi.fn()
    render(<TickerActionsMenu menu={{ ...MENU, sym: 'NVDA' }} onClose={onClose} />)
    const open = screen.getByRole('button', { name: 'Open chart' })
    expect(open.parentElement.querySelector('button')).toBe(open)
    fireEvent.click(open)
    expect(navigateMock).toHaveBeenCalledWith('/charts?sym=NVDA')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

test('the symbol is upper-cased and encoded by the deep-link helper, never hand-built', () => {
  touch = false
  render(<TickerActionsMenu menu={{ ...MENU, sym: 'brk.b' }} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Open chart' }))
  expect(navigateMock).toHaveBeenCalledWith('/charts?sym=BRK.B')
})
