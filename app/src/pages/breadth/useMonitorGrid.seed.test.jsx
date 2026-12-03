// (2026-11-30, page switches: rig 46461779439) the Monitor sheet no longer waits for /api/breadth-monitor/dates on a first
// visit: the latest window's rows (`seedRows`, the page's own `?days=N` read) are its index and its rows until the
// timeline index lands; and the first range's blocks are asked for at once (no fling debounce on open). Synthetic values.
//   S1 no /dates answer yet, no saved index: the seed's rows ARE the sheet (count, newest first), with no block read
//   S2 /dates lands: the full index; the rows already painted are the same rows (keyed by date)
//   S3 the first range of an index loads at once (not after the 90 ms settle)
//   S4 off UCT the seed (UCT's window) is never used
//   S5 (review of #3465, N1) the seed replaces a row that came only from the saved window; never one a block read
//   S6 (review of #3465, N2) the idle full pass planned on the seed's index marks no block loaded once /dates has
//      replaced it (a date /dates inserted inside the seed's range is read, never left a blank row)
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { SWRConfig } from 'swr'
import useMonitorGrid from './useMonitorGrid'

const SEED = [
  { date: '2026-11-27', breadth_score: 61 }, { date: '2026-11-28', breadth_score: 62 }, { date: '2026-11-26', breadth_score: 60 },
]
const DATES = { dates: ['2026-11-28', '2026-11-27', '2026-11-26', '2026-11-25', '2012-03-15'], min: '2012-03-15', max: '2026-11-28' }
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
const wrapper = ({ children }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
)
let urls
let datesAnswer
beforeEach(() => {
  try { localStorage.clear() } catch { /* jsdom */ }
  urls = []
  datesAnswer = new Promise(() => {})   // /dates never answers unless a test says so
  vi.stubGlobal('requestIdleCallback', () => 0)
  vi.stubGlobal('cancelIdleCallback', () => {})
  vi.stubGlobal('fetch', vi.fn((u) => {
    urls.push(String(u))
    if (String(u).includes('/dates')) return datesAnswer
    return ok({ rows: [] })
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('the Monitor sheet paints from the latest window before its index lands', () => {
  it('S1 the seed is the sheet: its dates newest first, its rows, no block read', async () => {
    const { result } = renderHook(() => useMonitorGrid({ enabled: true, liveRow: null, seedRows: SEED }), { wrapper })
    expect(result.current.count).toBe(3)
    expect(result.current.allDates).toEqual(['2026-11-28', '2026-11-27', '2026-11-26'])
    expect(result.current.getRow(0)?.breadth_score).toBe(62)
    act(() => { result.current.ensureRange(0, 2) })
    await new Promise((r) => setTimeout(r, 150))
    expect(urls.filter((u) => !u.includes('/dates')), 'a block the seed holds was read').toEqual([])
  })

  it('S2 the index lands: the full sheet, the painted rows unchanged', async () => {
    let answer
    datesAnswer = new Promise((r) => { answer = r })
    const { result } = renderHook(() => useMonitorGrid({ enabled: true, liveRow: null, seedRows: SEED }), { wrapper })
    const painted = result.current.getRow(0)
    await act(async () => { answer({ ok: true, status: 200, json: () => Promise.resolve(DATES) }) })
    await waitFor(() => expect(result.current.count).toBe(5))
    expect(result.current.getRow(0), 'the newest row was replaced').toBe(painted)
  })

  it('S3 the first range of an index is asked for at once', async () => {
    datesAnswer = ok(DATES)
    const { result } = renderHook(() => useMonitorGrid({ enabled: true, liveRow: null }), { wrapper })
    await waitFor(() => expect(result.current.count).toBe(5))
    act(() => { result.current.ensureRange(0, 4) })
    expect(urls.some((u) => u.includes('/api/breadth-monitor?days=')), 'the first range waited for the settle debounce').toBe(true)
  })

  it('S4 off UCT the seed is never used', () => {
    const { result } = renderHook(() => useMonitorGrid({ enabled: true, liveRow: null, seedRows: SEED, universe: 'sp500' }), { wrapper })
    expect(result.current.count).toBe(0)
  })

  it('S5 the seed replaces a saved-window row, never a block read', async () => {
    localStorage.setItem('uct.breadth.recent.v1', JSON.stringify([{ date: '2026-11-28', breadth_score: 11 }]))
    const { result, rerender } = renderHook((p) => useMonitorGrid({ enabled: true, liveRow: null, seedRows: p.seed }), { wrapper, initialProps: { seed: SEED } })
    expect(result.current.getRow(0)?.breadth_score, 'the saved row was kept over the server answer').toBe(62)
    // a block read is the server's answer too: a later seed does not replace it
    datesAnswer = ok(DATES)
    rerender({ seed: [{ date: '2026-11-28', breadth_score: 99 }] })
    expect(result.current.getRow(0)?.breadth_score).toBe(62)
  })

  it('S6 the idle full pass planned on the seed index marks no block loaded after /dates replaced it', async () => {
    let idleFn = null
    vi.stubGlobal('requestIdleCallback', (fn) => { idleFn = fn; return 1 })
    let fullAnswer
    let datesDone
    datesAnswer = new Promise((r) => { datesDone = r })
    vi.stubGlobal('fetch', vi.fn((u) => {
      urls.push(String(u))
      if (String(u).includes('/dates')) return datesAnswer
      if (String(u).includes('days=8000')) return new Promise((r) => { fullAnswer = r })
      return ok({ rows: [] })
    }))
    const { result } = renderHook(() => useMonitorGrid({ enabled: true, liveRow: null, seedRows: SEED }), { wrapper })
    expect(result.current.count).toBe(3)
    await act(async () => { idleFn && idleFn() })          // the full pass starts on the seed's index
    // /dates lands with a date INSIDE the seed's range the seed never had
    const withInsert = { dates: ['2026-11-28', '2026-11-27', '2026-11-26-x', '2026-11-26'], min: '2026-11-26', max: '2026-11-28' }
    await act(async () => { datesDone({ ok: true, status: 200, json: () => Promise.resolve(withInsert) }) })
    await waitFor(() => expect(result.current.count).toBe(4))
    // the full read answers with the seed's dates only
    await act(async () => { fullAnswer({ ok: true, status: 200, json: () => Promise.resolve({ rows: SEED }) }) })
    urls.length = 0
    act(() => { result.current.ensureRange(0, 3) })
    await new Promise((r) => setTimeout(r, 150))
    expect(urls.some((u) => u.includes('/api/breadth-monitor?days=')), 'the block with the inserted date was marked loaded (a blank row)').toBe(true)
  })
})
