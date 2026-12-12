// (2026-12-11) A TIMEFRAME PRESS LEAVES ITS OWN DEVICE-DIAG RECORD (useBarSnapshotBars `_pressDiag`, deviceStore/diag.js). The
// market-hours sweep's late grid presses (10 of them, 124-290 ms) carried no record of what held them: the symbol switch
// writes one at its commit (useSymbolHandoff noteDeviceSwitch), a press never went through it. Through the real hook over a
// real store (createBarStore with a fake device source and a server that answers when told to), mid-session:
//   TPD1 a press onto a fresh device copy, painted in the press's own render: route 'tf-press', painted 'device', hold null
//   TPD2 a press onto a device copy the rule refuses (its bucket rolled): the record names the hold that kept the previous
//        timeframe on screen and the device rule's verdict before the answer, then what the first frame was built from
//   TPD3 with the debug key off (a member's page), no record is written
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { keyOf } from '../../data/barStore/types'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { deviceDiagLog, clearDeviceDiag, DEVICE_DIAG_KEY } from '../../data/deviceStore/diag'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars, __resetTfPressDiagForTests } = await import('./useBarSnapshotBars')

const SYM = 'NEWB'
const DAY = 86400
const et = (hh, mm, ss = 0) => Date.UTC(2026, 10, 18, hh + 5, mm, ss) / 1000   // Wed 2026-11-18 (EST)
const px = (t) => { const i = (t / 60) % 31; const o = 50 + i / 8; return { o, h: o + 0.4, l: o - 0.4, c: o + 0.1, v: 100 + i } }
function rows(tf, from, upto) {
  const out = []
  for (let t = from; t + tf * 60 <= upto; t += tf * 60) out.push({ t, ...px(t) })
  return out
}
const yday = (tf) => rows(tf, et(9, 30) - DAY, et(16, 0) - DAY)
const prior = (tf, n) => { const out = []; for (let k = n; k >= 1; k--) out.push(...rows(tf, et(9, 30) - k * DAY, et(16, 0) - k * DAY)); return out }
const NO_IO = {
  memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null,
  memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
}
function answerFor(tf) {
  const now = Math.floor(Date.now() / 1000)
  const cur = Math.floor((now - et(9, 30)) / (tf * 60)) * tf * 60 + et(9, 30)
  const closed = [...yday(tf), { t: et(9, 0), ...px(et(9, 0)) }, ...rows(tf, et(9, 30), cur)]
  return {
    ticker: SYM, tf: String(tf), bars: closed, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: `b1:${SYM}:${tf}:eth-clock`,
    series_rev: now, history_rev: 1, verified_through: now - 2, complete_through: cur, tail_status: 'verified',
    developing: { t: cur, ...px(cur), rev: now },
  }
}
function world(byTf) {
  const pending = []
  const request = vi.fn((url) => new Promise((resolve) => pending.push({ url, resolve })))
  const hit = (t) => { const c = byTf[t]; return c ? { rows: c.rows, through: c.through, savedAt: c.through * 1000, formingT: c.formingT ?? null } : null }
  const device = { peek: vi.fn((s, t) => (s === SYM ? hit(t) : null)), read: vi.fn(async (s, t) => (s === SYM ? hit(t) : null)) }
  const store = createBarStore({
    request, device, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  const answerAll = () => { for (const r of pending.splice(0)) r.resolve(answerFor(Number(/[?&]tf=(\w+)/.exec(r.url)?.[1]))) }
  return { store, answerAll }
}
function params(over) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: SYM, resolvedTf: '5', _barsTf: '5', _econId: null, showExtended: false, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    activeTfRef: ref('5'), _onScreenSrcRef: ref(), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
    ...over,
  }
}
async function settle(h, p) { await act(async () => { await vi.advanceTimersByTimeAsync(5) }); h.rerender(p) }
async function answered(w, h, p) {
  await act(async () => { w.answerAll(); await vi.advanceTimersByTimeAsync(50) })
  h.rerender(p)
}
const K = (tf) => keyOf({ sym: SYM, tf: String(tf) })
/** 15m on screen and answered; the 5m device copy joined (a warm's read); then the member presses 5m. */
async function pressTo5(w) {
  let p = params({ resolvedTf: '15', _barsTf: '15', activeTfRef: { current: '15' } })
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  await settle(h, p)
  await answered(w, h, p)
  const on15 = h.result.current.bars
  expect(on15?.length).toBeGreaterThan(0)
  p._onScreenSrcRef.current = { sym: SYM, tf: '15', ext: false, bars: on15 }
  p._shownTfRef = { current: { sym: SYM, tf: '15' } }
  await act(async () => { w.store.persist.hydrate(K(5), { urgent: true }).catch(() => {}); await vi.advanceTimersByTimeAsync(5) })
  clearDeviceDiag()                                                   // (only the press's own record from here)
  p = { ...p, resolvedTf: '5', _barsTf: '5' }
  h.rerender(p)
  return { h, p }
}
const pressRecs = () => deviceDiagLog().filter((r) => r.route === 'tf-press')

beforeEach(() => {
  vi.useFakeTimers()
  document.cookie = 'uct_device_store=; max-age=0; path=/'
  localStorage.setItem(DEVICE_DIAG_KEY, '1')
  __resetTfPressDiagForTests()
  clearDeviceDiag()
})
afterEach(() => {
  S.store?.dispose()
  vi.useRealTimers()
  localStorage.removeItem(DEVICE_DIAG_KEY)
  __resetTfPressDiagForTests()
  clearDeviceDiag()
})

describe('a timeframe press writes its own device-diag record (tester only)', () => {
  it('TPD1 a press painted in its own render from a fresh device copy: painted device, nothing held it', async () => {
    vi.setSystemTime(et(10, 7, 30) * 1000)
    const FORMING = { t: et(10, 5), ...px(et(10, 5)) }
    const w = world({ 5: { rows: [...prior(5, 9), ...rows(5, et(9, 30), et(10, 5)), FORMING], through: et(10, 7), formingT: et(10, 5) } })
    const { h } = await pressTo5(w)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
    const recs = pressRecs()
    expect(recs).toHaveLength(1)
    expect(recs[0]).toMatchObject({ sym: SYM, tf: '5', route: 'tf-press', outcome: 'shown', painted: 'device', reason: 'paints', hold: null })
    expect(recs[0].shown).toBeGreaterThanOrEqual(recs[0].at)
  })

  it('TPD2 a press the device rule refuses: the record names the hold and the verdict before the answer, then the paint', async () => {
    vi.setSystemTime(et(10, 5, 5) * 1000)
    const SHORT = { t: et(10, 0), ...px(et(10, 0)) }
    const w = world({ 5: { rows: [...prior(5, 9), ...rows(5, et(9, 30), et(10, 0)), SHORT], through: et(10, 4), formingT: et(10, 0) } })
    const { h, p } = await pressTo5(w)
    await settle(h, p)
    expect(h.result.current.bars).toBeNull()                           // held (useBarSnapshotBars.device TFD2)
    let recs = pressRecs()
    expect(recs).toHaveLength(1)
    expect(recs[0].outcome).toBeNull()                                 // not shown yet
    expect(recs[0].pre).toBeTruthy()
    expect(recs[0].pre).not.toBe('paints')                             // the device rule's refusal, while unanswered
    await answered(w, h, p)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
    recs = pressRecs()
    expect(recs).toHaveLength(1)
    expect(recs[0].outcome).toBe('shown')
    expect(recs[0].hold).toMatch(/^device-refused /)                   // the rows were not chosen: the device rule refused them
    expect(recs[0].hold).toMatch(/ empty:/)                            // ...and the press's empty hold kept the 15m frame
    expect(['server', 'rest']).toContain(recs[0].painted)              // the answer's rows
  })

  it('TPD3 with the debug key off, a press writes nothing', async () => {
    localStorage.setItem(DEVICE_DIAG_KEY, '0')
    __resetTfPressDiagForTests()
    vi.setSystemTime(et(10, 7, 30) * 1000)
    const FORMING = { t: et(10, 5), ...px(et(10, 5)) }
    const w = world({ 5: { rows: [...prior(5, 9), ...rows(5, et(9, 30), et(10, 5)), FORMING], through: et(10, 7), formingT: et(10, 5) } })
    const { h } = await pressTo5(w)
    expect(h.result.current.bars?.length).toBeGreaterThan(0)
    expect(pressRecs()).toHaveLength(0)
  })
})
