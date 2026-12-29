// (behind components/chart/pressSwitch `wholeCopy`, on here but for DC6)
// THE DAILY HOLD ENDS WHEN THE DEVICE'S WHOLE COPY LANDS, NOT AT ITS BOUND (2026-12-21, the regular-hours sweeps of 12-21:
// 19 of 1,351 switches, typed and clicked W / M charts, `route=daily-hold pre=paints painted=device`, each shown 90-620 ms
// after its device copy had joined; p50 493 ms). A device W / M copy is the name's whole series, shorter than the view for
// most listings (a monthly view asks 600 months), and its deep history is not due. The hold's rule for that (`whole`) was
// asked at the prepare's report and at the DAILY_HOLD_MAX_MS bound only: a copy that landed a few ms AFTER the press
// waited out the bound, though the key task shows the very same set at once when it is already held (dailyHoldWhy).
//   DW1 (red first) M, the device's 145-month copy lands 30 ms after the press, nothing more coming: shown then
//   DW2 (red first) W, and D for a young listing: the same
// Still held, as before:
//   DC1 the short device copy's deep history is still DUE: never a short page (the hang guard is the only end)
//   DC2 a short set the device rule does not paint (a saved copy, a stale one): not shown at its landing
//   DC3 a copy the chart itself refuses to paint: not shown at its landing
//   DC4 the device store off: nothing changes
//   DC6 the switch off: shown at the bound, exactly as before
//   DC7 nothing older is due but no pack named the copy whole (a failed deep read): not shown at its landing
// CONTROL: DC5 a device copy that covers the view lands at once, as it always did
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
const st = { deep: true, device: false, held: false, rows: 0, refused: false, whole: false }
const dailyMock = vi.fn(() => new Promise(() => {}))          // the prepare never reports: only the watcher or a bound ends the hold
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true,
  lakePending: () => false,
  deepPending: () => st.deep,
  holdsBars: () => st.held,
  devicePaints: () => st.device,
  deviceWhole: () => st.whole,
  dailyCopyRefused: () => st.refused,
  askForDisplay: () => new Promise(() => {}),
  prepareForDisplay: () => new Promise(() => {}),
  prepareDailyForDisplay: (...a) => dailyMock(...a),
  prefetchBarsToIDB: () => {},
  heldRows: (sym, tf, opts = {}) => (opts.answered ? 0 : st.rows),   // (no answer of this life: a local copy's rows only)
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {},
}))
const sw = { on: true }
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => sw.on }))

let useSymbolHandoff, COVER_ROWS, DAILY_HOLD_MAX_MS
async function load() {
  vi.resetModules()
  const m = await import('./useSymbolHandoff')
  useSymbolHandoff = m.default; COVER_ROWS = m.COVER_ROWS; DAILY_HOLD_MAX_MS = m.DAILY_HOLD_MAX_MS
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(st, { deep: true, device: false, held: false, rows: 0, refused: false, whole: false })
  sw.on = true
  localStorage.setItem('uct.press.wholeCopy', '1')               // read once per module life: load() starts a new one
  dailyMock.mockClear()
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('uct.press.wholeCopy') })

/** The press: nothing of B is in memory yet (its device read's answer is still on its way). */
async function press(tf) {
  await load()
  const h = renderHook(({ s }) => useSymbolHandoff(s, tf), { initialProps: { s: 'A' } })
  act(() => { h.rerender({ s: 'B' }) })
  expect(dailyMock, 'NON-VACUITY: the daily hold runs').toHaveBeenCalled()
  expect(h.result.current).toBe('A')
  return h
}
/** The device's copy lands: `rows` of them, the deep history due or not. */
const lands = (rows, { deep = false, device = true, whole = !deep } = {}) => Object.assign(st, { held: true, rows, deep, device, whole })
const after = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('the device’s whole copy, short of the view, lands during the daily hold', () => {
  for (const [name, tf, rows] of [['DW1 M, a 145-month listing', 'M', 145], ['DW2 W, a 172-week listing', 'W', 172], ['DW2 D, a 90-session listing', 'D', 90]]) {
    it(`${name}: shown when the copy lands, not at the bound`, async () => {
      const h = await press(tf)
      await after(30)
      expect(h.result.current, 'nothing held yet').toBe('A')
      lands(rows)
      expect(rows, 'NON-VACUITY: short of the view').toBeLessThan(COVER_ROWS)
      await after(30)                                             // one look of the watcher
      expect(60, 'NON-VACUITY: well before the bound').toBeLessThan(DAILY_HOLD_MAX_MS)
      expect(h.result.current).toBe('B')
    })
  }
})

describe('...and every hold that must stand still stands', () => {
  it('DC1 the short device copy’s deep history is still due: held past the bound (never a short page)', async () => {
    const h = await press('M')
    lands(145, { deep: true })
    await after(DAILY_HOLD_MAX_MS + 600)
    expect(h.result.current).toBe('A')
    st.deep = false; st.whole = true                              // a copy its pack names whole lands: that is the proof
    await after(30)
    expect(h.result.current).toBe('B')
  })

  it('DC2 a short set the device rule does not paint is not shown when it lands', async () => {
    const h = await press('M')
    lands(145, { device: false })                                 // a saved copy, or a device copy the rule refuses
    await after(DAILY_HOLD_MAX_MS - 100)
    expect(h.result.current).toBe('A')
  })

  it('DC3 a copy the chart refuses to paint is not shown when it lands', async () => {
    const h = await press('M')
    st.refused = true
    lands(145)
    await after(DAILY_HOLD_MAX_MS - 100)
    expect(h.result.current).toBe('A')
  })

  it('DC4 the device store off: the landing shows nothing early', async () => {
    sw.on = false
    const h = await press('M')
    lands(145)
    await after(DAILY_HOLD_MAX_MS - 100)
    expect(h.result.current).toBe('A')
  })

  it('DC6 the switch off: the whole copy waits for the bound, exactly as before', async () => {
    localStorage.removeItem('uct.press.wholeCopy')
    const h = await press('M')
    lands(145)
    await after(DAILY_HOLD_MAX_MS - 20)
    expect(h.result.current, 'not at its landing').toBe('A')
    await after(40)
    expect(h.result.current, 'the bound shows the very same copy').toBe('B')
  })

  it('DC7 nothing older is due, but no pack named the copy whole: not shown when it lands', async () => {
    const h = await press('M')
    lands(145, { whole: false })
    await after(DAILY_HOLD_MAX_MS - 100)
    expect(h.result.current).toBe('A')
  })

  it('DC5 CONTROL: a device copy that covers the view is shown when it lands, as before', async () => {
    const h = await press('D')
    lands(COVER_ROWS, { deep: true })
    await after(30)
    expect(h.result.current).toBe('B')
  })
})
