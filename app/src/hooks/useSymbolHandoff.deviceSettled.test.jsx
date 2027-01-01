// A SWITCH AT NIGHT TO A NAME WHOSE LAST TRADE WAS HOURS BEFORE THE CLOSE (2026-12-31, `uct.press.offHours`; prefetch `_deviceSettled`). The
// device's copy landed, the history files' older candles joined it, everything the chart draws was in the page, and the switch waited 0.5 to
// 2.2 s more for the server to say it again. Through the REAL switch and the REAL chart rule, the real store and facade, over a device that
// answers in 30 ms (at once for a copy it read in the last 20 s, like the client: deviceStore/client SYNC_CACHE_TTL_MS), history files that
// answer in 40, and a server that answers when told to. All prices are synthetic.
//   DS1 pressed with nothing held, in the evening and just after midnight, 5m and 1h: shown with its whole view as soon as both are there, and the
//       answer that lands later changes no candle. CONTROL: with the switch off the old name stays until the server's answer
//   DS2 both had come more than 20 s before the press: the name in the press's own commit, nothing asked before it. CONTROL: with the switch
//       off it waits for the device to be read again
//   DS3 a linked group, 5m + 1h, pressed with nothing held: both in one frame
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
const { SYNC_CACHE_TTL_MS } = await import('../data/deviceStore/client')
const { _resetPrefetchForTests, deviceWarm } = await import('../data/barStore/prefetch')
const { fakeCandle, fakePrices } = await import('../data/barStore/testing/fakeFeeds')
const { et, steady, rowsOf } = await import('../data/barStore/testing/quietMarket')
const { turnAnswer, pastRows } = await import('../data/barStore/testing/turnMarket')
const { useBarSnapshotBars } = await import('../components/chart/useBarSnapshotBars')
const { __setPressOffHoursForTests } = await import('../components/chart/pressSwitch')
const useSymbolHandoff = (await import('./useSymbolHandoff')).default
const { __resetHandoffGroupsForTests } = await import('./handoffGroups')
const { keyOf } = await import('../data/barStore/types')

const DAY = '2026-11-18', NEXT = '2026-11-19'
/** B's last trade of the day is at 14:10, A's at the close. */
const TODAY = { BBB: steady(et(DAY, 9, 30), et(DAY, 14, 10)), AAA: steady(et(DAY, 9, 30), et(DAY, 15, 59)) }
const NEED = 600, OWN = 300                                    // the rows of a view; the older ones a device copy holds
const READ_MS = 30, LAKE_MS = 40
const NO_IO = { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} }

function world() {
  const pending = [], asked = []
  const request = (url) => new Promise((resolve) => { const m = /^\/api\/bars\/(\w+)\?tf=(\w+)\b/.exec(String(url)); asked.push(m?.[1]); pending.push({ sym: m?.[1], tf: m?.[2], resolve }) })
  const through = et(DAY, 16)
  const hit = (s, tf) => (s !== 'BBB' ? null : { rows: [...pastRows(tf, DAY).slice(-OWN), ...rowsOf(TODAY.BBB, tf)], through, savedAt: through * 1000, formingT: null })
  const olderBars = async (key, beforeT, { bars = 2000 } = {}) => {
    await new Promise((resolve) => setTimeout(resolve, LAKE_MS))
    const all = pastRows(/_(\w+)$/.exec(key)[1], DAY).filter((b) => b.t < beforeT)
    return key.startsWith('BBB') ? { bars: all.slice(-bars), ...(bars >= all.length ? { complete: true } : {}) } : { bars: [], complete: true }
  }
  const readAt = new Map()
  const device = {
    peek: (s, tf) => (Date.now() - (readAt.get(s + tf) ?? -Infinity) < SYNC_CACHE_TTL_MS ? hit(s, tf) : null),
    read: async (s, tf) => { if (!device.peek(s, tf)) { await new Promise((resolve) => setTimeout(resolve, READ_MS)); readAt.set(s + tf, Date.now()) } return hit(s, tf) },
  }
  const store = createBarStore({
    request, device, history: { olderBars, prime: () => {}, hasSymbol: async (s) => s === 'BBB' },
    candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), io: NO_IO,
  })
  S.store = store
  const answer = (sym) => { for (const r of pending.splice(0)) { if (r.sym === sym) r.resolve(turnAnswer(sym, TODAY[sym], r.tf, Date.now(), { past: pastRows(r.tf, DAY) })); else pending.push(r) } }
  return {
    store, answer, asked,
    /** What the page does ahead of the press: the device's copy, then the history files' older candles. */
    async ahead(tf) {
      const key = keyOf({ sym: 'BBB', tf })
      deviceWarm('BBB', tf, { showExtended: false })
      await advance(READ_MS + 5)
      expect(store.peek(key), 'NON-VACUITY: the device copy, short of the view').toMatchObject({ source: 'device', restSeen: false })
      expect(store.peek(key).bars.length).toBeLessThan(NEED)
      store.lakeSeed(key, { awaited: true })
      await advance(LAKE_MS + 20)
      this.joined(tf)
    },
    /** NON-VACUITY: the device's candles and the history files' are there, and no answer. The entry has the last joiner's name: the history
     *  files' until a chart is on it (`shown`), whose own read of the device joins once more. */
    joined(tf, shown = false) {
      const s = store.peek(keyOf({ sym: 'BBB', tf }))
      expect(s, 'the history files joined the device copy').toMatchObject({ source: shown ? 'device' : 'lake', deviceRows: true, restSeen: false })
      expect(s.bars.length).toBeGreaterThanOrEqual(NEED)
    },
  }
}
const ref = (v = null) => ({ current: v })
const NOOP = () => {}, NULLF = () => null, FALSEF = () => false, TRUEF = () => true, INST = async () => null
const chartParams = (sym, tf, refs) => ({
  sym, resolvedTf: tf, _barsTf: tf, _econId: null, showExtended: false, isIntraday: true, breadthSeries: false, replayCutoff: null, compareSymbol: null,
  backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: TRUEF, _gridQ: '', instFetcher: INST,
  _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false, _setIntradayDeepArmed: NOOP, _developingBarISO: NULLF,
  _effLivePrice: NULLF, _intradayDeepBackfillEnabled: FALSEF, _intradaySmoothSwitchEnabled: FALSEF, ...refs,
})
function Chart({ sym, tf, group, i, slots, log, w }) {
  const shown = useSymbolHandoff(sym, tf, { showExtended: false, group })
  const refs = useRef(null)
  if (!refs.current) {
    refs.current = {
      axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(), activeTfRef: ref(tf), _onScreenSrcRef: ref(),
      tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false), _storeDevRef: ref(), _storeDevPaintRef: ref(NOOP),
    }
  }
  const { bars } = useBarSnapshotBars(chartParams(shown, tf, refs.current))
  slots[i] = { shown, n: bars?.length ?? 0, view: JSON.stringify(bars?.slice(-NEED).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]) ?? null) }
  useLayoutEffect(() => { log.push({ charts: slots.map((x) => ({ ...x })), asked: w.asked.filter((s) => s === 'BBB').length }) })
  return null
}
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function board(w, tfs, group = null) {
  const slots = tfs.map(() => null), log = []
  const el = (sym) => <>{tfs.map((tf, i) => <Chart key={tf} sym={sym} tf={tf} group={group} i={i} slots={slots} log={log} w={w} />)}</>
  const h = render(el('AAA'))
  await advance(5)
  await act(async () => { w.answer('AAA'); await vi.advanceTimersByTimeAsync(400) })
  const shown = () => log.at(-1).charts.map((c) => c.shown).join()
  expect(shown(), 'NON-VACUITY').toBe(tfs.map(() => 'AAA').join())
  return { h, log, shown, press: (sym) => act(() => { h.rerender(el(sym)) }), blanks: () => log.filter((f) => f.charts.some((c) => c.shown === 'BBB' && c.n === 0)).length }
}
function start(at, on) {
  __setPressOffHoursForTests(on)
  _resetPrefetchForTests(); __resetHandoffGroupsForTests()
  vi.setSystemTime(at * 1000)
  return world()
}

beforeEach(() => { vi.useFakeTimers(); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { S.store?.dispose(); __setPressOffHoursForTests(null); localStorage.removeItem('barspack.version'); vi.useRealTimers() })

const NIGHT = [['5', '22:07', et(DAY, 22, 7)], ['60', '22:07', et(DAY, 22, 7)], ['5', '00:02', et(NEXT, 0, 2)], ['60', '00:20', et(NEXT, 0, 20)]]
describe('a switch at night onto a device copy the history files joined', () => {
  it.each(NIGHT)('DS1 %sm at %s, nothing held at the press', async (tf, _, at) => {
    for (const on of [false, true]) {
      const w = start(at, on)
      const b = await board(w, [tf])
      b.press('BBB')
      await advance(READ_MS + LAKE_MS + 60)
      w.joined(tf, on)
      expect(b.shown(), on ? 'on' : 'off').toBe(on ? 'BBB' : 'AAA')
      const drawn = b.log.at(-1).charts[0].view
      if (on) expect(b.log.find((x) => x.charts[0].shown === 'BBB').charts[0].n, 'its whole view in its first frame').toBeGreaterThanOrEqual(NEED)
      await act(async () => { w.answer('BBB'); await vi.advanceTimersByTimeAsync(700) })
      expect([b.shown(), b.blanks()]).toEqual(['BBB', 0])
      if (on) {
        expect(w.store.peek(keyOf({ sym: 'BBB', tf })).restSeen, 'NON-VACUITY: answered').toBe(true)
        expect(b.log.at(-1).charts[0].view).toBe(drawn)
      }
      b.h.unmount(); w.store.dispose()
    }
  })

  it.each(NIGHT)('DS2 %sm at %s, both had come well before the press', async (tf, _, at) => {
    for (const on of [false, true]) {
      const w = start(at, on)
      const b = await board(w, [tf])
      await w.ahead(tf)
      await advance(SYNC_CACHE_TTL_MS)
      w.joined(tf)
      b.press('BBB')
      await advance(READ_MS - 10)
      expect(b.shown(), on ? 'on' : 'off').toBe(on ? 'BBB' : 'AAA')
      if (on) {
        const f = b.log.find((x) => x.charts[0].shown === 'BBB')
        expect(f.charts[0].n, 'its whole view').toBeGreaterThanOrEqual(NEED)
        expect(f.asked, 'before any request').toBe(0)
      }
      b.h.unmount(); w.store.dispose()
    }
  })

  it('DS3 a linked group, 5m + 1h: both in one frame', async () => {
    const w = start(et(DAY, 22, 7), true)
    const b = await board(w, ['5', '60'], 'charts:A')
    b.press('BBB')
    await advance(READ_MS + LAKE_MS + 60)
    w.joined('5', true); w.joined('60', true)
    expect(b.shown()).toBe('BBB,BBB')
    expect(b.log.every((f) => f.charts[0].shown === f.charts[1].shown), 'never one chart ahead of the other').toBe(true)
    expect(b.blanks()).toBe(0)
  })
})
