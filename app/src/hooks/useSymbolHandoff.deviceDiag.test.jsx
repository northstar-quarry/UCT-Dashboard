// DIAGNOSTICS (device store on): one record per switch, at its commit, of what the first frame is built
// from and, when it is not the device copy, which rule refused it (data/deviceStore/diag.js). Off, nothing
// is recorded and nothing is exposed.
// L2 (review of #2537): ONLY FOR A TESTER, never for every member the store is on for. A record asks the worker for
// a full engine lookup per switch the device did not paint (deviceWhy), so they run when the debug key
// 'uct.deviceStore.diag' is '1', or when the member switched the store on BY HAND ('uct.deviceStore' = '1': the
// proofs' setup) and the debug key does not say '0'. A member on the default (no key) gets neither the records nor
// window.__uctDeviceDiag. The tests above the L2 block run as a tester (load() sets the debug key).
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const quietSeen = vi.fn(() => null)
const st = { displayable: true, lake: false, deep: false, device: true, held: true, verdict: null, prepared: null, errWhy: null }
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => st.displayable,
  lakePending: () => st.lake,
  deepPending: () => st.deep,
  holdsBars: () => st.held,
  devicePaints: () => st.device,
  deviceVerdict: () => st.verdict,
  prepareForDisplay: () => (st.prepared ? Promise.resolve(st.prepared) : new Promise(() => {})),
  prepareErrorWhy: () => st.errWhy,
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
  newestBarWhy: () => (st.newestWhy === 'none' ? null : st.newestWhy ?? 'no-proof'),   // ('none': no refusal, null)
  heldRows: () => st.rows ?? 0,   // rows unknown here: the cover rule (COVER_ROWS) is useSymbolHandoff.coverRows.test.jsx's
  quietSeen: (...x) => quietSeen(...x),   // (2026-12-29) what the quiet-daily rule says of a press (barStore/quietDaily.js)
  extBandCutOf: () => st.extCut ?? 0,   // (2026-12-26) the rows the extended-hours band cut took (reducer `extCut`)
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
const sw = { on: true }
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => sw.on }))
const why = vi.fn(async () => 'split')
const liveTiming = vi.fn(async () => null)
vi.mock('../data/deviceStore/source', () => ({ deviceSource: () => ({ why: (...a) => why(...a), liveTiming: (...a) => liveTiming(...a) }) }))

let useSymbolHandoff
let diag
const DIAG_KEY = 'uct.deviceStore.diag'
const STORE_KEY = 'uct.deviceStore'
/** A new page load; `tester` (the default): the debug key says '1'. */
async function load({ tester = true } = {}) {
  vi.resetModules()
  delete window.__uctDeviceDiag
  if (tester) localStorage.setItem(DIAG_KEY, '1')
  diag = await import('../data/deviceStore/diag')
  diag.clearDeviceDiag()
  useSymbolHandoff = (await import('./useSymbolHandoff')).default
}
const switchTo = (tf, to = 'B') => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: to }) })
  return h
}

beforeEach(() => {
  Object.assign(st, { displayable: true, lake: false, deep: false, device: true, held: true, verdict: { paints: true, reason: 'paints', held: 'device' }, prepared: null, errWhy: null, rows: 0, extCut: 0 })
  sw.on = true
  quietSeen.mockReset(); quietSeen.mockImplementation(() => null)
  why.mockClear()
  liveTiming.mockReset()
  liveTiming.mockImplementation(async () => null)
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem(DIAG_KEY); localStorage.removeItem(STORE_KEY) })

describe('the switch records whether the device painted it', () => {
  it("(2026-12-29) `quiet`: the quiet-daily rule on a D / W / M press, taken once; never for an intraday press or off a tester's page", async () => {
    const q = { word: '2026-12-29', byTwo: true, wrong: null }
    quietSeen.mockImplementation(() => q)
    await load()
    switchTo('D')
    expect(window.__uctDeviceDiag.log().at(-1).quiet, 'the same object: its answer is written into the record later').toBe(q)
    expect(quietSeen.mock.calls).toEqual([['B', 'D']])
    quietSeen.mockClear()
    switchTo('5')
    expect(window.__uctDeviceDiag.log().at(-1).quiet).toBe(null)
    expect(quietSeen).not.toHaveBeenCalled()
    localStorage.removeItem(DIAG_KEY)
    await load({ tester: false })
    switchTo('D')
    expect(quietSeen, "a member's page asked for the record").not.toHaveBeenCalled()
    // ...nor by a press that waits, which looks at the rule on every poll (seePre): asked on a tester's page, never on a member's
    Object.assign(st, { deep: true, device: false, verdict: { paints: false, reason: 'status:provisional', held: 'device' } })
    vi.useFakeTimers()
    const waits = async () => {
      const h = switchTo('D')
      await act(async () => { await vi.advanceTimersByTimeAsync(60) })
      expect(h.result.current, 'NON-VACUITY: the press waits').toBe('A')
      h.unmount()
    }
    await waits()
    expect(quietSeen, "a member's waiting press asked for the record").not.toHaveBeenCalled()
    await load()
    await waits()
    expect(quietSeen.mock.calls[0], "CONTROL: a tester's waiting press asks").toEqual(['B', 'D'])
  })
  it('(2026-12-09) a shown switch records `shown` beside `at`: when it was shown, never before its commit', async () => {
    await load()
    const { result } = switchTo('5')
    expect(result.current).toBe('B')
    const [r] = window.__uctDeviceDiag.log()
    expect(typeof r.shown, 'no shown time on a shown switch').toBe('number')
    expect(r.shown).toBeGreaterThanOrEqual(r.at)
  })
  it("(2026-12-09) a commit forced before its own 4 s by a run of unshown rows is a 'chain'; its own 4 s is a 'hang'", async () => {
    vi.useFakeTimers()
    Object.assign(st, { displayable: false, device: false, verdict: { paints: false, reason: 'held:none', held: 'none' } })
    await load()
    const h = renderHook(({ s }) => useSymbolHandoff(s, '5'), { initialProps: { s: 'A' } })
    act(() => { h.rerender({ s: 'B' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(3500) })
    act(() => { h.rerender({ s: 'C' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(800) })   // the run is 4.3 s old, C 0.8 s
    expect(h.result.current, 'C was forced younger than CHAIN_MIN_OWN_MS').toBe('A')
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(h.result.current).toBe('C')
    const { forcedCommitUntil } = await import('./forcedCommit')   // (this load's own copy: load() resets the modules)
    // (hooks/forcedCommit) the chart is told its one clock: 4 s after C was asked (1.1 s ago)
    expect(Math.round((forcedCommitUntil('C', '5') - Date.now()) / 100)).toBe(29)
    const forced = window.__uctDeviceDiag.log().filter((r) => r.sym === 'C')
    expect(forced.map((r) => r.outcome)).toEqual(['chain'])
    act(() => { h.rerender({ s: 'D' }) })                               // a run that was shown: D's own guard
    await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
    expect(h.result.current).toBe('D')
    expect(window.__uctDeviceDiag.log().filter((r) => r.sym === 'D').map((r) => r.outcome)).toEqual(['hang'])
    expect(forcedCommitUntil('D', '5'), "a 'hang' still had time left to wait").toBeLessThanOrEqual(Date.now())
    // a switch shown at once after it is its OWN: never recorded as the last one's 'hang', never marked forced
    Object.assign(st, { displayable: true, device: true, verdict: { paints: true, reason: 'paints', held: 'device' } })
    act(() => { h.rerender({ s: 'E' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(h.result.current).toBe('E')
    expect(window.__uctDeviceDiag.log().filter((r) => r.sym === 'E').map((r) => r.outcome), 'the last switch\'s outcome').toEqual([null])
    expect(forcedCommitUntil('E', '5')).toBeNull()
  })
  it('(2026-12-10) a hang says what kept its rows off the screen: `hold`', async () => {
    vi.useFakeTimers()
    const hung = async (over) => {
      Object.assign(st, { displayable: false, device: false, verdict: { paints: false, reason: 'held:rest', held: 'rest' }, prepared: 'authoritative', rows: 1005, newestWhy: undefined, extCut: 0, ...over })
      await load()
      switchTo('5')
      await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
      return window.__uctDeviceDiag.log().map((r) => [r.outcome, r.hold])
    }
    expect(await hung({})).toEqual([['hang', 'behind:no-proof']])
    expect(await hung({ rows: 468 })).toEqual([['hang', 'short:468/600']])
    // (2026-12-26, review of #6538 F6) a short hold on a key the extended-hours band cut shortened names the cut
    expect(await hung({ rows: 468, extCut: 546 })).toEqual([['hang', 'short:468/600:ext-band=546']])
    // (2026-12-14) a reported short copy of this page's answer is shown at REPORTED_HOLD_MAX_MS, and the record says so
    expect(await hung({ rows: 468, newestWhy: 'none' })).toEqual([['authoritative', 'released:short:468/600']])
    expect(await hung({ prepared: null })).toEqual([['hang', 'unreported']])
    expect(await hung({ displayable: true, verdict: { paints: true, reason: 'paints', held: 'device' } }), 'CONTROL: a switch that was not forced').toEqual([[null, null]])
  })
  it('a device-painted switch: one record, painted device, no worker question', async () => {
    await load()
    const { result } = switchTo('5')
    expect(result.current).toBe('B')
    const log = window.__uctDeviceDiag.log()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ sym: 'B', tf: '5', painted: 'device', reason: 'paints', why: null })
    expect(typeof log[0].at).toBe('number')
    expect(why).not.toHaveBeenCalled()
  })

  it('(2026-12-08) every record carries the live overlay lag at its commit: wall s since its through; null without one', async () => {
    const through = Math.floor(Date.now() / 1000) - 95
    liveTiming.mockImplementation(async () => ({ through, day: '2026-12-08' }))
    await load()
    switchTo('5')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec.lag).toBeGreaterThanOrEqual(95)
    expect(rec.lag).toBeLessThanOrEqual(97)
    expect(liveTiming).toHaveBeenCalled()
    // the overlay holds no minute yet: null
    liveTiming.mockImplementation(async () => ({ through: null }))
    await load()
    switchTo('5')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(window.__uctDeviceDiag.log()[0].lag).toBeNull()
    // ...and the feed's own timing is one read on the same object
    liveTiming.mockImplementation(async () => ({ gate: { startedBy: 'page-open' } }))
    expect(await window.__uctDeviceDiag.liveTiming()).toEqual({ gate: { startedBy: 'page-open' } })
  })

  it('a switch the device did not paint: the refusing rule, then the worker\'s rule', async () => {
    st.verdict = { paints: false, reason: 'held:idb', held: 'idb' }
    st.device = false
    await load()
    switchTo('60')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec).toMatchObject({ sym: 'B', tf: '60', painted: 'idb', reason: 'held:idb', why: 'split' })
    expect(why).toHaveBeenCalledWith('B', '60')
  })

  // (2026-12-13, the extended-hours night sweep: 1,381 extended charts no extended-hours pack held were recorded with the
  // regular-hours x pack's rule, 'ext:seed-only:no-day') the worker's rule is asked of the slot the read used
  it('an extended chart\'s rule is asked of the extended-hours slot its read used; a regular one\'s as before', async () => {
    st.verdict = { paints: false, reason: 'held:rest', held: 'rest' }
    st.device = false
    localStorage.setItem('uct.deviceStore.eth', '1')
    const asked = async (tf, showExtended, account) => {
      await load()
      if (account) (await import('../data/deviceStore/extHours')).setAccountHours(true)
      why.mockClear()
      const h = renderHook(({ s }) => useSymbolHandoff(s, tf, { showExtended }), { initialProps: { s: 'A' } })
      act(() => { h.rerender({ s: 'B' }) })
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      return why.mock.calls.at(-1)
    }
    try {
      for (const [tf, showExtended, slot] of [['60', true, 'e60'], ['5', true, 'e5'], ['5', false, '5'], ['60', false, '60']]) {
        expect([tf, showExtended, await asked(tf, showExtended, true)]).toEqual([tf, showExtended, ['B', slot]])
      }
      // the packs not wanted on this device (the account's hours off): the regular-hours slot, as before
      expect(await asked('60', true, false)).toEqual(['B', '60'])
    } finally { localStorage.removeItem('uct.deviceStore.eth') }
  })

  // (2026-12-08, production A/B B2/A3: 22 records said only `outcome=error` while every bars read answered 200) an 'error'
  // the prepare reported names its reason (prefetch.prepareErrorWhy): `error:<reason>`; any other outcome is recorded as is
  it('a prepare that reported error: the record names its reason (error:<reason>)', async () => {
    Object.assign(st, { displayable: false, device: false, held: false, verdict: { paints: false, reason: 'held:idb', held: 'idb' } })
    st.prepared = 'error'
    st.errWhy = 'no-answer:refused:gen'
    await load()
    const { result } = switchTo('5')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(result.current).toBe('B')
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec).toMatchObject({ sym: 'B', tf: '5', outcome: 'error:no-answer:refused:gen' })
  })

  it('...no reason known: error:unknown; a painting outcome is recorded unchanged', async () => {
    Object.assign(st, { displayable: false, device: false, held: false, verdict: { paints: false, reason: 'held:idb', held: 'idb' } })
    st.prepared = 'error'
    await load()
    switchTo('5')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(window.__uctDeviceDiag.log()[0].outcome).toBe('error:unknown')
    st.prepared = 'nodata'
    st.errWhy = 'never-read'
    await load()
    switchTo('5')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(window.__uctDeviceDiag.log()[0].outcome).toBe('nodata')
  })

  it('D: the device poll lands the switch: still ONE record', async () => {
    st.deep = true
    vi.useFakeTimers()
    await load()
    const { result } = switchTo('D')
    await act(async () => { await vi.advanceTimersByTimeAsync(60) })
    expect(result.current).toBe('B')
    expect(window.__uctDeviceDiag.log()).toHaveLength(1)
  })

  it('a switch that WAITED keeps what the device rule answered before the server did (pre)', async () => {
    // D, its deep history due, the device not painting: the daily hold waits. At the commit the server's answer
    // holds the key, so the commit's own verdict can only say 'held:rest'; `pre` is the rule that refused the
    // device copy while the switch was still waiting.
    st.deep = true
    st.device = false
    st.verdict = { paints: false, reason: 'held:idb', held: 'idb' }
    vi.useFakeTimers()
    await load()
    const { result } = switchTo('D')
    await act(async () => { await vi.advanceTimersByTimeAsync(60) })
    expect(result.current).toBe('A')                                       // still holding the previous chart
    st.verdict = { paints: false, reason: 'held:rest', held: 'rest' }      // the server's answer took the key
    await act(async () => { await vi.advanceTimersByTimeAsync(500) })      // past DAILY_HOLD_MAX_MS: the hold lets go
    expect(result.current).toBe('B')
    const [rec] = window.__uctDeviceDiag.log()
    expect(rec).toMatchObject({ sym: 'B', tf: 'D', painted: 'rest', reason: 'held:rest', pre: 'held:idb' })
  })

  it('switch off: nothing is recorded and nothing is exposed', async () => {
    sw.on = false
    await load()
    switchTo('5')
    expect(window.__uctDeviceDiag).toBeUndefined()
    expect(diag.deviceDiagLog()).toEqual([])
  })

  it('a diagnostics failure never costs the switch', async () => {
    st.verdict = null                          // deviceVerdict answers nothing usable: the record throws
    await load()
    const { result } = switchTo('5')
    expect(result.current).toBe('B')
  })
  // L2: the store on for EVERY desktop member must not cost each of them a worker lookup per switch
  it('L2 a member on the default (no key): no record, no worker question, nothing exposed', async () => {
    st.verdict = { paints: false, reason: 'held:idb', held: 'idb' }
    st.device = false
    await load({ tester: false })
    switchTo('60')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(why).not.toHaveBeenCalled()
    expect(window.__uctDeviceDiag).toBeUndefined()
    expect(diag.deviceDiagLog()).toEqual([])
  })

  it("L2 a tester who switched the store on by hand ('1') gets them; the debug key's '0' silences them", async () => {
    st.verdict = { paints: false, reason: 'held:idb', held: 'idb' }
    st.device = false
    localStorage.setItem(STORE_KEY, '1')
    await load({ tester: false })
    const first = switchTo('60')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(why).toHaveBeenCalledWith('B', '60')
    expect(window.__uctDeviceDiag.log()).toHaveLength(1)
    first.unmount()
    why.mockClear()
    localStorage.setItem(DIAG_KEY, '0')
    await load({ tester: false })
    switchTo('60')
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(why).not.toHaveBeenCalled()
    expect(window.__uctDeviceDiag).toBeUndefined()
  })
})
