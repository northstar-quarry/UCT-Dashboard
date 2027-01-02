// A SWITCH TO A COIN LEFT A FEW CANDLES AGO, AT NIGHT AND AT THE WEEKEND (2026-12-31, `uct.press.offHours`; marketSession ALL_DAY). A coin trades at every
// hour, and by the stocks' clock its old copy lacked nothing: it was shown at once without its newest candles, and they came in after the
// picture. Through the REAL switch and the REAL chart rule, the real store and facade, over a coin's server that answers in 100 ms. Synthetic prices.
//   CS1 1m, 5m and 1h, at 21:02, 00:03, Saturday noon and Monday 03:02: the old coin stays until the one answer, and the first picture has every
//       finished candle; none comes in after it. CONTROL: with the switch off the first picture is short and grows
//   CS2 the pointer had rested on its row: the whole picture in the press's own commit
//   CS3 a coin that did not trade in its last candle: shown on its own answer, at noon too. CONTROL: at noon the old coin stayed for 4 s
//   CS4 a linked group, 1m + 1h: both in one frame, whole
//   CS5 a board with regular hours: the same, on every timeframe (the coin's chart shows every hour: prefetch.coinBoard.test.js)
//   CS6 the page opened again over a copy saved on this computer: one of three candles ago waits for the answer, also for one that takes a second;
//       one saved in this very candle is shown before it. CONTROL: with the switch off the old one is shown, short
//   CS7 a coin this page never read, whose copy on the server is hours old and whose source takes 1.4 s: the first picture is whole, one answer after the press
//       when it had been asked ahead, else once the server has read. CONTROL: with the switch off, asked ahead on a Saturday, it is short and grows
import { render, act } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../components/chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: true }))
vi.mock('../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../data/deviceStore/source', async (orig) => ({ ...(await orig()), deviceSource: () => null }))
vi.mock('../components/chart/engine/serverCompute', async (orig) => ({ ...(await orig()), columnsReadyFor: () => true, warmColumnsFor: () => {}, whenColumnsReady: () => Promise.resolve(true) }))

const { createBarStore } = await import('../data/barStore/index')
const { _resetPrefetchForTests, prefetchBarOnIntent, prefetchBars } = await import('../data/barStore/prefetch')
const { fakeCandle, fakePrices } = await import('../data/barStore/testing/fakeFeeds')
const { NOON, NIGHTS: AT, ANSWER_MS, NO_IO, coinTrades, coinAnswer, coinServer, secs } = await import('../data/barStore/testing/coinMarket')
const { useBarSnapshotBars } = await import('../components/chart/useBarSnapshotBars')
const { __setPressOffHoursForTests } = await import('../components/chart/pressSwitch')
const { setViewShowExtended } = await import('../utils/viewSession')
const { memClear, memPeekEntry, memPutMonotonic } = await import('../utils/barsMemCache')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default
const { __resetHandoffGroupsForTests } = await import('./handoffGroups')

const A = 'ETHUSD', B = 'BTCUSD', AWAY = 3
const NIGHTS = Object.entries(AT), SATURDAY = AT['Sat 12:02']
/** The newest finished candle of `tf` at `at`. */
const last = (tf, at) => at - (at % secs(tf)) - secs(tf)
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
/** ...in steps of 10 ms: a frame is drawn at the end of its step. */
const watch = async (ms) => { for (let i = 0; i < ms; i += 10) await advance(10) }

const ref = (v = null) => ({ current: v })
const NOOP = () => {}, NULLF = () => null, FALSEF = () => false, TRUEF = () => true, INST = async () => null
const chartParams = (sym, tf, refs) => ({
  sym, resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: true, isIntraday: true, breadthSeries: false, replayCutoff: null, compareSymbol: null,
  backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: TRUEF, _gridQ: '', instFetcher: INST,
  _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: NOOP, _developingBarISO: NULLF,
  _effLivePrice: NULLF, _intradayDeepBackfillEnabled: FALSEF, _intradaySmoothSwitchEnabled: FALSEF, ...refs,
})
function Chart({ sym, tf, ext, group, i, slots, log }) {
  const shown = useSymbolHandoff(sym, tf, { showExtended: ext, group })      // (`ext`: the board's setting; a coin's chart shows every hour)
  const refs = useRef(null)
  if (!refs.current) {
    refs.current = {
      axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref(tf), _onScreenSrcRef: ref(),
      tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false), _storeDevRef: ref(), _storeDevPaintRef: ref(NOOP),
    }
  }
  const { bars } = useBarSnapshotBars(chartParams(shown, tf, refs.current))
  const now = Date.now() / 1000
  slots[i] = { shown, n: bars?.length ?? 0, last: bars?.findLast((b) => b.t + secs(tf) <= now)?.t ?? null }   // (its newest finished candle)
  useLayoutEffect(() => { log.push({ at: Date.now(), charts: slots.map((x) => ({ ...x })) }) })
  return null
}

/** `B` was on screen `ago` seconds before `at` (AWAY candles); now it is `A`, and at `at` `B` is pressed. `knows`: the trades B's server has.
 *  `saved`: the page was closed in between, and opened again over the copies it had saved. `slow`: how long the server takes from the press on.
 *  `aged`: the page never read `B`, and the server's own copy of it is hours old (`ahead`: `B` was asked ahead, as a list's next row). */
async function pressed(at, tfs, { on = true, away = tfs[0], ago = AWAY * secs(away), knows = null, rested = false, group = null, ext = true, saved = false, slow = ANSWER_MS, aged = false, ahead = false } = {}) {
  __setPressOffHoursForTests(on)
  _resetPrefetchForTests(); __resetHandoffGroupsForTests(); setViewShowExtended(ext)
  const trades = coinTrades(at + 3600), server = coinServer(at)
  vi.setSystemTime((at - (aged ? 3 : ago)) * 1000)
  let takes = ANSWER_MS
  const request = (url) => new Promise((resolve) => {
    const sym = /^\/api\/bars\/(\w+)/.exec(String(url))?.[1]
    setTimeout(() => resolve(sym === B && aged ? server(String(url)) : coinAnswer(url, trades, Date.now(), sym === B && knows ? { knows } : {})), takes)
  })
  const page = () => createBarStore({ request, device: { peek: () => null, read: async () => null }, history: null, candle: fakeCandle(), prices: fakePrices(),
    pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: saved ? { ...NO_IO, memPutMonotonic, memPeekEntry } : NO_IO })
  S.store = page()
  const slots = tfs.map(() => null), log = []
  const el = (sym) => <>{tfs.map((tf, i) => <Chart key={tf} sym={sym} tf={tf} ext={ext} group={group} i={i} slots={slots} log={log} />)}</>
  const shown = () => log.at(-1).charts.map((c) => c.shown).join()
  if (!aged) {
    const was = render(el(B))
    await advance(600)
    expect([shown(), log.at(-1).charts.every((c) => c.n >= 600)], 'NON-VACUITY: B on screen').toEqual([tfs.map(() => B).join(), true])
    was.unmount()
  }
  if (saved) {
    await advance(3000)
    expect(memPeekEntry(B, tfs[0])?.bars.length, 'NON-VACUITY: saved').toBeGreaterThan(500)
    S.store.dispose()
    _resetPrefetchForTests(); __resetHandoffGroupsForTests()
    S.store = page()
  }
  await advance(at * 1000 - Date.now() - 3000)      // (nothing on screen meanwhile: a chart would ask once a second)
  const h = render(el(A))
  await advance(600)
  expect(shown(), 'NON-VACUITY: A on screen').toBe(tfs.map(() => A).join())
  if (ahead) for (const tf of tfs) prefetchBars([B], tf, { priority: true, urgent: true })
  await advance(at * 1000 - Date.now() - (rested ? 500 : 0))
  if (rested) { for (const tf of tfs) prefetchBarOnIntent(B, tf); await advance(500) }
  log.length = 0
  takes = slow
  act(() => { h.rerender(el(B)) })
  const inPress = shown() === tfs.map(() => B).join()
  const first = () => log.find((f) => f.charts.every((c) => c.shown === B))
  return {
    inPress, shown, first, log,
    /** ms from the press to B's first picture */
    ms: () => { const f = first(); return f ? f.at - at * 1000 : null },
    end() { h.unmount(); S.store.dispose() },
  }
}

beforeEach(() => { memClear(); vi.useFakeTimers(); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { S.store?.dispose(); __setPressOffHoursForTests(null); setViewShowExtended(false); localStorage.removeItem('barspack.version'); vi.useRealTimers() })

it.each(NIGHTS.flatMap(([m, at]) => ['1', '5', '60'].map((tf) => [m, tf, at])))('CS1 %s, %sm: one answer, then the whole picture at once', async (m, tf, at) => {
  const p = await pressed(at, [tf])
  expect([p.inPress, p.shown()]).toEqual([false, A])
  await watch(ANSWER_MS + 60)
  expect([p.shown(), p.first()?.charts[0].last, p.ms() <= ANSWER_MS + 40]).toEqual([B, last(tf, at), true])
  await advance(3000)
  expect([...new Set(p.log.filter((f) => f.charts[0].shown === B).map((f) => f.charts[0].last))], 'no finished candle came in after it').toEqual([last(tf, at)])
  p.end()
  // (not these two: the copy of 18:02 was short by the stocks' clock too; with the switch off a 5-minute chart waited at 00:03 anyway)
  if ((m === 'Wed 21:02' && tf === '60') || (m === 'Thu 00:03' && tf === '5')) return
  const off = await pressed(at, [tf], { on: false })
  expect([off.inPress, off.first().charts[0].last < last(tf, at)], 'CONTROL: short at first').toEqual([true, true])
  await advance(3000)
  expect(off.log.at(-1).charts[0].last, 'CONTROL: ...and filled in after it').toBe(last(tf, at))
})

it.each(['1', '5', '60'])('CS2 %sm on a Saturday, the pointer had rested on the row: whole in the press\'s own commit', async (tf) => {
  const p = await pressed(SATURDAY, [tf], { rested: true })
  expect([p.inPress, p.first().charts[0].last]).toEqual([true, last(tf, SATURDAY)])
})

it.each([['Wed 12:02', NOON], ...NIGHTS])('CS3 %s: no trade in its last 5-minute candle: shown on its own answer', async (m, at) => {
  const knows = at - (at % 300) - 300
  const p = await pressed(at, ['5'], { knows })
  await watch(ANSWER_MS + 60)
  expect([p.shown(), p.first()?.charts[0].last]).toEqual([B, last('5', at) - 300])
  p.end()
  if (m !== 'Wed 12:02') return
  const off = await pressed(at, ['5'], { knows, on: false })
  await advance(3800)
  expect(off.shown(), 'CONTROL: with the switch off the old coin stands').toBe(A)
})

it('CS4 a linked group, 1m + 1h, on a Saturday: both in one frame, whole', async () => {
  const at = SATURDAY, p = await pressed(at, ['1', '60'], { away: '60', group: 'charts:A' })
  await watch(ANSWER_MS + 80)
  expect([p.shown(), p.first().charts.map((c) => c.last)]).toEqual([`${B},${B}`, [last('1', at), last('60', at)]])
  expect(p.log.every((f) => f.charts[0].shown === f.charts[1].shown), 'never one chart ahead of the other').toBe(true)
})

it.each([['Wed 12:02', NOON], ['Sat 12:02', SATURDAY]].flatMap(([m, at]) => ['5', '60'].map((tf) => [m, tf, at])))('CS5 %s, %sm, a board with regular hours: one answer, then whole; rested on, in the press\'s own commit', async (m, tf, at) => {
  const p = await pressed(at, [tf], { ext: false })
  expect([p.inPress, p.shown()]).toEqual([false, A])
  await watch(ANSWER_MS + 60)
  expect([p.shown(), p.first()?.charts[0].last, p.first()?.charts[0].n >= 600]).toEqual([B, last(tf, at), true])
  p.end()
  const q = await pressed(at, [tf], { ext: false, rested: true })
  expect([q.inPress, q.first()?.charts[0].last, q.first()?.charts[0].n >= 600]).toEqual([true, last(tf, at), true])
})

it.each([['Wed 12:02', NOON], ...NIGHTS])('CS6 %s, over a copy saved three candles ago: whole from the first picture', async (m, at) => {
  const p = await pressed(at, ['5'], { saved: true })
  await watch(ANSWER_MS + 60)
  expect([p.inPress, p.shown(), p.first()?.charts[0].last]).toEqual([false, B, last('5', at)])
})

it.each([['Wed 12:02', NOON], ['Sat 12:02', SATURDAY]])('CS6 %s, the same with a server that takes a second: the old coin stays until then', async (m, at) => {
  const p = await pressed(at, ['5'], { saved: true, slow: 1000 })
  await watch(900)
  expect(p.shown()).toBe(A)
  await watch(200)
  expect([p.shown(), p.first()?.charts[0].last]).toEqual([B, last('5', at)])
})

it.each([['Wed 12:02', NOON], ['Sat 12:02', SATURDAY]])('CS6 %s, over a copy saved in this very candle: shown before any answer', async (m, at) => {
  const p = await pressed(at, ['5'], { saved: true, ago: 60 })
  await watch(ANSWER_MS - 40)
  expect([p.shown(), p.first()?.charts[0].last]).toEqual([B, last('5', at)])
})

it('CS6 CONTROL Saturday, with the switch off: the old copy is shown before any answer, and short', async () => {
  const p = await pressed(SATURDAY, ['5'], { saved: true, on: false })
  await watch(ANSWER_MS - 40)
  expect([p.shown(), p.first()?.charts[0].last < last('5', SATURDAY)]).toEqual([B, true])
})

it.each([['Wed 12:02', NOON], ['Sat 12:02', SATURDAY]].flatMap(([m, at]) => [true, false].map((ahead) => [m, ahead, at])))('CS7 %s, the server\'s own copy is hours old (asked ahead: %s): the first picture is whole', async (m, ahead, at) => {
  const p = await pressed(at, ['5'], { aged: true, ahead })
  expect([p.inPress, p.shown()]).toEqual([false, A])
  await watch(1700)
  expect([p.shown(), p.first()?.charts[0].last, ahead ? p.ms() <= ANSWER_MS + 40 : p.ms() >= 1400 && p.ms() <= 1600]).toEqual([B, last('5', at), true])
  await advance(3000)
  expect([...new Set(p.log.filter((f) => f.charts[0].shown === B).map((f) => f.charts[0].last))], 'no finished candle came in after it').toEqual([last('5', at)])
})

it('CS7 CONTROL Saturday, asked ahead, with the switch off: in the press\'s own commit, hours short, and filled in after it', async () => {
  const p = await pressed(SATURDAY, ['5'], { aged: true, ahead: true, on: false })
  expect([p.inPress, last('5', SATURDAY) - p.first().charts[0].last]).toEqual([true, 84 * 300])
  await advance(3000)
  expect(p.log.at(-1).charts[0].last).toBe(last('5', SATURDAY))
})
