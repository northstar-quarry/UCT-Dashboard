// (diagnostics, 2026-12-19: the 12-18 market-hours sweep) EVERY INTRADAY PREPARE NAMES WHY IT WAS ONE. 47 slow switches whose
// device copy painted (`pre=paints`) went down the 'prepare' route, and their record could not say which rule sent them
// there: `hold` was written for a hang alone. The record (data/deviceStore/diag.js) now carries, for every prepare:
//   P1 'short': the rows the view draws short of its need, and what the whole-series proof said (prefetch.wholeSeriesWhy)
//   P2 'behind': the copy refused by the clock, and the rule that refused it (prefetch.newestBarWhy)
//   P3 'empty': no row counted, the lake's depth due and the device's copy not painting
//   P4 a hang keeps its own `hold` (the sweep's hang tally reads it); `prep` rides beside it
//   P5 a switch LEFT before it committed carries it too
//   C1 CONTROL: a key that paints whole now takes 'now': no `prep`, `hold` null
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HANDOFF_HANG_MS } from './handoffBudget'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { disp: true, rows: 11, whole: false, lake: false, why: 'gap', prepared: 'nodata' }
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => st.disp,
  lakePending: () => st.lake,
  lakeUnavailable: () => false,
  deepPending: () => false,
  holdsBars: () => false,
  devicePaints: () => false,
  viewDrawsNone: () => false,
  holdsWholeSeries: () => st.whole,
  wholeSeriesWhy: () => (st.whole ? 'yes' : 'no(from=-,first=1796139000,src=device,rth=0)'),
  newestBarWhy: () => st.why,
  heldRows: () => st.rows,
  deviceVerdict: () => ({ paints: true, reason: 'paints', held: 'device' }),
  prepareForDisplay: () => (st.prepared ? Promise.resolve(st.prepared) : new Promise(() => {})),
  prepareWaitOf: () => null,
  prepareSettledOf: () => null,
  deviceTrailOf: () => null,
  prepareErrorWhy: () => null,
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', () => ({ deviceSource: () => ({ why: async () => 'ext:ok', packOf: () => 'ext', liveTiming: async () => null, inFlight: () => 0, pendingOps: () => null }) }))

let useSymbolHandoff
async function load() {
  vi.resetModules()
  localStorage.setItem('uct.deviceStore.diag', '1')
  const diag = await import('../data/deviceStore/diag')
  diag.clearDeviceDiag()
  useSymbolHandoff = (await import('./useSymbolHandoff')).default
}
const switchTo = (tf, to) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: to }) })
  return h
}
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }

beforeEach(() => { Object.assign(st, { disp: true, rows: 11, whole: false, lake: false, why: 'gap', prepared: 'nodata' }); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.deviceStore.diag') })

describe('every intraday prepare names why it was one', () => {
  it('P1 short of the view, and what the whole-series proof said', async () => {
    await load()
    const { result } = switchTo('60', 'JACS')
    await settle()
    expect(result.current).toBe('JACS')
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec).toMatchObject({ sym: 'JACS', route: 'prepare', outcome: 'nodata' })
    expect(rec.prep).toMatch(/^short:11\/\d+:whole=no\(from=-,first=1796139000,src=device,rth=0\)$/)
    expect(rec.hold).toBe(`prep:${rec.prep}`)
  })

  it('P2 behind the clock: the rule that refused it', async () => {
    st.disp = false
    st.why = 'no-proof'
    await load()
    switchTo('5', 'B')
    await settle()
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec).toMatchObject({ route: 'prepare', prep: 'behind:no-proof', hold: 'prep:behind:no-proof' })
  })

  it('P3 nothing counted, the lake due and the device copy not painting', async () => {
    st.rows = 0
    st.lake = true
    await load()
    switchTo('5', 'B')
    await settle()
    expect(window.__uctDeviceDiag.log()[0]).toMatchObject({ route: 'prepare', prep: 'empty', hold: 'prep:empty' })
  })

  it('P4 a hang keeps its own hold; prep rides beside it', async () => {
    st.prepared = null   // (the prepare never reports: the hang guard commits)
    await load()
    const { result } = switchTo('60', 'B')
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS + 50) })
    expect(result.current).toBe('B')
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec.outcome).toBe('hang')
    expect(rec.hold).toBe('unreported')
    expect(rec.prep).toMatch(/^short:11\//)
  })

  it('P5 a switch left before it committed carries it too', async () => {
    st.prepared = null
    await load()
    const h = switchTo('5', 'B')
    await settle()
    act(() => { h.rerender({ s: 'C' }) })
    await settle()
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec).toMatchObject({ sym: 'B', outcome: 'left', route: 'prepare' })
    expect(rec.prep).toMatch(/^short:11\//)
    expect(rec.hold).toBe(`prep:${rec.prep}`)
  })

  it('C1 CONTROL: a key that paints whole now (its whole series proved) takes now: no prep, hold null', async () => {
    st.whole = true
    await load()
    const { result } = switchTo('60', 'B')
    await settle()
    expect(result.current).toBe('B')
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec.route).toBe('now')
    expect(rec.prep).toBeUndefined()
    expect(rec.hold).toBeNull()
  })
})
