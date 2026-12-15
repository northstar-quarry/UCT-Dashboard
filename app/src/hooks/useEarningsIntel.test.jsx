import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/earningsPack', async (orig) => ({ ...(await orig()), packedEarnings: vi.fn(), earningsChangedAt: vi.fn(() => 0), onEarningsChanged: vi.fn(() => () => {}), earningsFiled: vi.fn(() => undefined) }))
import { earningsChangedAt, earningsFiled, onEarningsChanged, packedEarnings } from '../lib/earningsPack'
import useEarningsIntel, { filedQuarter, withFiled, withFiledQuarter, withFlash } from './useEarningsIntel'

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

  it('shows a filed release\'s quarter as the preliminary row', () => {
    packedEarnings.mockReturnValue({ quarters: [{ fiscal_year: 2026, fiscal_quarter: 3, report_date: '2025-12-09' }],
      estimates: [{ fiscal_year: 2027, fiscal_quarter: 3, label: 'FY2027 Q3' }], meta: { retrieved_at: 10 } })
    earningsFiled.mockReturnValue({ at: Date.parse('2026-12-15T12:01:15Z') / 1000, revenue_actual: 98.15e6,
      quarter: { fiscal_year: 2027, fiscal_quarter: 3, label: 'FY2027 Q3' } })
    const { result } = run(() => new Promise(() => {}))
    expect(result.current.data.flash).toMatchObject({ preliminary_source: 'sec', revenue_actual: 98.15e6 })
    earningsFiled.mockReturnValue(undefined)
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


// VNCE, EH, HSCS (2026-12-15): small companies never on the newswire; their release reaches the SEC's feed first.
describe('the filed release as the preliminary row', () => {
  const intel = {
    quarters: [{ fiscal_year: 2026, fiscal_quarter: 3, revenue_actual: 85e6, report_date: '2025-12-09' }],
    estimates: [{ fiscal_year: 2027, fiscal_quarter: 3, label: 'FY2027 Q3', period_end: '2026-11-01', eps_estimate: 0.35, revenue_estimate: 90.7e6 }],
  }
  const filed = { at: Date.parse('2026-12-15T12:01:15Z') / 1000, quarter: { fiscal_year: 2027, fiscal_quarter: 3, label: 'FY2027 Q3' },
    revenue_actual: 98.15e6, eps_gaap: 0.41, revenue_estimate: 90.7e6 }

  it('is the quarter the release proves: sales as filed, no EPS until the verified figures', () => {
    const q = filedQuarter(intel, filed)
    expect(q).toMatchObject({ label: 'FY2027 Q3', preliminary: true, preliminary_source: 'sec', report_date: '2026-12-15',
      revenue_actual: 98.15e6, eps_actual: null, eps_estimate: 0.35 })
    expect(q.rev_yoy_pct).toBeCloseTo(15.47, 1)
    expect(q.rev_surprise_pct).toBeCloseTo(8.21, 1)
  })

  it('stands only where nothing else does, and gives way to the newswire and the record', () => {
    expect(withFiledQuarter({ ...intel, filed }).flash.preliminary_source).toBe('sec')
    const wire = { fiscal_year: 2027, fiscal_quarter: 3, preliminary: true }
    expect(withFiledQuarter({ ...intel, filed, flash: wire }).flash).toBe(wire)
    const reported = { ...intel, filed, quarters: [{ fiscal_year: 2027, fiscal_quarter: 3 }, ...intel.quarters] }
    expect(withFiledQuarter(reported).flash).toBeUndefined()
    expect(withFiledQuarter(intel)).toBe(intel)
    expect(filedQuarter(intel, { ...filed, revenue_actual: null })).toBeNull()      // no proven sales: no row
  })
})
