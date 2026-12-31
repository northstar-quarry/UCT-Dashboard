// The way from a row of a table to its trades. The filter hook and its codec are the real ones, so the address is the one a board reads.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { BoardFiltersContext } from '../../lib/boardScope'
import { askedFilter } from '../../lib/filterAddress'

vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a-1', setAccount: () => {} }) }))
import useTradesDoor from './useTradesDoor'

const PAGE = '/journal/insights?ins=playbook&sc_acct=a-1&sc_from=2026-10-01&sc_to=2026-12-31&sc_side=Long&sc_setup=VCP&sc_tag=FOMO&sc_v=1'
const set = vi.fn()
const on = (view, url) => ({ children }) => (
  <MemoryRouter initialEntries={[url]}><BoardFiltersContext.Provider value={view && { view, set, clear: vi.fn() }}>{children}</BoardFiltersContext.Provider></MemoryRouter>
)
const door = (view = null, url = PAGE) => {
  const { result } = renderHook(() => ({ door: useTradesDoor(), at: useLocation(), go: useNavigate() }), { wrapper: on(view, url) })
  return {
    open: (only) => act(() => { result.current.door.open(only) }), back: () => act(() => { result.current.go(-1) }),
    all: () => result.current.door.all, here: () => `${result.current.at.pathname}${result.current.at.search}`, search: () => result.current.at.search,
  }
}

beforeEach(() => { set.mockClear() })

describe('from a page', () => {
  it('opens the closed trades with the filter of the page and the row, once encoded, and without the account', () => {
    const d = door()
    d.open({ symbol: 'NVDA' })
    expect(d.here()).toBe('/journal/trades?seg=closed&sc_from=2026-10-01&sc_to=2026-12-31&sc_sym=NVDA&sc_side=Long&sc_setup=VCP&sc_tag=FOMO&sc_v=1')
  })

  it('the row takes the place of the page\'s own choice of the same kind', () => {
    const d = door()
    d.open({ setups: ['Flag, late'] })
    expect(new URLSearchParams(d.search()).get('sc_setup')).toBe('Flag%2C%20late')
    const e = door()
    e.open({ sides: ['Short'] })
    expect(new URLSearchParams(e.search()).get('sc_side')).toBe('Short')
  })

  // The other half of the door: what a board takes over from an address (lib/filterAddress.js).
  it('says it in the words a board reads', () => {
    const d = door(null, '/journal/insights?ins=playbook&sc_side=Long&sc_v=1')
    d.open({ setups: ['Flag, late'] })
    expect(askedFilter(d.search())).toMatchObject({ side: 'Long', setups: ['Flag, late'] })
    const e = door(null, '/journal/insights')
    e.open({ symbol: 'BRK.B' })
    expect(askedFilter(e.search())).toMatchObject({ symbol: 'BRK.B' })
    expect(askedFilter(e.search()).setups).toBeUndefined()
  })

  // Until 2026-12-31 a board had no two dates of its own: the row of a March page said 12 trades and its door opened all of them.
  it('two dates of the page\'s own are the board\'s too', () => {
    const d = door(null, '/journal/insights?ins=playbook&sc_from=2026-03-01&sc_to=2026-03-31&sc_v=1')
    d.open({ setups: ['VCP'] })
    expect(askedFilter(d.search())).toMatchObject({ range: '2026-03-01..2026-03-31', setups: ['VCP'] })
  })

  it('is one move: Back leads to the page as it was, its filter too', () => {
    const d = door()
    d.open({ setups: ['Flag'] })
    d.back()
    expect(d.here()).toBe(PAGE)
  })

  it('has the address of all the trades of the page, for a link', () => {
    expect(door().all()).toBe('/journal/trades?seg=closed&sc_from=2026-10-01&sc_to=2026-12-31&sc_side=Long&sc_setup=VCP&sc_tag=FOMO&sc_v=1')
    expect(door(null, '/journal/insights?ins=playbook').all()).toBe('/journal/trades?seg=closed')
  })
})

describe('from a board', () => {
  const VIEW = { range: 'last_90d', accountId: 'a-1', scope: { sides: [], setups: ['VCP'], mistakes: [], emotions: [], symbol: null } }

  it('sets the filter of the boards, and the address names none: a board clears what an address leaves out, its dates too', () => {
    const d = door(VIEW, '/journal/boards/b1')
    d.open({ symbol: 'NVDA' })
    expect(set.mock.calls).toEqual([['symbol', 'NVDA']])
    expect(d.here()).toBe('/journal/trades?seg=closed')
    expect(askedFilter(d.search())).toBeNull()
    const e = door(VIEW, '/journal/boards/b1')
    e.open({ sides: ['Short'] })
    expect(set.mock.calls.at(-1)).toEqual(['side', 'Short'])
    expect(e.all()).toBe('/journal/trades?seg=closed')
  })
})
