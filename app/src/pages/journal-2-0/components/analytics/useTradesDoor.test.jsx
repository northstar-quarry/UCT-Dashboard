// The way from a row of a table to its trades. The filter hook and its codec are the real ones, so the address is the one a board reads.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { BoardFiltersContext } from '../../lib/boardScope'
import { askedFilter } from '../../lib/filterAddress'

vi.mock('../../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a-1', setAccount: () => {} }) }))
vi.mock('../../hooks/useJ2Settings', () => ({ default: () => ({ settings: { emotionTags: ['FOMO', 'calm'] } }) }))
import useTradesDoor, { EVERY_CLOSED_TRADE } from './useTradesDoor'

const PAGE = '/journal/insights?ins=playbook&sc_acct=a-1&sc_from=2026-10-01&sc_to=2026-12-31&sc_side=Long&sc_setup=VCP&sc_tag=FOMO&sc_v=1'
const EVERYTHING = { range: 'all', side: undefined, symbol: undefined, setups: undefined, mistakes: undefined, emotions: undefined }
const set = vi.fn()
const on = (view, url) => ({ children }) => (
  <MemoryRouter initialEntries={[url]}><BoardFiltersContext.Provider value={view && { view, set, clear: vi.fn() }}>{children}</BoardFiltersContext.Provider></MemoryRouter>
)
const door = (view = null, url = PAGE, counted = null) => {
  const { result } = renderHook(() => ({ door: useTradesDoor(counted), at: useLocation(), go: useNavigate() }), { wrapper: on(view, url) })
  return {
    open: (only) => act(() => { result.current.door.toTrades(only)() }), has: (only) => typeof result.current.door.toTrades(only) === 'function',
    back: () => act(() => { result.current.go(-1) }),
    all: () => result.current.door.all, here: () => `${result.current.at.pathname}${result.current.at.search}`, search: () => result.current.at.search,
  }
}
const asksFor = (address) => askedFilter(address.slice(address.indexOf('?')), {}, ['FOMO', 'calm'])

beforeEach(() => { set.mockClear(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-31T15:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

describe('from a page', () => {
  it('opens the closed trades with the filter of the page and the row, once encoded, and without the account', () => {
    const d = door()
    d.open({ symbol: 'NVDA' })
    expect(d.here()).toBe('/journal/trades?seg=closed&sc_from=2026-10-01&sc_to=2026-12-31&sc_sym=NVDA&sc_exact=1&sc_side=Long&sc_setup=VCP&sc_tag=FOMO&sc_v=1')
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
  })

  // An address without a filter leaves the boards on what they are set to: "3 trades have no setup" opened their 90 days, without the three.
  it('and without a filter that address says so: every trade there is', () => {
    expect(door(null, '/journal/insights?ins=playbook').all()).toBe(EVERY_CLOSED_TRADE)
    expect(asksFor(EVERY_CLOSED_TRADE)).toEqual(EVERYTHING)
  })
})

describe('a page finds a symbol by its first letters, and a board wants it whole', () => {
  const NV = '/journal/insights?ins=playbook&sc_sym=NV&sc_v=1'
  it('letters that found one symbol are that one', () => {
    const d = door(null, NV, [{ symbol: 'NVDA' }])
    d.open({ setups: ['VCP'] })
    expect(asksFor(d.here())).toEqual({ ...EVERYTHING, symbol: 'NVDA', setups: ['VCP'] })
    expect(asksFor(door(null, NV, [{ symbol: 'NVDA' }]).all()).symbol).toBe('NVDA')
  })
  it.each([['several', [{ symbol: 'NVDA' }, { symbol: 'NVO' }]], ['none known yet', null]])('letters that found %s are no board\'s: the number has no door, a symbol\'s own has', (_, counted) => {
    const d = door(null, NV, counted)
    expect([d.has({ setups: ['VCP'] }), d.has({ sides: ['Long'] }), d.has({ symbol: 'NVO' })]).toEqual([false, false, true])
    // The link is to all of them, and maybe more.
    expect(asksFor(d.all())).toEqual(EVERYTHING)
    d.open({ symbol: 'NVO' })
    expect(asksFor(d.here()).symbol).toBe('NVO')
  })
  it('one that came whole, from a board, stays it', () => {
    const d = door(null, `${NV.replace('NV&', 'NVDA&')}&sc_exact=1`)
    d.open({ setups: ['VCP'] })
    expect(asksFor(d.here())).toEqual({ ...EVERYTHING, symbol: 'NVDA', setups: ['VCP'] })
  })
})

describe('a page takes a trade with any of the tags ticked, and a board one with a mistake AND a feeling', () => {
  const ticked = (tags) => `/journal/insights?ins=playbook&sc_side=Long&sc_tag=${tags}&sc_v=1`
  it.each(['chased,late', 'FOMO,calm', 'late'])('all of one kind go along: %s', (tags) => {
    expect(door(null, ticked(tags)).has({ setups: ['VCP'] })).toBe(true)
  })
  it('both kinds: no door, and the link leaves them out', () => {
    const d = door(null, ticked('late,calm'))
    expect([d.has({ setups: ['VCP'] }), d.has({ symbol: 'NVDA' })]).toEqual([false, false])
    expect(asksFor(d.all())).toEqual({ ...EVERYTHING, side: 'Long' })
  })
})

describe('from a board', () => {
  const VIEW = { range: 'last_90d', accountId: 'a-1', scope: { sides: [], setups: ['VCP'], mistakes: ['late'], emotions: ['calm'], symbol: null } }
  const AS_VIEW = { ...EVERYTHING, range: 'last_90d', setups: ['VCP'], mistakes: ['late'], emotions: ['calm'] }

  // The Trades page of a member who has no log on any board reads its address, and showed every trade.
  it('the whole filter goes along, its dates too, and comes out as it was', () => {
    const d = door(VIEW, '/journal/boards/b1')
    d.open({ symbol: 'NVDA' })
    expect(set).not.toHaveBeenCalled()
    expect(asksFor(d.here())).toEqual({ ...AS_VIEW, symbol: 'NVDA' })
    const e = door(VIEW, '/journal/boards/b1')
    e.open({ sides: ['Short'] })
    expect(asksFor(e.here())).toEqual({ ...AS_VIEW, side: 'Short' })
    expect(asksFor(e.all())).toEqual(AS_VIEW)
  })

  it('"Last 20 trades" are no two days: the filter is set on the boards, which keep it, and the address names none', () => {
    const d = door({ ...VIEW, range: 'last_20_trades' }, '/journal/boards/b1')
    d.open({ sides: ['Short'] })
    expect(set.mock.calls).toEqual([['side', 'Short']])
    expect(d.here()).toBe('/journal/trades?seg=closed')
    expect(asksFor(d.here())).toBeNull()
    expect(d.all()).toBe('/journal/trades?seg=closed')
  })
})
