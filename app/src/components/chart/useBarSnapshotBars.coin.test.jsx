// A TIMEFRAME PRESS ON A COIN AT NIGHT AND AT THE WEEKEND (2026-12-31, `uct.press.offHours`; marketSession ALL_DAY). By the stocks' clock nothing was
// forming then, no proof was ever there (a coin's server gives none), and nothing was asked ahead: every press waited for the server. Now
// it is judged as at noon. Through the real hook, store and facade, over a coin's server that answers in 100 ms. All prices are synthetic.
//   CT1 the other timeframes the chart names (keepTails) are asked in each candle, so a press soon after shows the new one in its own render,
//       with every finished candle: 21:02, 00:03, Saturday noon, Monday 03:02, as on Wednesday at noon. CONTROL: with the switch off it is held
//   CT2 a timeframe read three candles ago and not asked since: held for its one answer, and then whole; never shown short
//   CT3 a copy the page kept alive and that nothing has fed for three candles (`network.answered` still says yes): held as in CT2
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { createPrefetch } from '../../data/barStore/prefetch'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { NOON, NIGHTS, ANSWER_MS, COIN as SYM, NO_IO, coinTrades, coinAnswer, secs } from '../../data/barStore/testing/coinMarket'
import { memClear } from '../../utils/barsMemCache'
import { __setPressOffHoursForTests } from './pressSwitch'

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const VIEW = { showExtended: true }
/** The minute each of them is in (they are 40 s into it). */
const MOMENTS = [['Wed 12:02', NOON - 40], ...Object.entries(NIGHTS).map(([m, at]) => [m, at - 40])]
const lastOf = (tf, at) => at - (at % secs(tf)) - secs(tf)
const go = (to) => act(async () => { await vi.advanceTimersByTimeAsync(Math.max(0, to * 1000 - Date.now())) })

function params(over) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: SYM, _econId: null, isIntraday: true, showExtended: true,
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
/** The coin's `from` chart is on screen; `tf` was read `ago` candles of its own before `at` and is pressed at `at`. `named`: the chart keeps it current;
 *  `kept`: the network still calls the key answered. */
async function press(at, tf, { on = true, ago = 1, named = false, kept = false } = {}) {
  __setPressOffHoursForTests(on)
  const from = tf === '5' ? '15' : '5', start = at - ago * secs(tf), trades = coinTrades(at + 3600)
  vi.setSystemTime(start * 1000)
  S.store = createBarStore({
    request: (url) => new Promise((resolve) => setTimeout(() => resolve(coinAnswer(url, trades, Date.now())), ANSWER_MS)),
    device: { peek: () => null, read: async () => null }, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: NO_IO,
  })
  const pf = createPrefetch({ store: S.store, tickerMeta: () => {}, extended: () => true, random: () => 0 })
  const key = pf.keyFor(SYM, tf, VIEW)
  pf.prefetch([key], { priority: 'urgent' }).catch(() => {})
  await go(start + 1)
  expect(S.store.peek(key), 'NON-VACUITY: the timeframe was read').toMatchObject({ restSeen: true })
  if (kept) {
    vi.spyOn(S.store.network, 'answered').mockImplementation((k) => k === key)
    vi.spyOn(S.store.network, 'answeredTime').mockImplementation((k) => (k === key ? (start + 1) * 1000 : null))
  }
  await go(Math.max(start + 5, at - 100))            // (the chart on screen from here on: it asks once a second)
  const p = params({ resolvedTf: from, _barsTf: from, activeTfRef: { current: from } })
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  if (named) pf.keepTails(SYM, [tf], VIEW)
  await go(at)
  h.rerender(p)
  expect(h.result.current.bars?.length, 'NON-VACUITY: the chart being left is on screen').toBeGreaterThan(0)
  if (!named) expect(S.store.network.answered(key), 'NON-VACUITY: nothing asks for it any more').toBe(kept)
  const q = { ...p, resolvedTf: tf, _barsTf: tf, activeTfRef: { current: tf } }
  q._onScreenSrcRef.current = { sym: SYM, tf: from, ext: true, bars: h.result.current.bars }
  q._shownTfRef.current = { sym: SYM, tf: from }
  h.rerender(q)
  return {
    /** the newest finished candle the chart is handed, or null while it holds the old timeframe */
    last: () => h.result.current.bars?.findLast((b) => b.t + secs(tf) <= Date.now() / 1000)?.t ?? null,
    later: async (ms) => { await go(Date.now() / 1000 + ms / 1000); h.rerender(q) },
    end() { h.unmount(); S.store.dispose() },
  }
}

beforeEach(() => { memClear(); vi.useFakeTimers() })
afterEach(() => { S.store?.dispose(); vi.useRealTimers(); __setPressOffHoursForTests(null) })

describe.each(MOMENTS)('%s', (m, minute) => {
  // (pressed 7 s into a new minute: a 1-minute chart's tail is asked 4.5 s into it. The others were asked at 4.5 s into their own candle.)
  it('CT1 the 1-minute chart, named by the chart on screen: shown in the press\'s own render, whole', async () => {
    const at = minute + 7, a = await press(at, '1', { named: true, ago: 3 })
    expect(a.last()).toBe(lastOf('1', at))
    a.end()
    const off = await press(at, '1', { named: true, ago: 3, on: false })
    expect(off.last(), 'CONTROL: with the switch off').toBe(m === 'Wed 12:02' ? lastOf('1', at) : null)
  })

  it.each(['1', '5', '60'])('CT2 %sm, read three candles ago: held for its answer, then whole', async (tf) => {
    const at = minute + 40, a = await press(at, tf, { ago: 3 })
    expect(a.last(), 'never shown short').toBe(null)
    await a.later(ANSWER_MS + 50)
    expect(a.last()).toBe(lastOf(tf, at))
  })

  it('CT3 the 5-minute chart, kept alive for three candles and fed by nothing: held for its answer, then whole', async () => {
    const at = minute + 40, a = await press(at, '5', { ago: 3, kept: true })
    expect(a.last(), 'never shown short').toBe(null)
    await a.later(ANSWER_MS + 50)
    expect(a.last()).toBe(lastOf('5', at))
  })
})
