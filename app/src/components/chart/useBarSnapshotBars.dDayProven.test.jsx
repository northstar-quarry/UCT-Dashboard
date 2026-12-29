// ⭐ (2026-12-29: 5 of 75 cold misses of the scorecard, a daily copy that ends before the last session because the ticker did
// not trade in it) A DEVICE D COPY THE BUILD NAMED THE SERVER'S WHOLE DAILY PAINTS AT ONCE, and every daily rule agrees on it
// (barStore/status.deviceDayProvenOf, the one exemption): the chart's local daily verdict (useBarSnapshotBars
// `_dailyLocalRefused`), the switch's (prefetch.dailyCopyRefused), the device rule (prefetch.devicePaints), the typed warm and
// the store's status. Through the real hook over a real store whose device hands the word as deviceStore/source.js does (`dayOk`).
//   P1 before the open: the named copy is painted, no answer needed; the same copy with no word is refused by every rule and
//      the chart waits for the answer (today's behaviour)
//   P2 09:30 ET: the word proves nothing any more, for a switch that lands then
//   P3 the answer lands on a painted named copy: the same candles, no second picture
//   P4 a typed name: 'cache' for a named copy
//   P5 this browser's key, or the server's chart-speed kill at the page's load: the copies carry the mark, and the page is the one it is
//      without it: the same entry, the same answers of every rule, a typed name asked for
//   P6 the kill reaches an open page that holds a named copy: refused by every rule from then on
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { createPrefetch } from '../../data/barStore/prefetch'
import { keyOf, STATUS } from '../../data/barStore/types'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { DATE_COVER_MAX } from '../../utils/barsBackfill'
import { PRESS_DAY_MARK_KEY, __setPressDayMarkForTests } from './pressSwitch'
import { CHART_SPEED_COOKIE, deviceStoreKilledNow, __resetChartSpeedForTests } from '../../lib/chartSpeed'
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'QADR'
const DAY = 86400
const N = 400
const GOOD = 57, ANSWER = 77                                     // the close of the third newest bar: device copy, server answer
const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)   // EST
const dayUnix = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000
const rows = (last, c, n = N) => Array.from({ length: n }, (_, i) => ({ t: dayUnix(last) - (n - 1 - i) * DAY, o: 50, h: 60, l: 40, c: i === n - 3 ? c : 50, v: 100 }))
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const TUE = '2026-12-08', WED = '2026-12-09', THU = '2026-12-10'

/** The device's D copy of a pack as of Wednesday: it ends on Tuesday; `dayOk` its word (source.js `_hit`). `held`: the device read
 *  it a moment ago, so the store's first look finds it in its own task (a copy of over 2,000 rows is built in later tasks). */
function world({ dayOk = null, answerClose = ANSWER, n = N, held = false } = {}) {
  const through = dayUnix(WED) + DAY
  const pending = []
  const request = vi.fn((url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject })))
  const hit = (tf) => {
    if (tf !== 'D') return null
    const r = rows(TUE, GOOD, n)
    return { n, rows: r, through, savedAt: through * 1000, lastT: r[n - 1].t, dayOk }
  }
  const dev = { packsHere: () => true, peek: vi.fn((s, tf) => (held ? hit(tf) : null)), read: vi.fn((s, tf) => new Promise((r) => setTimeout(() => r(hit(tf)), 5))) }
  const store = createBarStore({
    request, device: dev, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false,
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    io: {
      memPeekEntry: () => null, idbGet: async () => null,
      idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {},
    },
  })
  S.store = store
  const pf = createPrefetch({ store, tickerMeta: () => {}, now: () => Date.now(), seedable: () => false })
  const answer = () => act(async () => {
    const bars = rows(TUE, answerClose)
    for (const r of pending.splice(0)) r.resolve({ ticker: SYM, tf: 'D', bars, contract: 1, cache_key: `b1:${SYM}:D`, series_rev: 9, history_rev: 5, tail_status: 'verified', developing: null })
    await vi.advanceTimersByTimeAsync(50)
  })
  return { store, pf, dev, request, answer, key: keyOf({ sym: SYM, tf: 'D' }) }
}
const ref = (v = null) => ({ current: v })
const params = () => ({
  sym: SYM, resolvedTf: 'D', _barsTf: 'D', _econId: null, showExtended: false, isIntraday: false, breadthSeries: false, replayCutoff: null,
  compareSymbol: null, backgroundWarm: false, deepWarm: false, barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '',
  instFetcher: vi.fn(), _pinnedFull: false, _overlayActive: false, barCount: 300, axisWidthRatchetRef: ref(0), barsMutateRef: ref(),
  _timingIdRef: ref(), activeTfRef: ref('D'), _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
  _developingBarISO: () => null, _effLivePrice: () => null, _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
  _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
})
function chart() {
  const seen = []
  const h = renderHook((q) => { const r = useBarSnapshotBars(q); seen.push(r.bars); return r }, { initialProps: params() })
  /** the distinct sets handed to the chart (GOOD the device's, ANSWER the server's) */
  const paints = () => {
    const out = []
    for (const b of seen) {
      const k = b?.length ? b.map((x) => x.c).find((c) => c === GOOD || c === ANSWER) ?? 'other' : null
      if (k != null && out.at(-1) !== k) out.push(k)
    }
    return out
  }
  return { ...h, paints }
}
/** Every daily rule's answer on the entry the device's copy made, before any answer: [status, switch refuses, device paints, chart paints]. */
async function rules(w) {
  const c = chart()
  await wait(40)
  expect(w.dev.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
  const s = w.store.peek(w.key)
  expect(s?.deviceRows, 'NON-VACUITY: the device copy is held').toBe(true)
  expect(s.restSeen).toBe(false)
  const out = [s.status, w.pf.dailyCopyRefused(SYM, 'D'), w.pf.devicePaints(SYM, 'D'), c.paints()]
  c.unmount()
  return out
}

/** This page load's switches: read again. */
const reload = () => { __resetChartSpeedForTests(); __setPressDayMarkForTests(null) }
const kill = (on) => { document.cookie = on ? `${CHART_SPEED_COOKIE}=0` : `${CHART_SPEED_COOKIE}=; expires=Thu, 01 Jan 1970 00:00:00 GMT` }
/** A typed name: what the warm answered, and whether the server was asked. */
async function typed(w) {
  let got = 'waiting'
  w.pf.warmTypedSymbol(SYM, 'D')?.then((r) => { got = r })
  await wait(60)
  expect(w.store.peek(w.key)?.deviceRows, 'NON-VACUITY: the device copy is held').toBe(true)
  return [got, w.request.mock.calls.length > 0]
}
const whole = DATE_COVER_MAX.D + 100                             // (a shorter copy's older history is asked for either way)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { kill(false); localStorage.removeItem(PRESS_DAY_MARK_KEY); reload();  try { S.store?.dispose?.() } catch { /* */ } S.store = null; vi.useRealTimers() })

describe('a daily copy that ends before the last session', () => {
  it.each([['the evening its pack came out', WED, 23, 10], ['before the open', THU, 9, 28]])('P1 %s: painted when it is named, waited for when it is not', async (_n, day, hh, mm) => {
    vi.setSystemTime(et(day, hh, mm))
    expect(await rules(world({ dayOk: WED }))).toEqual([STATUS.CONTEXT, false, true, [GOOD]])
    const w = world()
    expect(await rules(w), 'no word: as before').toEqual([STATUS.PROVISIONAL, true, false, []])
    // the control's chart then paints the server's answer, never the device's rows
    const c = chart()
    await wait(40)
    await w.answer()
    expect(c.paints()).toEqual([ANSWER])
    c.unmount()
  })

  it('P2 from 09:30 the word proves nothing', async () => {
    vi.setSystemTime(et(THU, 9, 30))
    expect(await rules(world({ dayOk: WED }))).toEqual([STATUS.PROVISIONAL, true, false, []])
  })

  it('P3 the answer brings the same candles: nothing on the chart changes', async () => {
    vi.setSystemTime(et(THU, 7))
    const w = world({ dayOk: WED, answerClose: GOOD })
    const c = chart()
    await wait(40)
    expect(c.paints()).toEqual([GOOD])
    const shown = c.result.current.bars
    await w.answer()
    expect(w.store.peek(w.key).restSeen, 'NON-VACUITY: the answer landed').toBe(true)
    expect(c.paints()).toEqual([GOOD])
    expect(c.result.current.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v])).toEqual(shown.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]))
    c.unmount()
  })

  it('P4 typed: a named copy is enough, one with no word is asked for', async () => {
    vi.setSystemTime(et(THU, 7))
    expect(await typed(world({ dayOk: WED, n: whole, held: true }))).toEqual(['cache', false])
    expect(await typed(world({ n: whole, held: true }))).toEqual(['waiting', true])
  })

  it.each([
    ["this browser's key", () => localStorage.setItem(PRESS_DAY_MARK_KEY, '0')],
    ["the server's chart-speed kill", () => kill(true)],
  ])('P5 off by %s: the page is the one without the mark', async (_n, off) => {
    vi.setSystemTime(et(THU, 7))
    /** What a chart opened now holds and shows before any answer. */
    const opened = async (o) => {
      vi.setSystemTime(et(THU, 7))
      const w = world(o)
      const c = chart()
      await wait(40)
      const s = w.store.peek(w.key)
      const out = { entry: { ...s }, marked: 'deviceDayOk' in s, rules: [s.status, w.pf.dailyCopyRefused(SYM, 'D'), w.pf.devicePaints(SYM, 'D'), c.paints()] }
      c.unmount()
      w.store.dispose()
      return out
    }
    const on = await opened({ dayOk: WED })
    expect([on.marked, on.rules], 'NON-VACUITY: on, the mark is believed').toEqual([true, [STATUS.CONTEXT, false, true, [GOOD]]])
    const today = await opened({})
    off(); reload()
    const now = await opened({ dayOk: WED })
    expect(now).toEqual(today)
    expect(now).toMatchObject({ marked: false, rules: [STATUS.PROVISIONAL, true, false, []] })
    vi.setSystemTime(et(THU, 7))
    expect(await typed(world({ dayOk: WED, n: whole, held: true }))).toEqual(['waiting', true])
  })

  it('P6 the kill reaches an open page', async () => {
    vi.setSystemTime(et(THU, 7))
    const w = world({ dayOk: WED })
    const c = chart()
    await wait(40)
    expect([w.pf.dailyCopyRefused(SYM, 'D'), w.pf.devicePaints(SYM, 'D')], 'NON-VACUITY: believed').toEqual([false, true])
    kill(true)
    expect(deviceStoreKilledNow(), "the device client's beat reads the cookie").toBe(true)
    await wait(5)
    expect([w.pf.dailyCopyRefused(SYM, 'D'), w.pf.devicePaints(SYM, 'D')]).toEqual([true, false])
    c.unmount()
  })
})
