// A CHART TYPED IN A BROWSER THAT KEEPS THE ANSWER OF AN EARLIER VISIT (2027-01-02, `uct.press.deviceSaved`; persist `_beforeBuild`, reducer `aged`). The
// saved answer is older than last night's build, and so older than the device's copy: it holds a candle with other values than the server's now, one that
// the server has dropped since, and lacks one. Read from the disk while the name is typed, it stays in the page's memory and lands once more as the chart
// subscribes. Through the REAL switch and the REAL chart rule, the real store, persist and facade; the saved answer is written by the store. Synthetic prices.
//   HS1 typed, whichever landed first, in the session and on a closed day: the name in the press's own commit, nothing asked before it, the old candles in no
//       picture, never a blank, and the answer changes none. CONTROL: with the switch off they are drawn until the answer, or the daily chart is empty until then
//   HS2 the daily chart of a name that did not trade on the last day, on the Saturday: never a blank. CONTROL: it was empty until the answer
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
const { encodeMeta, toCacheRows } = await import('../data/barStore/persist')
const { fakeCandle, fakePrices } = await import('../data/barStore/testing/fakeFeeds')
const { et, steady, rowsOf, answerOf, endOf } = await import('../data/barStore/testing/quietMarket')
const { useBarSnapshotBars } = await import('../components/chart/useBarSnapshotBars')
const { __setPressDeviceSavedForTests } = await import('../components/chart/pressSwitch')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default
const { __resetHandoffGroupsForTests } = await import('./handoffGroups')
const { keyOf, ACTION } = await import('../data/barStore/types')
const { _resetExtHours } = await import('../data/deviceStore/extHours')
const { setViewShowExtended } = await import('../utils/viewSession')
const { _intradayGapStart } = await import('../utils/barsIDB')

const NYE = '2026-12-31', WED = '2026-12-30', TUE = '2026-12-29', MON = '2027-01-04', DAYS = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-28', TUE, WED, NYE]
/** B: nobody trades from 05:00 to 07:30 and from 15:20 to 19:00. A: every minute. */
const QUIET = [[5, 0, 7, 30], [15, 20, 19, 0]]
const all = (iso) => steady(et(iso, 4), et(iso, 19, 59))
const quiet = (iso) => all(iso).filter(([t]) => !QUIET.some(([a, b, c, d]) => t >= et(iso, a, b) && t < et(iso, c, d)))
/** The seventeen weeks before: both trade every half hour of the regular session (summer time until November), so the 1h chart has its view's candles, too. */
const EARLIER = Array.from({ length: 119 }, (_, i) => new Date(Date.UTC(2026, 7, 24 + i)).toISOString().slice(0, 10)).filter((d) => ![0, 6].includes(new Date(d).getUTCDay()) && !['2026-09-07', '2026-11-26'].includes(d))
  .flatMap((d) => steady(et(d, 9, 30), et(d, 15, 30), 30).map(([t, p]) => [t - (d < '2026-11-01' ? 3600 : 0), p]))
/** ...and once a day, at 15:00 UTC, in the two and a half years before that: the daily chart's view. */
const OLD = Array.from({ length: 900 }, (_, i) => new Date(Date.UTC(2024, 2, 7 + i))).filter((d) => ![0, 6].includes(d.getUTCDay())).map((d, i) => [d / 1000 + 15 * 3600, 10 + (i % 37) / 100])
const A = [...OLD, ...EARLIER, ...[...DAYS, MON].flatMap(all)], B = [...OLD, ...EARLIER, ...[...DAYS, MON].flatMap(quiet)]
const dayT = (iso) => Date.parse(`${iso}T00:00:00Z`) / 1000, isoOf = (t) => new Date(t * 1000).toISOString().slice(0, 10)
const VISIT = et(NYE, 20, 10), BUILT = et('2027-01-01', 3), HIST = et(WED, 3) * 1000
/** The charts, and the three candles of the saved answer: with other values, dropped by the server since, and the one it lacks. */
const CHARTS = {
  '5m': { tf: '5', other: et(WED, 10), gone: et(WED, 15, 50), lacks: et(NYE, 11) }, '1h': { tf: '60', other: et(WED, 10, 30), gone: et(WED, 15, 30), lacks: et(NYE, 11, 30) },
  daily: { tf: 'D', other: dayT(WED), gone: dayT('2026-12-24'), lacks: dayT(TUE) }, '5m extended': { tf: '5', ext: true, other: et(WED, 10), gone: et(WED, 17), lacks: et(NYE, 11) },
  '1h extended': { tf: '60', ext: true, other: et(WED, 10), gone: et(WED, 17), lacks: et(NYE, 11) },
}
const grid = (c) => (c.tf === '60' && c.ext ? '60e' : c.tf)
const before = (trades, at) => trades.filter(([t]) => t < at)
/** The rows of `trades` on chart `c`. Daily: one a day, of its regular session. */
function rowsOn(c, trades, rth) {
  if (c.tf !== 'D') return rowsOf(trades, grid(c), { rth: rth || (c.tf === '60' && !c.ext) })
  const by = new Map()
  for (const b of rowsOf(trades, '5', { rth: true })) { const k = dayT(isoOf(b.t - 5 * 3600)), d = by.get(k); by.set(k, d ? { ...d, h: Math.max(d.h, b.h), l: Math.min(d.l, b.l), c: b.c, v: d.v + b.v } : { ...b, t: k }) }
  return [...by.values()]
}
const ends = (c, t) => (c.tf === 'D' ? t + 86400 : endOf(t, grid(c)))
/** The server's answer. Daily: today's candle is the last of its rows while it runs. */
function answerOn(sym, trades, c, now) {
  if (c.tf !== 'D') return answerOf(sym, trades, grid(c), now, { over: { history_rev: HIST } })
  const rows = rowsOn(c, before(trades, now - (now % 60))), run = rows.at(-1).t === dayT(MON)          // (what the copy holds: whole minutes)
  return { ticker: sym, tf: 'D', bars: rows.map((b) => ({ ...b, t: isoOf(b.t) })), newest_bar_is_forming: run, contract: 1, grid: 'plain', session: null, cache_key: `b1:${sym}:D:plain`, series_rev: now * 1000,
    history_rev: HIST, verified_through: null, sealed_through: null, complete_through: null, developing: run ? { ...rows.at(-1), rev: now * 1000 } : null }
}
const soon = (ms, v) => new Promise((resolve) => setTimeout(() => resolve(v()), ms))
const NONE = { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} }
const COMMON = () => ({ history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
/** What the browser saved on the visit, ten minutes after the last close: the answer's newest 600 candles, taken and written by a store. */
function savedOf(c, trades) {
  vi.setSystemTime(VISIT * 1000)
  const key = keyOf({ sym: 'BBB', tf: c.tf, session: c.ext ? 'eth' : 'rth' }), store = createBarStore({ ...COMMON(), request: () => new Promise(() => {}), device: null, io: NONE })
  const a = answerOn('BBB', before(trades, VISIT), c, VISIT), at = (b) => (c.tf === 'D' ? dayT(b.t) : b.t)
  const bars = [...a.bars.filter((b) => at(b) !== c.lacks).map((b) => (at(b) === c.other ? { ...b, h: b.h + 0.5, v: b.v + 77 } : b)), { t: c.tf === 'D' ? isoOf(c.gone) : c.gone, o: 10, h: 10, l: 10, c: 10, v: 3 }].sort((x, y) => at(x) - at(y)).slice(-600)
  store.registry.dispatch(key, { type: ACTION.REST_FULL, key, gen: store.registry.getSnapshot(key).gen, payload: { ...a, bars } })
  const s = store.peek(key), rows = toCacheRows(s), record = { bars: rows, lastT: rows.at(-1).t, savedAt: VISIT * 1000, meta: { ...encodeMeta(s), serverStamped: true }, repairFromT: c.tf === 'D' ? null : _intradayGapStart(rows, grid(c)) }
  store.dispose()
  return record
}

/** `copyMs`, `savedMs`: how long the device and the IndexedDB take. `trades`: B's. */
function world({ at, c, copyMs, savedMs, trades = B, dayOk = null }) {
  const pending = [], asked = [], cacheTf = grid(c), slot = c.ext ? `e${c.tf}` : c.tf, record = savedOf(c, trades)
  vi.setSystemTime(at * 1000)
  const request = (url) => new Promise((resolve) => { const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url)); asked.push(m?.[1]); pending.push({ sym: m?.[1], resolve }) })
  const copy = () => {
    const now = Math.floor(Date.now() / 1000), through = now < et(MON, c.ext ? 4 : 9, c.ext ? 0 : 30) ? (c.ext ? et(NYE, 20) : dayT('2027-01-01')) : now - (now % 60)
    const rows = rowsOn(c, before(trades, Math.min(now, through)), !c.ext), last = rows.at(-1).t
    return { rows, n: rows.length, through, savedAt: through * 1000, builtAt: BUILT * 1000, formingT: ends(c, last) > Math.max(now, through) ? last : null, lastT: last, ...(c.ext ? { eth: true } : c.tf === 'D' ? { wholeFrom: rows[0].t, ...(dayOk ? { dayOk } : null) } : { rthWholeFrom: rows[0].t }) }
  }
  const has = (rows, t) => rows.some((b) => (typeof b.t === 'string' ? dayT(b.t) : b.t) === t)
  expect([has(record.bars, c.gone), has(copy().rows, c.gone), has(record.bars, c.lacks), has(copy().rows, c.lacks), record.meta.historyRev], 'NON-VACUITY: a saved answer with the old candles').toEqual([true, false, false, true, HIST])
  let kept = null                                           // (the page's memory)
  const mine = (s, t) => s === 'BBB' && t === cacheTf
  const store = createBarStore({
    ...COMMON(), request, device: { peek: () => null, read: (s, sl) => soon(copyMs, () => (s === 'BBB' && sl === slot ? copy() : null)) },
    io: { ...NONE, memPeekEntry: (s, t) => (mine(s, t) ? kept : null), idbGet: (s, t) => soon(savedMs, () => (mine(s, t) ? record : null)), memPutMonotonic: (s, t) => { if (mine(s, t)) kept = record } },
  })
  S.store = store
  const answer = (sym) => { const now = Math.floor(Date.now() / 1000); for (const r of pending.splice(0)) { if (r.sym === sym) r.resolve(answerOn(sym, before(sym === 'AAA' ? A : trades, now), c, now)); else pending.push(r) } }
  return { store, answer, asked, c, held: () => store.peek(keyOf({ sym: 'BBB', tf: c.tf, session: c.ext ? 'eth' : 'rth' })), inMemory: () => !!kept }
}
const ref = (v = null) => ({ current: v })
const NOOP = () => {}, NULLF = () => null, FALSEF = () => false, TRUEF = () => true, INST = async () => null
const chartParams = (sym, c, refs) => ({
  sym, resolvedTf: c.tf, _barsTf: grid(c), _econId: null, showExtended: !!c.ext, isIntraday: c.tf !== 'D', breadthSeries: false, replayCutoff: null, compareSymbol: null,
  backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: TRUEF, _gridQ: '', instFetcher: INST,
  _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: NOOP, _developingBarISO: NULLF,
  _effLivePrice: NULLF, _intradayDeepBackfillEnabled: FALSEF, _intradaySmoothSwitchEnabled: FALSEF, ...refs,
})
function Chart({ sym, log, w }) {
  const c = w.c, shown = useSymbolHandoff(sym, c.tf, { showExtended: !!c.ext, group: null })
  const refs = useRef(null)
  if (!refs.current) {
    refs.current = {
      axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref(c.tf), _onScreenSrcRef: ref(),
      tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false), _storeDevRef: ref(), _storeDevPaintRef: ref(NOOP),
    }
  }
  const { bars } = useBarSnapshotBars(chartParams(shown, c, refs.current))
  const rows = bars?.map((b) => [typeof b.t === 'string' ? dayT(b.t) : b.t, b.o, b.h, b.l, b.c, b.v]).filter((b) => c.tf === 'D' || c.ext || isRthBar(b[0])) ?? []
  useLayoutEffect(() => { log.push({ shown, rows, asked: w.asked.filter((s) => s === 'BBB').length }) })
  return null
}
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function board(w) {
  const log = [], c = w.c
  const h = render(<Chart sym="AAA" log={log} w={w} />)
  await advance(5)
  await act(async () => { w.answer('AAA'); await vi.advanceTimersByTimeAsync(400) })
  expect(log.at(-1).shown, 'NON-VACUITY').toBe('AAA')
  const mine = () => log.filter((f) => f.shown === 'BBB'), old = (rows) => rows.some((b) => b[0] === c.gone || (b[0] === c.other && b[2] > 10.4)) || !rows.some((b) => b[0] === c.lacks)
  return { h, shown: () => log.at(-1).shown, drawn: () => log.at(-1).rows, first: () => mine()[0], old: () => mine().filter((f) => f.rows.length && old(f.rows)).length, blanks: () => mine().filter((f) => !f.rows.length).length,
    press: () => act(() => { h.rerender(<Chart sym="BBB" log={log} w={w} />) }) }
}
function start(o, on) {
  __setPressDeviceSavedForTests(on)
  _resetPrefetchForTests(); __resetHandoffGroupsForTests(); _resetExtHours({ on: !!o.c.ext, account: !!o.c.ext }); setViewShowExtended(!!o.c.ext)
  return world(o)
}
/** The name typed, pressed, answered. `say`: what the pictures showed before the answer, and after it. */
async function visit(o, on) {
  const w = start(o, on), b = await board(w), c = o.c
  deviceWarm('BBB', c.tf, { showExtended: !!c.ext })                // (what each key of the typed name does)
  await advance(180)
  expect([w.held().restSeen, w.inMemory()], 'NON-VACUITY: both were read, no answer').toEqual([false, true])
  const asked = w.asked.filter((s) => s === 'BBB').length
  b.press()
  if (on) {
    expect(b.shown(), 'in the press\'s own commit').toBe('BBB')
    expect([b.first().rows.length >= 500, b.first().asked]).toEqual([true, asked])
  }
  await advance(300)
  const was = { old: b.old(), blanks: b.blanks(), drawn: JSON.stringify(b.drawn().slice(-500)) }
  await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })
  expect([b.shown(), w.held().restSeen], 'NON-VACUITY: answered').toEqual(['BBB', true])
  const then = { old: b.old(), blanks: b.blanks(), drawn: JSON.stringify(b.drawn().slice(-500)) }
  b.h.unmount(); w.store.dispose()
  return [was, then]
}

beforeEach(() => { vi.useFakeTimers(); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { S.store?.dispose(); __setPressDeviceSavedForTests(null); _resetExtHours(); setViewShowExtended(false); localStorage.removeItem('barspack.version'); vi.useRealTimers() })

const SAT = et('2027-01-02', 12), MOMENTS = [['the Monday, 11:02', et(MON, 11, 2, 20)], ["New Year's Day, 09:44", et('2027-01-01', 9, 44)], ['the Saturday, 12:00', SAT]]
const ORDERS = [['the copy first', { copyMs: 3, savedMs: 8 }], ['the saved answer first', { copyMs: 12, savedMs: 3 }]]
describe.each(Object.keys(CHARTS))('HS1 %s', (name) => {
  describe.each(MOMENTS)('%s', (_, at) => {
    it.each(ORDERS)('typed, %s', async (_o, ms) => {
      const o = { at, c: CHARTS[name], ...ms }, [was, then] = await visit(o, true)
      expect([was.old, was.blanks, then.old, then.blanks]).toEqual([0, 0, 0, 0])
      expect(then.drawn, 'the answer changes no candle').toBe(was.drawn)
      const [off] = await visit(o, false)
      expect(off.old + off.blanks > 0, 'CONTROL').toBe(true)
    })
  })
})

describe('HS2 a name that did not trade on the last day, the daily chart on the Saturday', () => {
  const trades = B.filter(([t]) => t < et(NYE, 4) || t > et(MON, 0))
  it.each(ORDERS)('typed, %s', async (_o, ms) => {
    const o = { at: SAT, c: CHARTS.daily, trades, dayOk: NYE, ...ms }, [was, then] = await visit(o, true)
    expect([was.old, was.blanks, then.old, then.blanks]).toEqual([0, 0, 0, 0])
    expect(then.drawn).toBe(was.drawn)
    const [off] = await visit(o, false)
    expect(off.blanks > 0, 'CONTROL: empty until the answer').toBe(true)
  })
})
