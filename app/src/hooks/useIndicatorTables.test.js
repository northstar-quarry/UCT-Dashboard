// (2026-12-28) The tables a member's saved JavaScript indicators draw for one symbol: the request (`useIndicatorTables.js`).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { INDICATOR_TABLES_URL, indicatorTablesKey, indicatorTablesFetcher } from './useIndicatorTables'

const A = 'u_0123456789ab'
const B = 'u_ba9876543210'
const answer = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body })

afterEach(() => { vi.unstubAllGlobals() })

describe('the key', () => {
  it('the ids in order, each once, and the symbol', () => {
    expect(indicatorTablesKey([A, B, A], 'NVDA')).toEqual([INDICATOR_TABLES_URL, `${A},${B}`, 'NVDA'])
  })

  it('⛔ nothing is asked with no table or no symbol', () => {
    expect(indicatorTablesKey([], 'NVDA')).toBe(null)
    expect(indicatorTablesKey([A], null)).toBe(null)
    expect(indicatorTablesKey([A], '')).toBe(null)
  })
})

describe('the request', () => {
  it('one POST per indicator, carrying the id and the symbol and the member’s session', async () => {
    const fetch = vi.fn(async (_url, init) => answer(200, { state: 'ok', name: JSON.parse(init.body).def_id }))
    vi.stubGlobal('fetch', fetch)
    const out = await indicatorTablesFetcher([INDICATOR_TABLES_URL, `${A},${B}`, 'NVDA'])
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls.map(([url, init]) => [url, init.method, init.credentials, JSON.parse(init.body)])).toEqual([
      [INDICATOR_TABLES_URL, 'POST', 'include', { def_id: A, sym: 'NVDA' }],
      [INDICATOR_TABLES_URL, 'POST', 'include', { def_id: B, sym: 'NVDA' }],
    ])
    expect(out).toEqual({ [A]: { state: 'ok', name: A }, [B]: { state: 'ok', name: B } })
  })

  it('⛔ every asked indicator has an answer: a failure is a refusal by name, and one failing leaves the other', async () => {
    const fetch = vi.fn()
      .mockImplementationOnce(async () => { throw new Error('offline') })
      .mockImplementationOnce(async () => answer(200, { state: 'ok', name: 'B' }))
    vi.stubGlobal('fetch', fetch)
    const out = await indicatorTablesFetcher([INDICATOR_TABLES_URL, `${A},${B}`, 'NVDA'])
    expect(out[A]).toEqual({ state: 'refused', word: 'Refused', why: 'the server could not be reached' })
    expect(out[B]).toEqual({ state: 'ok', name: 'B' })
  })

  it('⛔ a plan refusal and a server error are each named', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer(402, {})))
    expect((await indicatorTablesFetcher([INDICATOR_TABLES_URL, A, 'NVDA']))[A].why).toBe('indicator tables are part of the paid plan')
    vi.stubGlobal('fetch', vi.fn(async () => answer(500, {})))
    expect((await indicatorTablesFetcher([INDICATOR_TABLES_URL, A, 'NVDA']))[A].why).toBe('the server answered 500')
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 200, ok: true, json: async () => { throw new Error('not json') } })))
    expect((await indicatorTablesFetcher([INDICATOR_TABLES_URL, A, 'NVDA']))[A].state).toBe('refused')
  })
})
