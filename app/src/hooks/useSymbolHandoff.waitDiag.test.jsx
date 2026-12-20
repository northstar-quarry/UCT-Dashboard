// (diagnostics, 2026-12-09: the 12-09 miss ledger) THE SWITCH'S RECORD NAMES WHAT IT WAITED ON. Two 60m switches committed
// at the hang guard (FBLLU 4016 ms, LTGR 4026 ms: HANDOFF_HANG_MS = 4000, `outcome=hang gate=route:prepare`) although the
// server had answered at +153 ms, and the record could not say which await of the prepare held them; five shown switches
// had no record at all. The record (data/deviceStore/diag.js) now carries:
//   W1 `route`, and `wait`: the await the prepare still sat on at the hang (prefetch.prepareWaitOf)
//   W2 `ops`: the worker's unanswered messages in the order sent, and `mine`, the place of this switch's own read
//   W3 a switch LEFT before it committed leaves a record too: outcome 'left', painted 'none', no worker question
//   W4 `join`: what became of the device copies offered to the chart's key (prefetch.deviceTrailOf)
//   W5 (2026-12-14) `settle`: what settled the prepare's race (prefetch.prepareSettledOf), also once the prepare reported:
//      `race:N` is the age of an await, never a request's time
//   W6 (2026-12-19) `rt`: where this chart's own device reads of the last 5 s spent their time (client.opTimes), asked for
//      this chart's symbol and timeframe; none: null
//   C1 CONTROL: a prepare that reported: `wait` null
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { HANDOFF_HANG_MS } from './handoffBudget'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { prepared: null, wait: null, trail: null, settle: null, rt: [], rtAsk: null }
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => false,
  lakePending: () => false,
  deepPending: () => false,
  holdsBars: () => false,
  devicePaints: () => false,
  deviceVerdict: () => ({ paints: false, reason: 'held:idb', held: 'idb' }),
  prepareForDisplay: () => (st.prepared ? Promise.resolve(st.prepared) : new Promise(() => {})),
  prepareWaitOf: () => st.wait,
  prepareSettledOf: () => st.settle,
  deviceTrailOf: (sym) => (sym === 'B' ? st.trail : null),
  prepareErrorWhy: () => null,
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
  heldRows: () => 0,
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))
const why = vi.fn(async () => 'missing')
const OPS = { sent: [{ op: 'read', sym: 'Q', tf: '60', ms: 3990, pos: 0 }, { op: 'read', sym: 'FBLLU', tf: '60', ms: 3950, pos: 1 }], sentN: 2, waiting: 3 }
vi.mock('../data/deviceStore/source', () => ({ deviceSource: () => ({ why: (...a) => why(...a), liveTiming: async () => null, inFlight: () => 5, pendingOps: () => OPS, opTimes: (o) => { st.rtAsk = o; return st.rt } }) }))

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

beforeEach(() => { Object.assign(st, { prepared: null, wait: null, trail: null, settle: null, rt: [], rtAsk: null }); why.mockClear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.deviceStore.diag') })

describe('the switch record names what the switch waited on', () => {
  it('W1 + W2 a hang: the route, the await the prepare sat on, and the worker queue with this read\'s place', async () => {
    st.wait = { on: 'full-ask', ms: 3851, answered: true }
    await load()
    const { result } = switchTo('60', 'FBLLU')
    await act(async () => { await vi.advanceTimersByTimeAsync(HANDOFF_HANG_MS - 50) })
    expect(result.current, 'NON-VACUITY: still waiting before the guard').toBe('A')
    expect(window.__uctDeviceDiag.log()).toHaveLength(0)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(result.current).toBe('FBLLU')
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec).toMatchObject({ sym: 'FBLLU', tf: '60', outcome: 'hang', route: 'prepare', wait: { on: 'full-ask', ms: 3851, answered: true } })
    expect(rec.ops).toMatchObject({ sentN: 2, waiting: 3, mine: 1 })
    expect(rec.ops.sent[0]).toMatchObject({ op: 'read', sym: 'Q', pos: 0 })
  })

  it('W3 a switch left before it committed: one record, outcome left, painted none, no worker question', async () => {
    st.wait = { on: 'race', ms: 40, answered: false }
    await load()
    const h = switchTo('5', 'B')
    await act(async () => { await vi.advanceTimersByTimeAsync(40) })
    act(() => { h.rerender({ s: 'C' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const log = window.__uctDeviceDiag.log()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ sym: 'B', tf: '5', outcome: 'left', painted: 'none', route: 'prepare', wait: { on: 'race' } })
    expect(log[0].ops.mine, 'B is not among the reads the worker owes').toBeNull()
    expect(why).not.toHaveBeenCalled()
  })

  it('W4 what became of the device copies offered to the chart', async () => {
    st.prepared = 'current'
    st.trail = [{ ago: 80, why: 'stamped' }]
    await load()
    switchTo('5', 'B')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(window.__uctDeviceDiag.log()[0].join).toEqual([{ ago: 80, why: 'stamped' }])
  })

  it('W5 what settled the prepare race: the kind of request and its time, also once the prepare reported', async () => {
    st.prepared = 'current'
    st.settle = { by: 'since', ms: 74, held: true }
    await load()
    switchTo('5', 'B')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(window.__uctDeviceDiag.log()[0]).toMatchObject({ outcome: 'current', wait: null, settle: { by: 'since', ms: 74, held: true } })
  })

  it('W6 where the chart own device reads spent their time; none: null', async () => {
    st.prepared = 'current'
    st.rt = [{ op: 'read', sym: 'B', tf: '5', u: 1, at: 10, q: 2, dl: 60, tot: 90 }]
    await load()
    switchTo('5', 'B')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(window.__uctDeviceDiag.log()[0].rt).toEqual(st.rt)
    expect(st.rtAsk).toMatchObject({ sym: 'B', tf: '5', max: 4 })
    expect(performance.now() - st.rtAsk.since).toBeGreaterThanOrEqual(5000)
    expect(performance.now() - st.rtAsk.since).toBeLessThan(5100)
    st.rt = []
    switchTo('5', 'C')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(window.__uctDeviceDiag.log().at(-1)).toMatchObject({ sym: 'C', rt: null })
  })

  it('C1 CONTROL: a prepare that reported: no await left (wait null), one record', async () => {
    st.prepared = 'current'
    await load()
    const { result } = switchTo('5', 'B')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(result.current).toBe('B')
    const log = window.__uctDeviceDiag.log()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ outcome: 'current', route: 'prepare', wait: null })
  })
})
