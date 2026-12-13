import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/earningsPack', async (orig) => ({ ...(await orig()), packedEarnings: vi.fn(), earningsChangedAt: vi.fn(() => 0), onEarningsChanged: vi.fn(() => () => {}) }))
import { earningsChangedAt, onEarningsChanged, packedEarnings } from '../lib/earningsPack'
import useEarningsIntel, { withFiled, withFlash } from './useEarningsIntel'

const rec = (n, at) => ({ quarters: [{ eps_actual: n }], meta: { retrieved_at: at } })
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>
const run = (fetcher) => renderHook(() => useEarningsIntel('AAA', { fetcher }), { wrapper })

describe('useEarningsIntel', () => {
  beforeEach(() => packedEarnings.mockReset())

  it('has the held record on the FIRST render, with no loading state', () => {
    packedEarnings.mockReturnValue(rec(1, 10))
    const seen = []
    renderHook(() => { const r = useEarningsIntel('AAA', { fetcher: () => new Promise(() => {}) }); seen.push(r); return r }, { wrapper })
    expect(seen[0].data.quarters[0].eps_actual).toBe(1)
    expect(seen.every(r => !r.isLoading)).toBe(true)
  })

  it('moves to a newer server answer', async () => {
    packedEarnings.mockReturnValue(rec(1, 10))
    const { result } = run(async () => rec(2, 20))
    await waitFor(() => expect(result.current.data.quarters[0].eps_actual).toBe(2))
  })

  it.each([
    ['an older answer', async () => rec(0, 5)],
    ['a half-built answer', async () => ({ quarters: [], meta: { retrieved_at: 99 } })],
    ['a failed read', async () => { throw new Error('502') }],
  ])('%s never replaces what is on screen', async (_, fetcher) => {
    packedEarnings.mockReturnValue(rec(1, 10))
    const f = vi.fn(fetcher)
    const { result } = run(f)
    await waitFor(() => expect(f).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 30))
    expect(result.current.data.quarters[0].eps_actual).toBe(1)
  })

  it('with nothing held, loads and fails exactly as before', async () => {
    packedEarnings.mockReturnValue(undefined)
    const { result } = run(async () => { throw new Error('502') })
    expect(result.current.isLoading).toBe(true)
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.data).toBeUndefined()
  })

  it('asks again, once, when the company on screen reports', async () => {
    packedEarnings.mockReturnValue(undefined)
    const heard = new Set()
    const fire = () => heard.forEach(fn => fn())
    onEarningsChanged.mockImplementation(fn => { heard.add(fn); return () => {} })
    earningsChangedAt.mockReturnValue(0)
    let n = 0
    const f = vi.fn(async () => rec(++n, 10))            // the server keeps answering with the old build
    const { result } = run(f)
    await waitFor(() => expect(result.current.data?.quarters[0].eps_actual).toBe(1))
    earningsChangedAt.mockReturnValue(50)
    act(() => fire())
    await waitFor(() => expect(result.current.data.quarters[0].eps_actual).toBe(2))
    await new Promise(r => setTimeout(r, 60))
    expect(f).toHaveBeenCalledTimes(2)                   // never a loop
    earningsChangedAt.mockReturnValue(0)
  })

  it('a report already in the record on screen is not asked for again', async () => {
    packedEarnings.mockReturnValue(undefined)
    earningsChangedAt.mockReturnValue(5)
    const f = vi.fn(async () => rec(1, 10))
    run(f)
    await waitFor(() => expect(f).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 60))
    expect(f).toHaveBeenCalledTimes(1)
    earningsChangedAt.mockReturnValue(0)
  })
})

describe('withFlash', () => {
  const intel = { quarters: [{ fiscal_year: 2026, fiscal_quarter: 3 }] }
  it('stands beside the record until the record has that quarter', () => {
    const flash = { fiscal_year: 2026, fiscal_quarter: 4 }
    expect(withFlash(intel, flash)).toEqual({ ...intel, flash })
    expect(withFlash(intel, { fiscal_year: 2026, fiscal_quarter: 3 })).toBe(intel)
    expect(withFlash(intel, undefined)).toBe(intel)
    expect(withFlash(undefined, flash)).toBeUndefined()
  })
})

describe('withFiled', () => {
  const at = Date.parse('2026-12-11T21:36:26Z') / 1000          // 4:36 PM ET, Dec 11
  const filed = { at, url: 'https://www.sec.gov/x/ex99-1.htm' }
  it('says the company has reported until the record shows a quarter reported around the filing', () => {
    const before = { quarters: [{ report_date: '2026-09-10' }] }
    expect(withFiled(before, filed)).toEqual({ ...before, filed })
    expect(withFiled({ quarters: [{ report_date: '2026-12-11' }] }, filed).filed).toBeUndefined()
    expect(withFiled({ quarters: [{ report_date: '2026-12-08' }] }, filed).filed).toBeUndefined()   // dated the day before the filing
    expect(withFiled({ quarters: [{ report_date: '2026-12-01' }] }, filed).filed).toEqual(filed)
    expect(withFiled({ quarters: [{ report_date: null }] }, filed).filed).toEqual(filed)
    expect(withFiled(before, undefined)).toBe(before)
    expect(withFiled(undefined, filed)).toBeUndefined()
  })
})
