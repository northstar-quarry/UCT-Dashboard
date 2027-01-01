// (2026-12-29, `uct.press.vouch`, data/barStore/heldVouch.js) A SWITCH'S RECORD SAYS WHICH WITNESS SHOWED ITS HELD COPY, so that a
// measurement can count the presses each one turned (data/deviceStore/diag.js; the speed rig copies `hold` into its rows).
//   VR1 shown in the press on a witness's word: `hold` 'vouched:<who>', and `vouched` beside it
//   VR2 one that waited first and was then released by that word: behind its `prep:`
//   VR3 no witness was needed or none spoke: the record is as it was
//   VR4 a switch that was left, and a daily chart: nobody is asked
//   VR5 the witness is asked for the view on screen, and only for a word that ends a wait (`ending`)
//   VR6 its word is no pass for a copy shorter than the view: that one waits for its rows, as before (never a short first paint)
//   VR7 (2027-01-01, `uct.press.listingDay`) a short copy shown because it begins on the listing day (prefetch.byListingDay): `hold`
//       'listing-day', behind a witness's word and a `prep:`, asked for the view's own rows; not on a daily chart nor for a ticker left
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { disp: true, who: null, listed: false, prepared: 'ready', rows: 5000, whole: true }
const vouchedBy = vi.fn(() => st.who)
const byListingDay = vi.fn(() => st.listed)
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => st.disp,
  vouchedBy: (...a) => vouchedBy(...a),
  byListingDay: (...a) => byListingDay(...a),
  lakePending: () => false,
  lakeUnavailable: () => false,
  deepPending: () => false,
  holdsBars: () => false,
  devicePaints: () => false,
  viewDrawsNone: () => false,
  holdsWholeSeries: () => st.whole,
  wholeSeriesWhy: () => (st.whole ? 'yes' : 'no'),
  newestBarWhy: () => 'stale',
  heldRows: () => st.rows,
  deviceVerdict: () => ({ paints: false, reason: 'answered', held: 'server' }),
  prepareForDisplay: () => (st.prepared ? Promise.resolve().then(() => { st.disp = true; return st.prepared }) : new Promise(() => {})),
  prepareWaitOf: () => null,
  prepareSettledOf: () => null,
  deviceTrailOf: () => null,
  prepareErrorWhy: () => null,
  prepareDailyForDisplay: () => Promise.resolve('ready'),
  prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', () => ({ deviceSource: () => ({ why: async () => 'ok', packOf: () => 'main', liveTiming: async () => null, inFlight: () => 0, pendingOps: () => null }) }))

let useSymbolHandoff
async function load() {
  vi.resetModules()
  localStorage.setItem('uct.deviceStore.diag', '1')
  const diag = await import('../data/deviceStore/diag')
  diag.clearDeviceDiag()
  useSymbolHandoff = (await import('./useSymbolHandoff')).default
}
const switchTo = (tf, to, opts) => {
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf, opts), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: to }) })
  return h
}
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0) }) }
const rec = () => window.__uctDeviceDiag.log()[0]

beforeEach(() => { Object.assign(st, { disp: true, who: null, listed: false, prepared: 'ready', rows: 5000, whole: true }); vouchedBy.mockClear(); byListingDay.mockClear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.deviceStore.diag') })

describe('the switch\'s record names the witness', () => {
  it('VR1 shown in the press on its word', async () => {
    for (const who of ['device', 'server']) {
      st.who = who
      await load()
      const h = switchTo('5', 'B')
      await settle()
      expect(h.result.current).toBe('B')
      expect(rec()).toMatchObject({ sym: 'B', route: 'now', hold: `vouched:${who}`, vouched: who })
      expect(rec().prep).toBeUndefined()
      h.unmount()
    }
  })

  it('VR2 a switch that waited, then released by it: behind its prep', async () => {
    st.disp = false
    st.who = 'device'
    await load()
    switchTo('5', 'B')
    await settle()
    expect(rec()).toMatchObject({ route: 'prepare', prep: 'behind:stale', hold: 'prep:behind:stale|vouched:device', vouched: 'device' })
  })

  it('VR3 nobody\'s word was needed: as before', async () => {
    for (const [disp, was] of [[true, { route: 'now', hold: null }], [false, { route: 'prepare', hold: 'prep:behind:stale' }]]) {
      st.disp = disp
      await load()
      const h = switchTo('5', 'B')
      await settle()
      expect(rec()).toMatchObject({ ...was, vouched: null })
      h.unmount()
    }
  })

  it('VR4 a switch left before it was shown, and a daily one: nobody is asked', async () => {
    st.who = 'device'
    st.disp = false
    st.prepared = null
    await load()
    const h = switchTo('5', 'B')
    await settle()
    act(() => { h.rerender({ s: 'C' }) })
    await settle()
    expect(rec()).toMatchObject({ sym: 'B', outcome: 'left', vouched: null, hold: 'prep:behind:stale' })
    h.unmount()
    vouchedBy.mockClear()
    st.disp = true
    await load()
    switchTo('D', 'B')
    await settle()
    expect(vouchedBy).not.toHaveBeenCalled()
  })

  it('VR5 asked for the view on screen, and only for a word that ends a wait', async () => {
    await load()
    switchTo('60', 'B', { showExtended: true })
    await settle()
    expect(vouchedBy).toHaveBeenCalledWith('B', '60', expect.objectContaining({ showExtended: true, ending: true }))
  })

  it('VR6 a copy shorter than the view waits for its rows, whoever vouches', async () => {
    st.who = 'device'
    st.prepared = null
    for (const [rows, whole, now] of [[100, false, 'A'], [100, true, 'B']]) {
      Object.assign(st, { rows, whole })
      await load()
      const h = switchTo('5', 'B')
      await settle()
      expect([rows, whole, h.result.current]).toEqual([rows, whole, now])
      h.unmount()
    }
  })

  it('VR7 (red first) a copy shown because it begins on the listing day says so', async () => {
    st.listed = true
    for (const [disp, who, hold] of [[true, null, 'listing-day'], [true, 'device', 'vouched:device|listing-day'], [false, null, 'prep:behind:stale|listing-day'], [false, 'server', 'prep:behind:stale|vouched:server|listing-day']]) {
      Object.assign(st, { disp, who })
      await load()
      const h = switchTo('5', 'B')
      await settle()
      expect(rec()).toMatchObject({ sym: 'B', hold, vouched: who })
      h.unmount()
    }
    expect(byListingDay).toHaveBeenCalledWith('B', '5', expect.objectContaining({ need: 600 }))
    Object.assign(st, { disp: false, who: null, prepared: null })
    await load()
    const gone = switchTo('5', 'B')
    await settle()
    act(() => { gone.rerender({ s: 'C' }) })
    await settle()
    expect(rec(), 'a ticker left before it was shown').toMatchObject({ sym: 'B', outcome: 'left', hold: 'prep:behind:stale' })
    gone.unmount()
    byListingDay.mockClear()
    Object.assign(st, { disp: true, prepared: 'ready' })
    await load()
    switchTo('D', 'B')
    await settle()
    expect([byListingDay.mock.calls.length, rec().hold]).toEqual([0, null])
  })
})
