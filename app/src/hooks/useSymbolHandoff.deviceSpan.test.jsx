// A NAME TYPED IN A BROWSER WHOSE NIGHTLY FILE HOLDS CANDLES THAT NOBODY ELSE HAS (2027-01-02, `uct.press.deviceSpan`; reducer `withoutFileAlone`).
// The worker's store, from which the file is written, keeps candles of a second vendor, most of them without a trade. The server's answer and
// the device's copy of it have none there. Through the REAL switch and the REAL chart rule, the real store, persist and facade, over a device,
// an IndexedDB and a memory that answer as in a browser (what was read from the disk stays in memory and lands once more when the chart asks).
// 5m, extended hours; all prices are synthetic.
//   HS1 typed, whichever landed first, in the session, before it opens and on a closed day: the name in the press's own commit, nothing asked before it,
//       never a blank, and such a candle in no picture, before or after the answer, which changes no candle either (one has other values in the
//       file). CONTROL: with the switch off the old name stays until the answer, and on a closed day the file's last candle is drawn even after it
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
const { __setPressDeviceSpanForTests, __setPressDeviceWordForTests } = await import('../components/chart/pressSwitch')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default
const { __resetHandoffGroupsForTests } = await import('./handoffGroups')
const { keyOf } = await import('../data/barStore/types')
const { _resetExtHours } = await import('../data/deviceStore/extHours')
const { setViewShowExtended } = await import('../utils/viewSession')
const { _intradayGapStart } = await import('../utils/barsIDB')

const DAYS = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'], NYE = '2026-12-31', MON = '2027-01-04'
/** B: nobody trades from 05:00 to 07:30, from 16:10 to 19:00, in the five minutes after noon and after 19:30. A: every minute. */
const QUIET = [[5, 0, 7, 30], [16, 10, 19, 0], [12, 0, 12, 5], [19, 30, 20, 0]]
const all = (iso) => steady(et(iso, 4), et(iso, 19, 59))
const quiet = (iso) => all(iso).filter(([t]) => !QUIET.some(([a, b, c, d]) => t >= et(iso, a, b) && t < et(iso, c, d)))
const TRADES = { AAA: [...DAYS, MON].flatMap(all), BBB: [...DAYS, MON].flatMap(quiet) }
const NEED = 600, FILE = 240, TF = '5'          // (the view's candles; the file's)
/** What only the file has of B: a candle in the day session, one after its last trade of the last day. */
const ODD = [et(NYE, 12), et(NYE, 19, 45)]
/** ...and a candle that both have, with another high and volume in the file. */
const OTHER = et(NYE, 15, 30)
const before = (trades, at) => trades.filter(([t]) => t < at)
const soon = (ms, v) => new Promise((resolve) => setTimeout(() => resolve(v()), ms))

/** `copyMs`, `fileMs`: how long the device and the IndexedDB take. */
function world({ at, copyMs, fileMs }) {
  const pending = [], asked = []
  const request = (url) => new Promise((resolve) => { const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url)); asked.push(m?.[1]); pending.push({ sym: m?.[1], resolve }) })
  const copy = () => {
    const now = Math.floor(Date.now() / 1000), through = now < et(MON, 4) ? et(NYE, 20) : now - (now % 60)
    const rows = rowsOf(before(TRADES.BBB, through), TF), last = rows.at(-1).t
    return { rows, n: rows.length, through, savedAt: through * 1000, builtAt: et('2027-01-01', 3) * 1000, formingT: endOf(last, TF) > through ? last : null, eth: true }
  }
  const file = [...rowsOf(before(TRADES.BBB, et(NYE, 20)), TF).map((b) => (b.t === OTHER ? { ...b, h: b.h + 0.5, v: b.v + 77 } : b)), ...ODD.map((t) => ({ t, o: 10, h: 10, l: 10, c: 10, v: 0 }))].sort((a, b) => a.t - b.t).slice(-FILE)
  expect(ODD.every((t) => file.some((b) => b.t === t) && !copy().rows.some((b) => b.t === t)), 'NON-VACUITY: the file has them, the copy does not').toBe(true)
  expect(file.find((b) => b.t === OTHER).v - copy().rows.find((b) => b.t === OTHER).v, 'NON-VACUITY').toBe(77)
  const record = { bars: file, lastT: file.at(-1).t, savedAt: et(NYE, 23) * 1000, meta: null, repairFromT: _intradayGapStart(file, TF) }
  let kept = null                                           // (the page's memory)
  const store = createBarStore({
    request, device: { peek: () => null, read: (s, slot) => soon(copyMs, () => (s === 'BBB' && slot === `e${TF}` ? copy() : null)) }, history: null,
    candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: (s, tf) => (s === 'BBB' && tf === TF ? kept : null), idbGet: (s, tf) => soon(fileMs, () => (s === 'BBB' && tf === TF ? record : null)), idbGetHistoryEntry: async () => null, memPutMonotonic: (s, tf) => { if (s === 'BBB' && tf === TF) kept = record }, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  S.store = store
  const answer = (sym) => { for (const r of pending.splice(0)) { if (r.sym === sym) r.resolve(answerOf(sym, before(TRADES[sym], Math.floor(Date.now() / 1000)), TF, Math.floor(Date.now() / 1000))); else pending.push(r) } }
  const held = () => store.peek(keyOf({ sym: 'BBB', tf: TF, session: 'eth' }))
  return { store, answer, asked, held, inMemory: () => !!kept }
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
  return { h, shown: () => log.at(-1).shown, drawn: () => log.at(-1).rows, first: () => log.find((f) => f.shown === 'BBB'), odd: () => log.filter((f) => f.shown === 'BBB' && f.rows.some(([t]) => ODD.includes(t))).length, blanks: () => log.filter((f) => f.shown === 'BBB' && !f.rows.length).length,
    press: () => act(() => { h.rerender(<Chart sym="BBB" log={log} w={w} />) }) }
}
function start(o, on) {
  __setPressDeviceWordForTests(true); __setPressDeviceSpanForTests(on)
  _resetPrefetchForTests(); __resetHandoffGroupsForTests(); _resetExtHours({ on: true, account: true }); setViewShowExtended(true)
  vi.setSystemTime(o.at * 1000)
  return world(o)
}
const view = (rows) => rows.slice(-NEED)

beforeEach(() => { vi.useFakeTimers(); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { S.store?.dispose(); __setPressDeviceWordForTests(null); __setPressDeviceSpanForTests(null); _resetExtHours(); setViewShowExtended(false); localStorage.removeItem('barspack.version'); vi.useRealTimers() })

const MOMENTS = [['the Monday, 11:02', et(MON, 11, 2, 20)], ['the Monday, 08:02', et(MON, 8, 2, 20)], ["New Year's Day, 09:44", et('2027-01-01', 9, 44)], ['the Saturday, 12:00', et('2027-01-02', 12)]]
const ORDERS = [['the copy first', { copyMs: 3, fileMs: 8 }], ['the file first', { copyMs: 12, fileMs: 3 }]]

describe.each(MOMENTS)('%s', (_, at) => {
  it.each(ORDERS)('HS1 typed, %s', async (_o, ms) => {
    for (const on of [true, false]) {
      const w = start({ at, ...ms }, on)
      const b = await board(w)
      deviceWarm('BBB', TF, { showExtended: true })                // (what each key of the typed name does)
      await advance(180)
      expect([w.held().restSeen, w.inMemory()], 'NON-VACUITY: both were read, no answer').toEqual([false, true])
      const has = () => ODD.filter((t) => w.held().bars.some((r) => r.t === t)).length
      if (!on && ms.copyMs > ms.fileMs) expect(has(), 'CONTROL').toBe(2)
      const asked = w.asked.filter((s) => s === 'BBB').length
      b.press()
      if (on) {
        expect(b.shown(), 'in the press\'s own commit').toBe('BBB')
        expect([b.first().rows.length >= NEED, b.first().asked, has()]).toEqual([true, asked, 0])
      }
      await advance(300)
      expect(b.shown(), on ? 'on' : 'off').toBe(on ? 'BBB' : 'AAA')
      const drawn = JSON.stringify(view(b.drawn()))
      await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })
      expect([b.shown(), b.blanks()]).toEqual(['BBB', 0])
      // (CONTROL, a closed day: the file's candle after the last trade is newer than the answer's last one and stays in the picture after it, too)
      expect(b.odd() > 0, on ? 'on' : 'off').toBe(!on && at < et(MON, 4))
      if (on) {
        expect(w.held().restSeen, 'NON-VACUITY: answered').toBe(true)
        expect(JSON.stringify(view(b.drawn())), 'the answer changes no candle').toBe(drawn)
      }
      b.h.unmount(); w.store.dispose()
    }
  })
})
