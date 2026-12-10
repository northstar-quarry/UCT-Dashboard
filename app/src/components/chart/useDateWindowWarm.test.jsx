// (review of #2947, H2) at a date on intraday the next rows' WINDOWS are warmed (components/chart/useDateWindowWarm.js)
//   D1 15m at 1/3/2006: the rows the list names next, the window ending at the date; again when the list republishes
//   D2 nothing at the present, on D, or for another centre's publish
//   D3 (2026-12-09, GO TO A DATE) AFTER THE PAINT: the date's commit (made in the Enter's key handler) asks nothing in its
//      own task; the asks follow the frame (utils/afterPaint), a publish meanwhile joins the one waiting, an unmount drops it
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const warmed = vi.hoisted(() => [])
vi.mock('../../data/barStore/prefetch', () => ({ prefetchViewWindow: (...a) => { warmed.push(a) } }))

const { useDateWindowWarm } = await import('./useDateWindowWarm')
const nf = await import('./neighborFrames')
const { viewWindowOfDate } = await import('./viewWindow')

beforeEach(() => { warmed.length = 0; nf.__setNeighborFramesForTests(true); nf.__resetScanForTests(); vi.useFakeTimers() })
afterEach(() => { nf.__setNeighborFramesForTests(null); vi.useRealTimers() })
const paint = () => act(() => { vi.advanceTimersByTime(300) })   // the frame, then afterPaint's task (its backstop is 250 ms)

describe('useDateWindowWarm', () => {
  it('D1 at a date on 15m: the next rows, the window ending at the date; again when the list republishes', () => {
    nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], ['ZZZ'])
    renderHook(() => useDateWindowWarm({ sym: 'AAA', tf: '15', day: '2006-01-03', showExtendedRef: { current: false } }))
    paint()
    const w = viewWindowOfDate('2006-01-03', '15')
    expect(warmed).toEqual([[['BBB', 'ZZZ', 'CCC'], '15', w, { showExtended: false }]])
    act(() => { nf.publishScanNeighbors('AAA', ['DDD'], []) })
    paint()
    expect(warmed.at(-1)[0]).toEqual(['DDD'])
    act(() => { nf.publishScanNeighbors('QQQ', ['EEE'], []) })   // another centre: nothing
    paint()
    expect(warmed).toHaveLength(2)
  })
  it('D3 after the paint: nothing in the commit\'s own task; a publish meanwhile joins the one ask; an unmount drops it', () => {
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    const h = renderHook(() => useDateWindowWarm({ sym: 'AAA', tf: '15', day: '2006-01-03', showExtendedRef: { current: false } }))
    expect(warmed, 'the date\'s commit asked in its own task (the Enter\'s)').toHaveLength(0)
    act(() => { nf.publishScanNeighbors('AAA', ['CCC'], []) })
    expect(warmed).toHaveLength(0)
    paint()
    expect(warmed, 'one ask after the paint, with the neighbours of then').toEqual([[['CCC'], '15', viewWindowOfDate('2006-01-03', '15'), { showExtended: false }]])
    act(() => { nf.publishScanNeighbors('AAA', ['DDD'], []) })
    h.unmount()
    paint()
    expect(warmed, 'an unmounted chart asks nothing').toHaveLength(1)
  })
  it('D2 nothing at the present or on D', () => {
    nf.publishScanNeighbors('AAA', ['BBB'], [])
    renderHook(() => useDateWindowWarm({ sym: 'AAA', tf: '15', day: null }))
    renderHook(() => useDateWindowWarm({ sym: 'AAA', tf: 'D', day: '2006-01-03' }))
    paint()
    expect(warmed).toHaveLength(0)
  })
})
