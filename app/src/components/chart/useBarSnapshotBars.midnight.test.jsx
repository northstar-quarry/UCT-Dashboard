// A TIMEFRAME PRESS JUST AFTER MIDNIGHT (2026-12-31, `uct.press.offHours`; utils/marketSession expectedLatestCompletedBar). For as long as the
// new day's first bucket ran, the clock named a candle of yesterday's 23:xx the newest finished one, so a copy whole to the close was held for
// the server: 12 of the 26 presses at that hour in the run of 12-31, 0.2 to 4.4 s. Through the real hook, store and facade, off synthetic prices.
//   N1 a copy the server answered (that request long settled), a device copy an answer joined, a device copy alone: each is shown in the
//      press's own render, and the answer that lands after it changes no candle and adds none. CONTROL: with the switch off it is held
//   N2 the same after a weekend with a holiday (Mon 01-04) and after Thanksgiving; on a day without a session nothing was held before either
//   N3 a copy the server proved only up to half past three, or a device copy that ends there: held for the answer, as all night
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { createPrefetch } from '../../data/barStore/prefetch'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { et, steady, rowsOf, answerOf } from '../../data/barStore/testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../../data/deviceStore/extHours'
import { isRthBar } from './barTime'
import { __setPressOffHoursForTests } from './pressSwitch'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'QQ', ANSWER_MS = 400
const keyFor = (tf, ext) => `${SYM}_${tf === '60' && ext ? '60e' : tf}`
/** A minute's trade from 04:00 to 20:00 of `day`, as far as `upto`. */
const market = (day, upto = Infinity) => steady(et(day, 4), et(day, 19, 59)).filter(([t]) => t < upto)

/** `last`: the newest session; `short`: { tf, to }: what the server first answers for `tf`, and what the device holds of it, ends at `to`;
 *  `device`: does it hold anything. */
function world({ ext, last, short, device }) {
  let served = short
  const request = vi.fn((url) => new Promise((resolve, reject) => setTimeout(() => {
    const u = String(url), tf = /[?&]tf=(\w+)/.exec(u)?.[1]
    if (!u.startsWith('/api/bars/')) { reject(new Error('not in this rail')); return }
    const at = Math.floor(Date.now() / 1000), to = served?.tf === tf ? served.to : null
    resolve(answerOf(SYM, market(last, to ?? Infinity), tf === '60' && ext ? '60e' : tf, at, to ? { tail: 'unverified', over: { verified_through: to } } : {}))
  }, ANSWER_MS)))
  const hit = (s, slot) => {
    if (!device || s !== SYM || !['1', '5', '15', '30', '60'].includes(slot)) return null
    const through = short?.tf === slot ? short.to : et(last, 16)
    const rows = rowsOf(market(last), slot, { upto: through, rth: true })
    return { rows, n: rows.length, through, savedAt: through * 1000, formingT: null }
  }
  S.store = createBarStore({
    request, device: { peek: hit, read: async (s, slot) => hit(s, slot) }, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  const pf = createPrefetch({ store: S.store, tickerMeta: () => {}, extended: () => ext })
  const go = (to) => act(async () => { await vi.advanceTimersByTimeAsync(Math.max(0, to * 1000 - Date.now())) })
  return {
    request, go, whole: () => { served = null },
    async device(tf) {
      await act(async () => { S.store.persist.hydrate(keyFor(tf, ext), { urgent: true }).catch(() => {}); await vi.advanceTimersByTimeAsync(20) })
      expect(S.store.peek(keyFor(tf, ext)), 'NON-VACUITY: the device copy is held').toMatchObject({ deviceRows: true, restSeen: false })
    },
    /** One read that nothing waits on: its record is gone once it has settled. */
    async answered(tf, joined) {
      const key = keyFor(tf, ext)
      const off = joined ? S.store.subscribe(key, () => {}, { session: 'rth' }) : (pf.prefetch([key], { priority: 'urgent' }), () => {})
      await go(Date.now() / 1000 + 1)
      off()
      expect(S.store.peek(key), 'NON-VACUITY: the server answered').toMatchObject({ restSeen: true })
    },
  }
}
function params(over) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: SYM, _econId: null, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 600, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
    ...over,
  }
}

/** The timeframe pressed -> [the one on screen, when in the new day's first bucket] */
const PRESS = { 1: ['15', 0, 40], 5: ['15', 3, 10], 15: ['5', 10, 0], 30: ['5', 20, 0], 60: ['5', 40, 0] }
const newest = (last, tf, ext) => rowsOf(market(last), tf === '60' && ext ? '60e' : tf, { rth: !ext }).at(-1).t

/** `from` is on screen since the evening of `last`, or of the day before `day`; `tf` is held as `held` says, and pressed after midnight. */
async function press(tf, held, { on, ext = false, last = '2026-12-30', day = '2026-12-31', short = null } = {}) {
  __setPressOffHoursForTests(on)
  const [from, mm, ss] = PRESS[tf]
  vi.setSystemTime((et(day, 0) - 600) * 1000)
  _resetExtHours({ on: ext, account: ext })
  const w = world({ ext, last, short, device: held !== 'answered' })
  const p = params({ resolvedTf: from, _barsTf: from, showExtended: ext, activeTfRef: { current: from } })
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  await w.go(et(day, 0) - 590)
  h.rerender(p)
  const shown = h.result.current.bars
  expect(shown?.length, 'NON-VACUITY: the chart being left is on screen').toBeGreaterThan(0)
  if (held !== 'answered') await w.device(tf)
  await w.go(et(day, 0, 0, 5))
  if (held !== 'device') await w.answered(tf, held !== 'answered')
  const at = et(day, 0, mm, ss)
  await w.go(at)
  expect(S.store.network.answered(keyFor(tf, ext)), 'NON-VACUITY: nothing asks for it any more').toBe(false)
  const q = { ...p, resolvedTf: tf, _barsTf: tf, activeTfRef: { current: tf } }
  q._onScreenSrcRef.current = { sym: SYM, tf: from, ext, bars: shown }
  q._shownTfRef.current = { sym: SYM, tf: from }
  h.rerender(q)
  const rows = () => h.result.current.bars?.filter((b) => ext || isRthBar(b.t)).map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]) ?? null
  return {
    w, at, rows, asked: () => w.request.mock.calls.length,
    held: () => !h.result.current.bars?.length,
    last: () => rows()?.at(-1)?.[0] ?? null,
    async later() {   // the chart as drawn, and its own answer
      q._shownTfRef.current = { sym: SYM, tf }; q._onScreenSrcRef.current = { sym: SYM, tf, ext, bars: h.result.current.bars }
      h.rerender(q)
      await w.go(at + 5)
      h.rerender(q)
    },
    end() { h.unmount(); S.store.dispose() },
  }
}

beforeEach(() => { memClear(); vi.useFakeTimers() })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); _resetExtHours(); __setPressOffHoursForTests(null) })

const KINDS = ['answered', 'device, then answered', 'device']
const TFS = ['1', '5', '15', '30', '60']

describe.each(KINDS)('N1 a timeframe press in the first bucket after midnight, the copy: %s', (kind) => {
  it.each(TFS)('%sm: shown at the press, and the later answer changes nothing; with the switch off it is held', async (tf) => {
    const off = await press(tf, kind, { on: false })
    expect(off.held(), 'CONTROL').toBe(true)
    off.end()
    const on = await press(tf, kind, { on: true })
    expect([on.held(), on.last()]).toEqual([false, newest('2026-12-30', tf, false)])
    const rows = on.rows(), asked = on.asked()
    await on.later()
    expect(on.asked(), 'NON-VACUITY: the shown chart asked').toBeGreaterThan(asked)
    expect(S.store.peek(keyFor(tf, false)).restSeen, 'NON-VACUITY: ...and was answered').toBe(true)
    expect(on.rows()).toEqual(rows)
  })
})

it.each(['1', '5', '15', '30'])('N1 with extended hours, %sm', async (tf) => {
  const off = await press(tf, 'answered', { on: false, ext: true })
  expect(off.held(), 'CONTROL').toBe(true)
  off.end()
  const on = await press(tf, 'answered', { on: true, ext: true })
  expect([on.held(), on.last()]).toEqual([false, newest('2026-12-30', tf, true)])
})

describe.each([['2026-12-31', '2027-01-04', true], ['2026-11-25', '2026-11-27', true], ['2026-12-31', '2027-01-01', false], ['2026-12-31', '2027-01-02', false]])('N2 the last session %s, pressed on %s', (last, day, was) => {
  it.each([['5', 'answered'], ['5', 'device'], ['60', 'answered'], ['60', 'device']])('%sm, %s: shown at the press', async (tf, kind) => {
    const off = await press(tf, kind, { on: false, last, day })
    expect(off.held(), 'with the switch off').toBe(was)
    off.end()
    const on = await press(tf, kind, { on: true, last, day })
    expect([on.held(), on.last()]).toEqual([false, newest(last, tf, false)])
  })
})

describe.each(KINDS)('N3 a copy that is not proved to the close: %s', (kind) => {
  it.each(['5', '60'])('%sm: held for the answer, which then brings the missing candles', async (tf) => {
    const a = await press(tf, kind, { on: true, short: { tf, to: et('2026-12-30', 15, 30) } })
    expect(a.held()).toBe(true)
    const had = S.store.peek(keyFor(tf, false)).bars.at(-1).t
    a.w.whole()
    await a.w.go(a.at + 30)
    expect([had < newest('2026-12-30', tf, false), S.store.peek(keyFor(tf, false)).bars.at(-1).t >= newest('2026-12-30', tf, false)]).toEqual([true, true])
  })
})
