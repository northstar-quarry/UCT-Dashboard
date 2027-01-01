// A CHART OF REGULAR HOURS, TYPED IN A BROWSER THAT KEEPS THE NIGHTLY FILE (2027-01-02, `uct.press.deviceRegular`; reducer `withoutFileAlone`). The file
// holds a candle with other values than the server's and, at 5m and 1h, one that nobody else has. Its rows are read from the disk while the name is typed, stay in
// the page's memory and land once more as the chart subscribes: under a running candle they took the copy's place from there until the answer.
// Through the REAL switch and the REAL chart rule, the real store, persist and facade. 5m, 1h and daily, regular hours; all prices are synthetic.
//   HR1 typed, whichever landed first, in the session and on a closed day: the name in the press's own commit, nothing asked before it, never a
//       blank, the file's candles in no picture, and the answer changes none. CONTROL: with the switch off they are drawn until the answer, and the
//       daily chart is empty until then in the session
import { render, act } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { isRthBar } from '../components/chart/barTime'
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
const { __setPressDeviceRegularForTests } = await import('../components/chart/pressSwitch')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default
const { __resetHandoffGroupsForTests } = await import('./handoffGroups')
const { keyOf } = await import('../data/barStore/types')
const { _resetExtHours } = await import('../data/deviceStore/extHours')
const { setViewShowExtended } = await import('../utils/viewSession')
const { _intradayGapStart } = await import('../utils/barsIDB')

const DAYS = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'], NYE = '2026-12-31', MON = '2027-01-04'
/** B: nobody trades from 05:00 to 07:30 and from 15:20 to 19:00. A: every minute. */
const QUIET = [[5, 0, 7, 30], [15, 20, 19, 0]]
const all = (iso) => steady(et(iso, 4), et(iso, 19, 59))
const quiet = (iso) => all(iso).filter(([t]) => !QUIET.some(([a, b, c, d]) => t >= et(iso, a, b) && t < et(iso, c, d)))
/** The seventeen weeks before: both trade every half hour of the regular session (summer time until November), so the 1h chart has its view's candles, too. */
const EARLIER = Array.from({ length: 119 }, (_, i) => new Date(Date.UTC(2026, 7, 24 + i)).toISOString().slice(0, 10)).filter((d) => ![0, 6].includes(new Date(d).getUTCDay()) && !['2026-09-07', '2026-11-26'].includes(d))
  .flatMap((d) => steady(et(d, 9, 30), et(d, 15, 30), 30).map(([t, p]) => [t - (d < '2026-11-01' ? 3600 : 0), p]))
/** ...and once a day, at 15:00 UTC, in the two and a half years before that: the daily chart's view. */
const OLD = Array.from({ length: 900 }, (_, i) => new Date(Date.UTC(2024, 2, 7 + i))).filter((d) => ![0, 6].includes(d.getUTCDay())).map((d, i) => [d / 1000 + 15 * 3600, 10 + (i % 37) / 100])
const TRADES = { AAA: [...OLD, ...EARLIER, ...[...DAYS, MON].flatMap(all)], BBB: [...OLD, ...EARLIER, ...[...DAYS, MON].flatMap(quiet)] }
const FILE = 240          // (the file's candles)
/** What only the file has of B: a candle after its last regular trade (nobody trades it from 15:20 on); and one that both have, with another high and volume there. */
const dayT = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000, isoOf = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const ODD = { 5: et(NYE, 15, 50), 60: et(NYE, 15, 30), D: null }, OTHER = { 5: et(NYE, 14), 60: et(NYE, 13, 30), D: dayT('2026-12-30') }
const before = (trades, at) => trades.filter(([t]) => t < at)
/** The rows of `trades` on `tf`. Daily: one a day, of its regular session. */
function rowsOn(trades, tf, rth) {
  if (tf !== 'D') return rowsOf(trades, tf, { rth })
  const by = new Map()
  for (const b of rowsOf(trades, '5', { rth: true })) { const k = dayT(isoOf(b.t - 5 * 3600)), d = by.get(k); by.set(k, d ? { ...d, h: Math.max(d.h, b.h), l: Math.min(d.l, b.l), c: b.c, v: d.v + b.v } : { ...b, t: k }) }
  return [...by.values()]
}
const ends = (t, tf) => (tf === 'D' ? t + 86400 : endOf(t, tf))
/** The server's answer. Daily: today's candle is the last of its rows while it runs. */
function answerOn(sym, trades, tf, now) {
  if (tf !== 'D') return answerOf(sym, trades, tf, now)
  const rows = rowsOn(before(trades, now - (now % 60)), 'D'), run = rows.at(-1).t === dayT(MON)          // (what the copy holds: whole minutes)
  return { ticker: sym, tf: 'D', bars: rows.map((b) => ({ ...b, t: isoOf(b.t) })), newest_bar_is_forming: run, contract: 1, grid: 'plain', session: null, cache_key: `b1:${sym}:D:plain`, series_rev: now * 1000,
    history_rev: et('2027-01-01', 3) * 1000, verified_through: null, sealed_through: null, complete_through: null, developing: run ? { ...rows.at(-1), rev: now * 1000 } : null }
}
const soon = (ms, v) => new Promise((resolve) => setTimeout(() => resolve(v()), ms))

/** `copyMs`, `fileMs`: how long the device and the IndexedDB take. */
function world({ at, tf, copyMs, fileMs }) {
  const pending = [], asked = []
  const request = (url) => new Promise((resolve) => { const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url)); asked.push(m?.[1]); pending.push({ sym: m?.[1], resolve }) })
  const copy = (sym) => {
    const now = Math.floor(Date.now() / 1000), through = now < et(MON, 9, 30) ? Date.UTC(2027, 0, 1) / 1000 : now - (now % 60)
    const rows = rowsOn(before(TRADES[sym], Math.min(now, through)), tf, true).filter((b) => b.t !== ODD[tf] || sym !== 'BBB'), last = rows.at(-1).t
    return { rows, n: rows.length, through, savedAt: through * 1000, builtAt: et('2027-01-01', 3) * 1000, formingT: ends(last, tf) > Math.max(now, through) ? last : null, lastT: last, ...(tf === 'D' ? null : { rthWholeFrom: rows[0].t }) }
  }
  const held0 = rowsOn(before(TRADES.BBB, et(NYE, 20)), tf, false).filter((b) => b.t !== ODD[tf]).map((b) => (b.t === OTHER[tf] ? { ...b, h: b.h + 0.5, v: b.v + 77 } : b))
  const file = [...held0, ...(ODD[tf] ? [{ t: ODD[tf], o: 10, h: 10, l: 10, c: 10, v: 0 }] : [])].sort((a, b) => a.t - b.t).slice(-FILE)
  expect([file.find((b) => b.t === OTHER[tf]).v - copy('BBB').rows.find((b) => b.t === OTHER[tf]).v, copy('BBB').rows.some((b) => b.t === ODD[tf])], 'NON-VACUITY').toEqual([77, false])
  const bars = tf === 'D' ? file.map((b) => ({ ...b, t: isoOf(b.t) })) : file
  const record = { bars, lastT: bars.at(-1).t, savedAt: et(NYE, 23) * 1000, meta: null, repairFromT: tf === 'D' ? null : _intradayGapStart(file, tf) }
  let kept = null                                           // (the page's memory)
  const store = createBarStore({
    request, device: { peek: () => null, read: (s, slot) => soon(copyMs, () => (s === 'BBB' && slot === tf ? copy(s) : null)) }, history: null,
    candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: (s, t) => (s === 'BBB' && t === tf ? kept : null), idbGet: (s, t) => soon(fileMs, () => (s === 'BBB' && t === tf ? record : null)), idbGetHistoryEntry: async () => null, memPutMonotonic: (s, t) => { if (s === 'BBB' && t === tf) kept = record }, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  S.store = store
  const answer = (sym) => { const now = Math.floor(Date.now() / 1000); for (const r of pending.splice(0)) { if (r.sym === sym) r.resolve(answerOn(sym, before(TRADES[sym], now).filter(([t]) => sym !== 'BBB' || t < ODD[tf] || t >= ODD[tf] + 300), tf, now)); else pending.push(r) } }
  const held = () => store.peek(keyOf({ sym: 'BBB', tf, session: 'rth' }))
  return { store, answer, asked, held, tf, inMemory: () => !!kept }
}
const ref = (v = null) => ({ current: v })
const NOOP = () => {}, NULLF = () => null, FALSEF = () => false, TRUEF = () => true, INST = async () => null
const chartParams = (sym, TF, refs) => ({
  sym, resolvedTf: TF, _barsTf: TF, _econId: null, showExtended: false, isIntraday: TF !== 'D', breadthSeries: false, replayCutoff: null, compareSymbol: null,
  backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: TRUEF, _gridQ: '', instFetcher: INST,
  _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: NOOP, _developingBarISO: NULLF,
  _effLivePrice: NULLF, _intradayDeepBackfillEnabled: FALSEF, _intradaySmoothSwitchEnabled: FALSEF, ...refs,
})
function Chart({ sym, log, w }) {
  const TF = w.tf, shown = useSymbolHandoff(sym, TF, { showExtended: false, group: null })
  const refs = useRef(null)
  if (!refs.current) {
    refs.current = {
      axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref(TF), _onScreenSrcRef: ref(),
      tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false), _storeDevRef: ref(), _storeDevPaintRef: ref(NOOP),
    }
  }
  const { bars } = useBarSnapshotBars(chartParams(shown, TF, refs.current))
  const rows = bars?.map((b) => [typeof b.t === 'string' ? dayT(b.t) : b.t, b.o, b.h, b.l, b.c, b.v]).filter((b) => TF === 'D' || isRthBar(b[0])) ?? []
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
  return { h, shown: () => log.at(-1).shown, drawn: () => log.at(-1).rows, first: () => log.find((f) => f.shown === 'BBB'), fileOnes: () => log.filter((f) => f.shown === 'BBB' && f.rows.some((b) => b[0] === ODD[w.tf] || (b[0] === OTHER[w.tf] && b[2] > 10.4))).length, blanks: () => log.filter((f) => f.shown === 'BBB' && !f.rows.length).length,
    press: () => act(() => { h.rerender(<Chart sym="BBB" log={log} w={w} />) }), redraw: () => act(() => { h.rerender(<Chart sym="BBB" log={log} w={w} />) }) }
}
function start(o, on) {
  __setPressDeviceRegularForTests(on)
  _resetPrefetchForTests(); __resetHandoffGroupsForTests(); _resetExtHours({ on: false, account: false }); setViewShowExtended(false)
  vi.setSystemTime(o.at * 1000)
  return world(o)
}

beforeEach(() => { vi.useFakeTimers(); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { S.store?.dispose(); __setPressDeviceRegularForTests(null); _resetExtHours(); setViewShowExtended(false); localStorage.removeItem('barspack.version'); vi.useRealTimers() })

const MOMENTS = [['the Monday, 11:02', et(MON, 11, 2, 20)], ["New Year's Day, 09:44", et('2027-01-01', 9, 44)], ['the Saturday, 12:00', et('2027-01-02', 12)]]
const ORDERS = [['the copy first', { copyMs: 3, fileMs: 8 }], ['the file first', { copyMs: 12, fileMs: 3 }]]

describe.each(['5', '60', 'D'])('HR1 %s', (tf) => {
  describe.each(MOMENTS)('%s', (_, at) => {
    it.each(ORDERS)('typed, %s', async (_o, ms) => {
      for (const on of [true, false]) {
        const w = start({ at, tf, ...ms }, on)
        const b = await board(w)
        deviceWarm('BBB', tf, { showExtended: false })                // (what each key of the typed name does)
        await advance(180)
        expect([w.held().restSeen, w.inMemory()], 'NON-VACUITY: both were read, no answer').toEqual([false, true])
        const asked = w.asked.filter((s) => s === 'BBB').length
        b.press()
        if (on) {
          expect(b.shown(), 'in the press\'s own commit').toBe('BBB')
          expect([b.first().rows.length >= 500, b.first().asked]).toEqual([true, asked])
        }
        await advance(300)
        const drawn = JSON.stringify(b.drawn())
        // CONTROL: the file's are drawn until the answer (5m, 1h; on a closed day with the file first the copy is refused, and the old name waits). The daily
        // chart goes EMPTY in the session: with the file's saved time the gate reads today's candle as hours old, and there is no live price at hand
        const monday = at > et(MON, 4), off = tf === 'D' ? [!monday, monday] : [monday || ms.copyMs < ms.fileMs, false]
        expect([b.fileOnes() > 0, b.blanks() > 0], on ? 'on' : 'CONTROL').toEqual(on ? [false, false] : off)
        b.redraw()                                                  // (the chart judges its copy again at every render)
        if (on) expect([b.blanks(), JSON.stringify(b.drawn())]).toEqual([0, drawn])
        await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })
        expect([b.shown(), w.held().restSeen]).toEqual(['BBB', true])
        if (on) expect([b.fileOnes(), b.blanks(), JSON.stringify(b.drawn())], 'the answer changes no candle').toEqual([0, 0, drawn])
        b.h.unmount(); w.store.dispose()
      }
    })
  })
})
