// ⭐ (2026-12-19, the `daily-hold` route: 105 of the >150 ms switches; a D device copy behind the paint frontier refused by
// every daily rule while the switch waited ~2 s for the server to send the same bars) A DEVICE D COPY PROVABLY THE SERVER'S
// WHOLE DAILY NOW PAINTS AT ONCE, and every daily rule agrees on it (barStore/status.deviceDayProvenOf, the one exemption):
// the chart's local daily verdict (useBarSnapshotBars `_dailyLocalRefused`), the switch's (prefetch.dailyCopyRefused), the
// device rule (prefetch.deviceVerdict / deviceRefusalOf) and the store's status. Through the real hook over a real store
// whose device hands the words exactly as deviceStore/source.js does (`seedAsof`, `noDayRow`).
//   P1 Saturday, a quiet name (last row Thursday) in a pack as of Friday: painted at once, no answer; the pack as of
//      Thursday is refused by all four, and the chart waits for the answer
//   P2 mid-session, the server's own "no row today", said 20 s ago: painted at once; without the word, or said 200 s ago,
//      refused by all four
//   P3 after the close (17:30 ET), the word said 20 s ago: painted at once (the device rule's whole-day stamp is not reached
//      until 19:00 ET); 200 s ago: refused
//   P4 another local copy landing takes the words away; an invalidate does too; the device's next copy says them again
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { createPrefetch } from '../../data/barStore/prefetch'
import { keyOf, ACTION, STATUS } from '../../data/barStore/types'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

const S = vi.hoisted(() => ({ store: null }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const { useBarSnapshotBars } = await import('./useBarSnapshotBars')

const SYM = 'QUIET'
const DAY = 86400
const N = 400
const GOOD = 57, ANSWER = 77                                     // the close of the third newest bar: device copy, server answer
const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)   // EST
const dayUnix = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000
const rows = (last, c) => Array.from({ length: N }, (_, i) => ({ t: dayUnix(last) - (N - 1 - i) * DAY, o: 50, h: 60, l: 40, c: i === N - 3 ? c : 50, v: 100 }))
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

/** The device's D copy ends on `last`, complete through `through`, with the words `seedAsof` / `noDayRow` (source.js `_hit`). */
function world({ last, through, seedAsof = null, noDayRow = null }) {
  const pending = []
  const request = vi.fn((url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject })))
  const hit = (tf) => {
    if (tf !== 'D') return null
    const r = rows(last, GOOD)
    return { n: N, rows: r, through, savedAt: through * 1000, lastT: r[N - 1].t, seedAsof, noDayRow }
  }
  const dev = { packsHere: () => true, peek: vi.fn(() => null), read: vi.fn((s, tf) => new Promise((r) => setTimeout(() => r(hit(tf)), 5))) }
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
    const bars = rows(last, ANSWER)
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
  const closes = (b) => (b || []).map((x) => x.c)
  /** the distinct sets handed to the chart (GOOD the device's, ANSWER the server's) */
  const paints = () => { const out = []; for (const b of seen) { const k = b?.length ? closes(b).find((c) => c === GOOD || c === ANSWER) ?? 'other' : null; if (out.at(-1) !== k && (k != null || out.length)) out.push(k) } return out }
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

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { try { S.store?.dispose?.() } catch { /* */ } S.store = null; vi.useRealTimers() })

describe('a device D copy behind the frontier', () => {
  it('P1 Saturday: the pack as of Friday proves a quiet name; as of Thursday it does not', async () => {
    vi.setSystemTime(et('2026-12-12', 13))
    const fri = dayUnix('2026-12-11') + DAY
    expect(await rules(world({ last: '2026-12-10', through: fri, seedAsof: '2026-12-11' })))
      .toEqual([STATUS.CONTEXT, false, true, [GOOD]])
    const w = world({ last: '2026-12-10', through: fri - DAY, seedAsof: '2026-12-10' })
    expect(await rules(w), 'a pack one session old').toEqual([STATUS.PROVISIONAL, true, false, []])
    // the control's chart then paints the server's answer, never the device's
    const c = chart()
    await wait(40)
    await w.answer()
    expect(c.paints()).toEqual([ANSWER])
    c.unmount()
  })

  it('P2 mid-session: a fresh "no row today" proves it; no word, or a stale one, does not', async () => {
    const now = et('2026-12-09', 11, 36)
    vi.setSystemTime(now)
    const base = { last: '2026-12-08', seedAsof: '2026-12-08' }
    expect(await rules(world({ ...base, through: now / 1000 - 20, noDayRow: '2026-12-09' }))).toEqual([STATUS.CONTEXT, false, true, [GOOD]])
    expect(await rules(world({ ...base, through: now / 1000 - 20 })), 'no word').toEqual([STATUS.PROVISIONAL, true, false, []])
    const stale = await rules(world({ ...base, through: now / 1000 - 200, noDayRow: '2026-12-09' }))
    expect(stale.slice(1), 'a word 200 s old').toEqual([true, false, []])
  })

  it('P3 after the close: a fresh word proves it before the device rule\'s whole-day stamp; a stale one does not', async () => {
    const now = et('2026-12-09', 17, 30)
    vi.setSystemTime(now)
    const base = { last: '2026-12-08', seedAsof: '2026-12-08', noDayRow: '2026-12-09' }
    expect(await rules(world({ ...base, through: now / 1000 - 20 }))).toEqual([STATUS.CONTEXT, false, true, [GOOD]])
    expect((await rules(world({ ...base, through: now / 1000 - 200 }))).slice(1)).toEqual([true, false, []])
  })

  it('P4 another local copy takes the words away, an invalidate too; the device\'s next copy says them again', async () => {
    vi.setSystemTime(et('2026-12-12', 13))
    const w = world({ last: '2026-12-10', through: dayUnix('2026-12-11') + DAY, seedAsof: '2026-12-11' })
    await rules(w)
    const reg = w.store.registry
    expect(w.store.peek(w.key)).toMatchObject({ deviceSeedAsof: '2026-12-11', deviceNoDayRow: null })
    // a saved copy that joins three OLDER days onto the device's rows (its newest five rows are the device's own, bar for bar)
    const dev = rows('2026-12-10', GOOD)
    const older = [3, 2, 1].map((k) => ({ ...dev[0], t: dev[0].t - k * DAY }))
    reg.dispatch(w.key, { type: ACTION.IDB_HIT, key: w.key, gen: reg.getSnapshot(w.key).gen, payload: { sym: SYM, bars: [...older, ...dev.slice(0, 5)], saved_at: Date.now() - 60e3 } })
    const s = w.store.peek(w.key)
    expect(s.deviceRows, 'NON-VACUITY: the device rows stay').toBe(true)
    expect([s.deviceSeedAsof, s.deviceNoDayRow, w.pf.dailyCopyRefused(SYM, 'D')]).toEqual([null, null, true])
    reg.dispatch(w.key, { type: ACTION.DEVICE_HIT, key: w.key, gen: reg.getSnapshot(w.key).gen, payload: { sym: SYM, bars: rows('2026-12-10', GOOD), through: dayUnix('2026-12-11') + DAY, seed_asof: '2026-12-11', no_day_row: null } })
    expect([w.store.peek(w.key).deviceSeedAsof, w.pf.dailyCopyRefused(SYM, 'D')]).toEqual(['2026-12-11', false])
    reg.dispatch(w.key, { type: ACTION.INVALIDATE, key: w.key, reason: 'test' })
    expect(w.store.peek(w.key).deviceSeedAsof ?? null).toBe(null)
  })
})
