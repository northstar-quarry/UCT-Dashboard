import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BoardFiltersContext, boardScope } from './boardScope'

vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'page-account', setAccount: vi.fn(), accounts: [], isLoading: false }) }))
import useScope from '../hooks/useScope'

const VIEW = { range: 'last_90d', accountId: 'a1', scope: { sides: ['Short'], setups: ['VCP, tight', 'EP'], mistakes: ['Chased'], emotions: ['FOMO'], symbol: 'NVDA' } }
const on = (ctx, url = '/journal/boards') => ({ children }) => (
  <MemoryRouter initialEntries={[url]}><BoardFiltersContext.Provider value={ctx}>{children}</BoardFiltersContext.Provider></MemoryRouter>
)

describe('a board\'s filters as the Journal\'s scope', () => {
  it('asks the server in the words it resolves: the range by name, the symbol exactly, a mistake and a feeling apart', () => {
    expect(boardScope(VIEW).apiParams).toEqual({
      account_id: 'a1', range: 'last_90d', symbol: 'NVDA', symbol_exact: 'true', sides: 'Short',
      setups: 'VCP%2C%20tight,EP', mistakes: 'Chased', emotions: 'FOMO', limit: 50, offset: 0,
    })
  })
  it('two days of the member\'s own are asked for as a page asks for them, and an open end not at all', () => {
    const asks = (range) => boardScope({ range, accountId: null, scope: null }).apiParams
    expect(asks('2026-03-01..2026-03-31')).toEqual({ date_from: '2026-03-01', date_to: '2026-03-31', limit: 50, offset: 0 })
    expect(asks('2026-03-01..')).toEqual({ date_from: '2026-03-01', limit: 50, offset: 0 })
    expect(asks('..2026-03-31')).toEqual({ date_to: '2026-03-31', limit: 50, offset: 0 })
  })
  it('its symbol is meant whole, wherever the filter goes from here', () => {
    expect(boardScope(VIEW).scope).toMatchObject({ symbol: 'NVDA', exact: true })
    expect('exact' in boardScope({ range: 'all', scope: { sides: ['Long'] } }).scope).toBe(false)
  })
  it('says nothing about a filter that is not set', () => {
    expect(boardScope({ range: 'all', accountId: null, scope: null }).apiParams).toEqual({ range: 'all', limit: 50, offset: 0 })
  })
})

describe('useScope on a board', () => {
  it('is the board\'s filter bar, whatever the page address still says', () => {
    const { result } = renderHook(() => useScope(), { wrapper: on({ view: VIEW }, '/journal/boards?sc_v=1&sc_sym=TSLA&sc_side=Long') })
    expect(result.current.onBoard).toBe(true)
    expect(result.current.scope.symbol).toBe('NVDA')
    expect(result.current.apiParams.sides).toBe('Short')
    expect(result.current.activeCount).toBe(4)
  })
  it('keeps one object while the filters stand still, so nothing is asked for twice', () => {
    const { result, rerender } = renderHook(() => useScope(), { wrapper: on({ view: VIEW }) })
    const first = result.current.apiParams
    rerender()
    expect(result.current.apiParams).toBe(first)
  })
  it('a change made in a widget changes the board\'s bar', () => {
    const set = vi.fn(); const clear = vi.fn()
    const { result } = renderHook(() => useScope(), { wrapper: on({ view: VIEW, set, clear }) })
    act(() => { result.current.setFacet('setups', ['EP']); result.current.toggleMember('sides', 'Short'); result.current.setFacet('symbol', '') ; result.current.clearScope() })
    expect(set.mock.calls).toEqual([['setups', ['EP']], ['side', undefined], ['symbol', undefined]])
    expect(clear).toHaveBeenCalledTimes(1)
  })
  it('off a board it is the page\'s address, as before', () => {
    const { result } = renderHook(() => useScope(), { wrapper: on(null, '/journal/trades?sc_v=1&sc_sym=TSLA') })
    expect(result.current.onBoard).toBeUndefined()
    expect(result.current.apiParams).toMatchObject({ account_id: 'page-account', symbol: 'TSLA' })
    expect('range' in result.current.apiParams).toBe(false)
  })
})
