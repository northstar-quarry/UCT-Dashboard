// A NAME TYPED OR CLICKED IN A BROWSER THAT KEEPS THE NIGHTLY FILE (2027-01-01, `uct.press.deviceWord`; reducer `_stretchKnown`). The file's rows
// of the name join the device's copy of both sessions, one of them reads as rows with a hole (nobody traded for an hour after the close), and
// the extended chart waited for the server with every candle in the page. Through the REAL switch and the REAL chart rule, the real store,
// persist and facade, over a device and an IndexedDB that answer in a few milliseconds and a server that answers when told to. 5m, extended
// hours; all prices are synthetic.
//   HW1 typed: both landed while the name was typed, in either order: the name in the press's own commit, its whole view, nothing asked before
//       it, never a blank; the later answer changes no candle. In the session, before it opens, and on a closed day. CONTROL: with the switch
//       off the old name stays until the server's answer
//   HW2 clicked with nothing held, the file's rows first: shown as soon as the device's copy is there. CONTROL: the same wait
//   HW3 the saved rows lack an hour that the copy holds: what is drawn is the copy's, no gap. A copy that lacks a candle waits for the answer
import { render, act } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../components/chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: true }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', async (orig) => ({ ...(await orig()), deviceSource: () => null }))
vi.mock('../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../components/chart/engine/serverCompute', async (orig) => ({ ...(await orig()), columnsReadyFor: () => true, warmColumnsFor: () => {}, whenColumnsReady: () => Promise.resolve(true) }))

const { createBarStore } = await import('../data/barStore/index')
const { _resetPrefetchForTests, deviceWarm } = await import('../data/barStore/prefetch')
const { fakeCandle, fakePrices } = await import('../data/barStore/testing/fakeFeeds')
const { et, steady, rowsOf, answerOf, endOf } = await import('../data/barStore/testing/quietMarket')
const { useBarSnapshotBars } = await import('../components/chart/useBarSnapshotBars')
const { __setPressDeviceWordForTests } = await import('../components/chart/pressSwitch')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default
const { __resetHandoffGroupsForTests } = await import('./handoffGroups')
const { keyOf } = await import('../data/barStore/types')
const { _resetExtHours } = await import('../data/deviceStore/extHours')
const { setViewShowExtended } = await import('../utils/viewSession')
const { _intradayGapStart } = await import('../utils/barsIDB')

const DAYS = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'], NYE = '2026-12-31', MON = '2027-01-04'
/** B: nobody trades from 05:00 to 07:30 and from 16:10 to 19:00. A: every minute. */
const QUIET = [[5, 0, 7, 30], [16, 10, 19, 0]]
const all = (iso) => steady(et(iso, 4), et(iso, 19, 59))
const quiet = (iso) => all(iso).filter(([t]) => !QUIET.some(([a, b, c, d]) => t >= et(iso, a, b) && t < et(iso, c, d)))
const TRADES = { AAA: [...DAYS, MON].flatMap(all), BBB: [...DAYS, MON].flatMap(quiet) }
const NEED = 600, FILE = 240, TF = '5'          // (the view's candles; the file's)
const before = (trades, at) => trades.filter(([t]) => t < at)
const soon = (ms, v) => new Promise((resolve) => setTimeout(() => resolve(v()), ms))

/** `copyMs`, `fileMs`: how long the device and the IndexedDB take. `saved`, `copyLacks`: what the file has of B, what the copy does not. */
function world({ at, copyMs, fileMs, saved = before(TRADES.BBB, et(NYE, 20)), copyLacks = () => false }) {
  const pending = [], asked = []
  const request = (url) => new Promise((resolve) => { const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url)); asked.push(m?.[1]); pending.push({ sym: m?.[1], resolve }) })
  const copy = () => {
    const now = Math.floor(Date.now() / 1000), through = now < et(MON, 4) ? et(NYE, 20) : now - (now % 60)
    const rows = rowsOf(before(TRADES.BBB, through), TF).filter((b) => !copyLacks(b.t)), last = rows.at(-1).t
    return { rows, n: rows.length, through, savedAt: through * 1000, formingT: endOf(last, TF) > through ? last : null, eth: true }
  }
  const file = rowsOf(saved, TF).slice(-FILE)
  const record = { bars: file, lastT: file.at(-1).t, savedAt: et(NYE, 23) * 1000, meta: null, repairFromT: _intradayGapStart(file, TF) }
  expect(record.repairFromT, 'NON-VACUITY: the file\'s rows read as rows with a hole').toBeGreaterThan(0)
  const store = createBarStore({
    request, device: { peek: () => null, read: (s, slot) => soon(copyMs, () => (s === 'BBB' && slot === `e${TF}` ? copy() : null)) }, history: null,
    candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: () => null, idbGet: (s, tf) => soon(fileMs, () => (s === 'BBB' && tf === TF ? record : null)), idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  S.store = store
  const answer = (sym) => { for (const r of pending.splice(0)) { if (r.sym === sym) r.resolve(answerOf(sym, before(TRADES[sym], Math.floor(Date.now() / 1000)), TF, Math.floor(Date.now() / 1000))); else pending.push(r) } }
  const held = () => store.peek(keyOf({ sym: 'BBB', tf: TF, session: 'eth' }))
  return { store, answer, asked, held, file, copy }
}
const ref = (v = null) => ({ current: v })
const NOOP = () => {}, NULLF = () => null, FALSEF = () => false, TRUEF = () => true, INST = async () => null
const chartParams = (sym, refs) => ({
  sym, resolvedTf: TF, _barsTf: TF, _econId: null, showExtended: true, isIntraday: true, breadthSeries: false, replayCutoff: null, compareSymbol: null,
  backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: TRUEF, _gridQ: '', instFetcher: INST,
  _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: NOOP, _developingBarISO: NULLF,
  _effLivePrice: NULLF, _intradayDeepBackfillEnabled: FALSEF, _intradaySmoothSwitchEnabled: FALSEF, ...refs,
})
function Chart({ sym, log, w }) {
  const shown = useSymbolHandoff(sym, TF, { showExtended: true, group: null })
  const refs = useRef(null)
  if (!refs.current) {
    refs.current = {
      axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref(TF), _onScreenSrcRef: ref(),
      tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false), _storeDevRef: ref(), _storeDevPaintRef: ref(NOOP),
    }
  }
  const { bars } = useBarSnapshotBars(chartParams(shown, refs.current))
  const rows = bars?.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]) ?? []
  useLayoutEffect(() => { log.push({ shown, rows, asked: w.asked.filter((s) => s === 'BBB').length }) })
  return null
}
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function board(w) {
  const log = []
  const h = render(<Chart sym="AAA" log={log} w={w} />)
  await advance(5)
  await act(async () => { w.answer('AAA'); await vi.advanceTimersByTimeAsync(400) })
  expect(log.at(-1).shown, 'NON-VACUITY').toBe('AAA')
  return { h, shown: () => log.at(-1).shown, drawn: () => log.at(-1).rows, first: () => log.find((f) => f.shown === 'BBB'), blanks: () => log.filter((f) => f.shown === 'BBB' && !f.rows.length).length,
    press: () => act(() => { h.rerender(<Chart sym="BBB" log={log} w={w} />) }) }
}
function start(o, on) {
  __setPressDeviceWordForTests(on)
  _resetPrefetchForTests(); __resetHandoffGroupsForTests(); _resetExtHours({ on: true, account: true }); setViewShowExtended(true)
  vi.setSystemTime(o.at * 1000)
  return world(o)
}
const view = (rows) => rows.slice(-NEED)

beforeEach(() => { vi.useFakeTimers(); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { S.store?.dispose(); __setPressDeviceWordForTests(null); _resetExtHours(); setViewShowExtended(false); localStorage.removeItem('barspack.version'); vi.useRealTimers() })

const MOMENTS = [['the Monday, 11:02', et(MON, 11, 2, 20)], ['the Monday, 08:02', et(MON, 8, 2, 20)], ["New Year's Day, 09:44", et('2027-01-01', 9, 44)], ['the Saturday, 12:00', et('2027-01-02', 12)]]
const ORDERS = [['the copy first', { copyMs: 3, fileMs: 8 }], ['the file first', { copyMs: 12, fileMs: 3 }]]

describe.each(MOMENTS)('%s', (_, at) => {
  it.each(ORDERS)('HW1 typed, %s', async (_o, ms) => {
    for (const on of [true, false]) {
      const w = start({ at, ...ms }, on)
      const b = await board(w)
      deviceWarm('BBB', TF, { showExtended: true })                // (what each key of the typed name does)
      await advance(180)
      expect(w.held(), 'NON-VACUITY: both are in the page, no answer').toMatchObject({ source: 'device', deviceRows: true, restSeen: false })
      const asked = w.asked.filter((s) => s === 'BBB').length
      b.press()
      if (on) {
        expect(b.shown(), 'in the press\'s own commit').toBe('BBB')
        expect([b.first().rows.length >= NEED, b.first().asked, b.blanks()]).toEqual([true, asked, 0])
      }
      await advance(300)
      expect(b.shown(), on ? 'on' : 'off').toBe(on ? 'BBB' : 'AAA')
      const drawn = JSON.stringify(view(b.drawn()))
      await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })
      expect([b.shown(), b.blanks()]).toEqual(['BBB', 0])
      if (on) {
        expect(w.held().restSeen, 'NON-VACUITY: answered').toBe(true)
        expect(JSON.stringify(view(b.drawn()))).toBe(drawn)
      }
      b.h.unmount(); w.store.dispose()
    }
  })
  it('HW2 clicked with nothing held, the file first', async () => {
    for (const on of [true, false]) {
      const w = start({ at, copyMs: 12, fileMs: 3 }, on)
      const b = await board(w)
      b.press()
      await advance(60)
      expect(b.shown(), on ? 'on' : 'off').toBe(on ? 'BBB' : 'AAA')
      if (on) expect([b.first().rows.length >= NEED, b.blanks()]).toEqual([true, 0])
      await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })
      expect([b.shown(), b.blanks()]).toEqual(['BBB', 0])
      b.h.unmount(); w.store.dispose()
    }
  })
})

describe('the other direction', () => {
  const at = et(MON, 11, 2, 20)
  it.each(ORDERS)('HW3 the saved rows lack an hour of the day session, %s', async (_o, ms) => {
    const w = start({ at, ...ms, saved: before(TRADES.BBB, et(NYE, 20)).filter(([t]) => t < et(NYE, 10) || t >= et(NYE, 11)) }, true)
    const b = await board(w)
    deviceWarm('BBB', TF, { showExtended: true })
    await advance(180)
    b.press()
    expect(b.shown()).toBe('BBB')
    const hour = b.first().rows.filter(([t]) => t >= et(NYE, 10) && t < et(NYE, 11))
    expect(hour).toHaveLength(12)
    const want = w.copy().rows.slice(-NEED).map((r) => [r.t, r.o, r.h, r.l, r.c, r.v])
    expect(view(b.first().rows).slice(0, -1)).toEqual(want.slice(0, -1))   // (the last one is still forming)
    b.h.unmount()
  })
  it.each(ORDERS)('HW3 the copy lacks a candle that the saved rows hold, %s', async (_o, ms) => {
    const w = start({ at, ...ms, copyLacks: (t) => t === et(NYE, 12) }, true)
    const b = await board(w)
    deviceWarm('BBB', TF, { showExtended: true })
    await advance(180)
    b.press()
    await advance(300)
    expect(b.shown()).toBe('AAA')
    await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })
    expect(b.shown()).toBe('BBB')
    expect(b.drawn().filter(([t]) => t === et(NYE, 12)), 'the answer\'s candle').toHaveLength(1)
    b.h.unmount()
  })
})
