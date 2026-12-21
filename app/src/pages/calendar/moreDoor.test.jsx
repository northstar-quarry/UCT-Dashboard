// Lane Y7: every calendar surface whose ticker menu opens on a hold also draws a touch "⋯" (MoreDoor) that calls the
// SAME useTickerActions().openMenu with the row's own symbol, and a press on it never reaches the row's own tap
// (the earnings peek, or Research). The real menu is TickerActions' own test; this file proves the wiring.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../../components/ui/UIcon', () => ({ default: () => null }))
const mockNavigate = vi.fn()
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal()), useNavigate: () => mockNavigate }))
vi.mock('./useWire', () => ({ useWire: () => globalThis.__wire }))
vi.mock('./useWireCoverage', () => ({ useWireCoverage: () => ({ data: null }) }))

const mockOpenMenu = vi.fn()
vi.mock('../../components/TickerActions', () => ({
  default: () => null,
  useTickerActions: () => ({ menu: null, openMenu: mockOpenMenu, closeMenu: vi.fn(), longPressProps: () => ({}) }),
}))

import CalendarDayTable from './CalendarDayTable'
import EarningsCard from './EarningsCard'
import WeekView from './WeekView'
import WireView from './WireView'
import { DEFAULT_FILTERS } from './filterLogic'

const door = (sym) => screen.getByRole('button', { name: `More actions for ${sym}` })
const opened = () => mockOpenMenu.mock.calls.map(([, sym]) => sym)

beforeEach(() => { mockOpenMenu.mockClear(); mockNavigate.mockClear() })

describe('calendar touch doors open the ticker menu, not the row', () => {
  it('day table: each row has a door for its own symbol; a press opens the menu and not the peek', () => {
    const onSelect = vi.fn()
    render(<CalendarDayTable entries={[{ sym: 'JPM', _timing: 'bmo' }, { sym: 'NFLX', _timing: 'amc' }]} onSelect={onSelect} />)
    fireEvent.click(door('NFLX'))
    expect(opened()).toEqual(['NFLX'])
    expect(onSelect).not.toHaveBeenCalled()
    expect(mockOpenMenu.mock.calls[0][0].type).toBe('moredoor')
  })

  it('earnings card: the door opens the menu for the card symbol, not the peek', () => {
    const onSelect = vi.fn()
    render(<EarningsCard entry={{ sym: 'AAPL', date: '2026-06-02' }} timing="bmo" onSelect={onSelect} />)
    fireEvent.click(door('AAPL'))
    expect(opened()).toEqual(['AAPL'])
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('week tiles: the door is a sibling of the tile button (never nested) and opens the menu, not the peek', () => {
    const onSelect = vi.fn()
    const DS = '2026-08-10'
    const E = (sym) => ({ sym, ew: 0, mc_b: null, eps_est: null, eps_act: null, expected_move: null, mine: true, _sources: [] })
    render(<WeekView weekDates={[DS]} days={{ [DS]: { label: 'MON AUG 10', bmo: [E('AAON'), E('FERG')], amc: [], tbd: [], econ: [], fed: [] } }}
      filters={DEFAULT_FILTERS} eventTypes={new Set()} onSelect={onSelect} />)
    const d = door('FERG')
    expect(d.parentElement.closest('button')).toBeNull()
    fireEvent.click(d)
    expect(opened()).toEqual(['FERG'])
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('wire rows: the door sits beside the row button and opens the menu, not Research', () => {
    globalThis.__wire = { data: { rows: [{ sym: 'NVDA', first_seen_at: 1000, move_pct: 6.4, eps_act: null, rev_act: null }], expected: 37 } }
    render(<MemoryRouter><WireView /></MemoryRouter>)
    const d = door('NVDA')
    expect(d.parentElement.closest('button')).toBeNull()
    fireEvent.click(d)
    expect(opened()).toEqual(['NVDA'])
    expect(mockNavigate).not.toHaveBeenCalled()
  })
})
