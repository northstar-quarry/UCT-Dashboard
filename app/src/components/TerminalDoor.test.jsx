// The way into the Terminal from a stock's menu and popup: offered only while the shell is open to the member, and it
// opens that stock's one page (`NVDA PAGE`) through the shell's own link shape.
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { vi, beforeEach, describe, test, expect } from 'vitest'
import { AuthContext } from '../context/AuthContext'
import { TERMINAL_NEXT_COHORT, stockPagePath } from '../pages/terminal/terminalGate'
import { commandOfHref } from '../pages/terminal/commandInterchange'

vi.mock('../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: vi.fn(), isFlagged: () => false }) }))
vi.mock('../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }) }))
vi.mock('../hooks/useWatchlistAlerts', () => ({
  default: () => ({ createAlert: vi.fn(), deleteAlert: vi.fn(), getAlertsForSym: () => [], hasAlert: () => false }),
}))
vi.mock('../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('../hooks/useBreakpoint', () => ({ useIsTouch: () => false }))

import TickerActionsMenu from './TickerActions'

function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output> }
const show = (cohorts, onClose = vi.fn()) => {
  render(
    <AuthContext.Provider value={{ cohorts }}>
      <MemoryRouter initialEntries={['/charts']}>
        <TickerActionsMenu menu={{ sym: 'BRK.B', x: 10, y: 10 }} onClose={onClose} /><Where />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
  return onClose
}
const door = () => screen.queryByRole('button', { name: 'Open in Terminal' })

beforeEach(() => { global.fetch = vi.fn(async () => ({ ok: true, json: async () => [] })) })

describe('Open in Terminal', () => {
  test('opens the stock\'s page in the Terminal and closes the menu', () => {
    const onClose = show([TERMINAL_NEXT_COHORT])
    fireEvent.click(door())
    expect(screen.getByTestId('where').textContent).toBe('/terminal?cmd=BRK.B%20PAGE')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
  test.each([[[]], [undefined], [['other']]])('is not offered while the Terminal is closed to the member (%j)', (cohorts) => {
    show(cohorts)
    expect(screen.getByRole('button', { name: 'Full Research' })).toBeInTheDocument()   // the menu itself did draw
    expect(door()).toBeNull()
  })
  test('the link is one the shell reads back as the same command', () => {
    expect(stockPagePath('nvda')).toBe('/terminal?cmd=NVDA%20PAGE')
    expect(commandOfHref(stockPagePath('nvda'))).toBe('NVDA PAGE')
  })
})
