import { afterEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import BackLink from '../components/BackLink'
import { forgetPlaces, placeOf, rememberPlace } from './wayBack'

const place = (pathname, search, board) => placeOf({ pathname, search }, board)

describe('the place an address is', () => {
  it('a board, by its name and with the address it had', () => {
    expect(place('/journal', '', 'Today')).toEqual({ to: '/journal', label: 'Today' })
    expect(place('/journal/trades', '?sc_side=Long', 'My trades')).toEqual({ to: '/journal/trades?sc_side=Long', label: 'My trades' })
  })
  it('a page no board stands for, by the name the menu has for it', () => {
    expect(place('/journal/insights', '?ins=edge')).toEqual({ to: '/journal/insights?ins=edge', label: 'All insights' })
    expect(place('/journal/notebook/research/NVDA').label).toBe('Notebook')
  })
  it('a stock and a day, by what they are', () => {
    expect(place('/journal-2-0/position/nvda')).toEqual({ to: '/journal-2-0/position/nvda', label: 'NVDA' })
    expect(place('/journal-2-0/calendar/2024-12-24').label).toBe('Dec 24, 2024')
  })
  it('is never a trade\'s own page, a page outside the Journal, or one without a name', () => {
    for (const pathname of ['/journal-2-0/trade/t1', '/charts', '/journalist', '/journal/capture-connect', '/journal']) expect(place(pathname)).toBeNull()
  })
})

describe('the way back a page of its own shows', () => {
  const home = window.location.pathname
  afterEach(() => { window.history.replaceState(null, '', home); forgetPlaces() })
  const opened = (pathname) => {
    const { unmount } = render(<MemoryRouter initialEntries={[pathname]}><BackLink fallback={{ to: '/journal/trades', label: 'Trades' }} /></MemoryRouter>)
    const a = screen.getByRole('link'); const said = `${a.textContent} ${a.getAttribute('href')}`; unmount()
    rememberPlace(place(pathname))
    return said
  }

  it('is the board it was opened from, also after the arrows to the next trade; its own when nothing is known', () => {
    expect(opened('/journal-2-0/trade/t1')).toBe('Trades /journal/trades')
    rememberPlace(place('/journal', '', 'Today'))
    expect(opened('/journal-2-0/trade/t1')).toBe('Today /journal')
    expect(opened('/journal-2-0/trade/t2')).toBe('Today /journal')
  })
  it('leads through a stock\'s page the way the member came', () => {
    rememberPlace(place('/journal', '', 'Today'))
    expect(opened('/journal-2-0/position/NVDA')).toBe('Today /journal')
    expect(opened('/journal-2-0/trade/t1')).toBe('NVDA /journal-2-0/position/NVDA')
    expect(opened('/journal-2-0/position/NVDA')).toBe('Today /journal')
  })
  it('does not lead from one day to the one looked at before it', () => {
    rememberPlace(place('/journal/calendar', '', 'Calendar'))
    opened('/journal-2-0/calendar/2024-12-24')
    expect(opened('/journal-2-0/calendar/2024-12-23')).toBe('Calendar /journal/calendar')
    expect(opened('/journal-2-0/trade/t1')).toBe('Dec 23, 2024 /journal-2-0/calendar/2024-12-23')
  })
  it('is forgotten when the member leaves the Journal, not when a trade\'s page takes the board\'s place', () => {
    rememberPlace(place('/journal', '', 'Today'))
    window.history.replaceState(null, '', '/journal-2-0/trade/t1'); forgetPlaces()
    expect(opened('/journal-2-0/trade/t1')).toBe('Today /journal')
    window.history.replaceState(null, '', '/charts'); forgetPlaces()
    expect(opened('/journal-2-0/trade/t1')).toBe('Trades /journal/trades')
  })
})
