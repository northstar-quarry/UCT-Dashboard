// (2026-12-31, `uct.press.quietCopy`, data/barStore/prefetch `quietCopy`) A TIMEFRAME PRESS ONTO A TICKER THAT HAS NOT TRADED SINCE.
// Three market-hours runs: 40 presses in a Multi Chart cell waited 68 ms to 2.9 s for the server with the device's whole copy in hand,
// and no answer brought a newer candle. Through the real hook, the real store and the real rule; the server and the device are one market
// told twice (data/barStore/testing/quietMarket). The rule's own conditions, one by one: data/barStore/prefetch.quietCopy.test.js.
//   QC1 the device's copy alone, and one the server has answered since: shown in the press's own render. CONTROL: with the switch off
//       both are held for the answer
//   QC2 the answer that lands after it changes no candle and adds none
//   QC3 the page's price row names a trade since: held, until the answer
//   QC4 what was shown is not taken back while the chart is being drawn
//   QC5 the press's record names it
//   QC6 a copy too short for the view, its older candles on the way, is held as before; one that fills it is not
//   QC7 a copy the chart would draw without its last candle (its status is 'provisional') is held
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { et, steady, answerOf, rowsOf, endOf } from '../../data/barStore/testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../../data/deviceStore/extHours'
import { deviceDiagLog, clearDeviceDiag, DEVICE_DIAG_KEY } from '../../data/deviceStore/diag'
import { __setPressQuietCopyForTests } from './pressSwitch'

const S = vi.hoisted(() => ({ store: null, prices: {} }))
vi.mock('../../data/barStore/index', async (orig) => ({ ...(await orig()), getBarStore: () => S.store }))
vi.mock('../../hooks/livePriceStore', async (orig) => ({ ...(await orig()), getSnapshot: () => S.prices }))
const { viewKeyFor, keepTails } = await import('../../data/barStore/prefetch')
const { useBarSnapshotBars, __resetTfPressDiagForTests } = await import('./useBarSnapshotBars')

const FRI = '2026-11-20', ANSWER_MS = 400
let SYM = 'QQA', presses = 0   // (a ticker of its own for each press: the page remembers what it asked)
/** The `n` weekdays before the press's day, oldest first. */
const daysBack = (n) => { const out = []; for (let d = Date.parse(`${FRI}T12:00:00Z`) - 86400e3; out.length < n; d -= 86400e3) if (new Date(d).getUTCDay() % 6) out.unshift(new Date(d).toISOString().slice(0, 10)); return out }
/** Traded every minute from the open to 10:21, and in every candle of the `days` weekdays before (hours that are in the session in
 *  summer time too: the copy of 1h goes back that far). */
const market = (c, days = c.days) => [...daysBack(days).flatMap((d) => (c.ext ? steady(et(d, 5), et(d, 18), 60) : steady(et(d, 9, 30), et(d, 15, 55), 5))), ...steady(et(FRI, ...c.open), et(FRI, 10, 21))]
const REG = { ext: false, from: '15', to: '5', days: 11, open: [9, 30], ready: [10, 46, 5], through: [10, 46], press: [10, 46, 20], last: et(FRI, 10, 20) }
const HOUR = { ext: true, from: '5', to: '60', days: 45, open: [4, 0], ready: [11, 1, 5], through: [11, 1], press: [11, 1, 20], last: et(FRI, 10, 0) }

function world(c, trades) {
  _resetExtHours({ on: c.ext, account: c.ext })
  vi.setSystemTime(et(FRI, ...c.ready) * 1000 - 5000)
  const slotTf = (slot) => { const t = String(slot).replace(/^e/, ''); return t === '60' && c.ext ? '60e' : t }
  const hit = (sym, slot) => {
    if (sym !== SYM || slotTf(slot).replace('e', '') !== c.to) return null
    const tf = slotTf(slot), through = et(FRI, ...c.through)
    const rows = rowsOf(trades, tf, { upto: through, rth: !c.ext })
    const last = rows[rows.length - 1]
    return { rows, n: rows.length, through, savedAt: through * 1000, formingT: endOf(last.t, tf) > through ? last.t : null, ...(c.ext ? { eth: true } : null) }
  }
  const request = vi.fn((url) => new Promise((resolve, reject) => setTimeout(() => {
    const tf = /[?&]tf=(\w+)/.exec(String(url))?.[1]
    if (!String(url).startsWith('/api/bars/')) { reject(new Error('not in this rail')); return }
    const all = answerOf(SYM, trades, tf === '60' && c.ext ? '60e' : tf, Math.floor(Date.now() / 1000)), since = Number(/[?&]since=(\d+)/.exec(String(url))?.[1] ?? 0)
    resolve({ ...all, bars: all.bars.filter((b) => b.t >= since) })
  }, ANSWER_MS)))
  S.store = createBarStore({
    request, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    device: { peek: hit, read: async (s, t) => hit(s, t) },
    io: { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  return { request, go: (to) => act(async () => { await vi.advanceTimersByTimeAsync(Math.max(0, to * 1000 - Date.now())) }) }
}
function params(over) {
  const ref = (v = null) => ({ current: v })
  return {
    sym: SYM, _econId: null, isIntraday: true,
    breadthSeries: false, replayCutoff: null, compareSymbol: null, backgroundWarm: false, deepWarm: false,
    barsOverride: null, barsOverridePending: false, _liveSane: () => true, _gridQ: '', instFetcher: vi.fn(),
    _pinnedFull: false, _overlayActive: false, barCount: 50, _intradayDeepArmed: false,
    _setIntradayDeepArmed: () => {}, axisWidthRatchetRef: ref(0), barsMutateRef: ref(), _timingIdRef: ref(),
    _onScreenSrcRef: ref(), _shownTfRef: ref(null), tfSwitchHoldRef: ref(false), provisionalStaleRef: ref(false),
    _developingBarISO: () => null, _effLivePrice: () => null,
    _intradayDeepBackfillEnabled: () => false, _intradaySmoothSwitchEnabled: () => false,
    _storeDevRef: ref(), _storeDevPaintRef: ref(() => {}),
    ...over,
  }
}

/** `c.from` is on screen, the device's copy of `c.to` is in the page, and the member presses `c.to`. `answered`: the server has answered
 *  that key too, before the press. `price`: the page's price row at the press. `days`: how far back the ticker's
 *  candles go. `olderDue`: the history files have not answered yet. `provisional`: the status the chart reads. */
async function press(c, { on = true, answered = false, price = null, days, olderDue = false, provisional = false } = {}) {
  SYM = `QQ${String.fromCharCode(65 + presses++)}`
  __setPressQuietCopyForTests(on)
  S.prices = {}
  const w = world(c, market(c, days))
  if (provisional) {   // (the chart reads the snapshot's status; the rule reads the entry)
    const base = S.store, seen = new WeakMap()
    const as = (s) => { if (!s?.bars?.length) return s; if (!seen.has(s)) seen.set(s, { ...s, status: 'provisional' }); return seen.get(s) }
    S.store = Object.create(base, { getBaseSnapshot: { value: (k) => (k === viewKeyFor(SYM, c.to, { showExtended: c.ext }) ? as(base.getBaseSnapshot(k)) : base.getBaseSnapshot(k)) } })
  }
  if (olderDue) S.store = Object.create(S.store, { lakePending: { value: () => true } })
  const key = viewKeyFor(SYM, c.to, { showExtended: c.ext })
  const p = params({ resolvedTf: c.from, _barsTf: c.from, showExtended: c.ext, activeTfRef: { current: c.from } })
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  await w.go(et(FRI, ...c.ready))
  await act(async () => { S.store.persist.hydrate(key, { urgent: true }).catch(() => {}); await vi.advanceTimersByTimeAsync(5) })
  expect(S.store.peek(key)?.deviceRows, 'NON-VACUITY: the page holds the device\'s copy').toBe(true)
  if (answered) {
    await act(async () => { const end = keepTails(SYM, [c.to], { showExtended: c.ext }); await vi.advanceTimersByTimeAsync(5000); end() })   // (what a worked cell asks)
    expect(S.store.peek(key)?.restSeen, 'NON-VACUITY: the server answered it').toBe(true)
  }
  S.prices = price ? { [SYM]: price } : {}
  await w.go(et(FRI, ...c.press))
  h.rerender(p)
  const shown = h.result.current.bars
  expect(shown?.length, 'NON-VACUITY: the chart being left is on screen').toBeGreaterThan(0)
  clearDeviceDiag()
  const q = { ...p, resolvedTf: c.to, _barsTf: c.to, activeTfRef: { current: c.to } }
  q._onScreenSrcRef.current = { sym: SYM, tf: c.from, ext: c.ext, bars: shown }
  q._shownTfRef.current = { sym: SYM, tf: c.from }
  h.rerender(q)
  return {
    h, q, w, key,
    at: () => ({ held: !h.result.current.bars?.length, last: h.result.current.bars?.at(-1)?.t ?? null }),
    rows: () => h.result.current.bars?.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]),
    drawn: () => { q._shownTfRef.current = { sym: SYM, tf: c.to }; q._onScreenSrcRef.current = { sym: SYM, tf: c.to, ext: c.ext, bars: h.result.current.bars } },
    later: async (s) => { await w.go(et(FRI, ...c.press) + s); h.rerender(q) },
    end: () => { h.unmount(); S.store.dispose() },
  }
}
const rec = () => deviceDiagLog().filter((r) => r.route === 'tf-press')

beforeEach(() => {
  memClear()
  vi.useFakeTimers()
  localStorage.setItem(DEVICE_DIAG_KEY, '1')
  __resetTfPressDiagForTests()
  clearDeviceDiag()
})
afterEach(() => {
  S.store?.dispose()
  vi.useRealTimers()
  _resetExtHours()
  __setPressQuietCopyForTests(null)
  localStorage.removeItem(DEVICE_DIAG_KEY)
  __resetTfPressDiagForTests()
  clearDeviceDiag()
})

describe.each([['regular hours, 15m to 5m', REG], ['extended hours, 5m to 60m', HOUR]])('a timeframe press onto the device\'s copy of a ticker that has not traded since: %s', (_, c) => {
  it.each([['the device\'s alone', false], ['answered by the server since', true]])('QC1 %s: shown at the press; with the switch off it is held for the answer', async (_n, answered) => {
    const off = await press(c, { on: false, answered })
    expect(off.at(), 'CONTROL').toEqual({ held: true, last: null })
    off.end()
    const on = await press(c, { answered })
    expect(on.at()).toEqual({ held: false, last: c.last })
    expect(on.h.result.current._tfSwitchHold).toBe(false)
  })

  it('QC2 the answer that lands after it changes no candle and adds none', async () => {
    const a = await press(c)
    const shown = a.rows()
    expect(shown?.length).toBeGreaterThan(20)
    a.drawn()
    await a.later(3)
    expect(S.store.peek(a.key)?.restSeen, 'NON-VACUITY: the press asked and was answered').toBe(true)
    expect(a.rows()).toEqual(shown)
  })
})

describe('around that press', () => {
  const traded = { price: 11.5, last_trade_ms: et(FRI, 10, 46, 10) * 1000 }

  it('QC3 the page\'s price row names a trade since: held, until the answer', async () => {
    const a = await press(REG, { price: traded })
    expect(a.at()).toEqual({ held: true, last: null })
    await a.later(3)
    expect(a.at()).toEqual({ held: false, last: REG.last })
  })

  it('QC4 what was shown is not taken back while the chart is being drawn', async () => {
    const a = await press(REG)
    const shown = a.rows()
    expect(a.at().held).toBe(false)
    S.prices = { [SYM]: traded }
    a.h.rerender(a.q)
    expect(a.rows()).toEqual(shown)
    expect(a.h.result.current._tfSwitchHold).toBe(false)
  })

  it('QC5 the record names it, and names the wait with the switch off', async () => {
    const on = await press(REG)
    expect(rec()).toHaveLength(1)
    expect(rec()[0]).toMatchObject({ sym: SYM, tf: '5', outcome: 'shown', hold: 'vouched:quiet' })
    on.end()
    const off = await press(REG, { on: false })
    expect(rec()[0].outcome).toBe(null)
    await off.later(3)
    expect(rec()[0].outcome).toBe('shown')
    expect(rec()[0].hold).toContain('behind')
    expect(rec()[0].hold).not.toContain('vouched')
  })

  it('QC6 a copy too short for the view, its older candles on the way, is held as before', async () => {
    for (const [days, held] of [[REG.days, false], [3, true]]) {
      const a = await press(REG, { days, olderDue: true })
      expect([days, a.at().held]).toEqual([days, held])
      a.end()
    }
  })

  it('QC7 a copy the chart would draw without its last candle is held, never shown short and completed after', async () => {
    const a = await press(REG, { provisional: true })
    expect(a.at()).toEqual({ held: true, last: null })
    expect(a.h.result.current._staleContext?.length, 'NON-VACUITY: the chart had those rows to draw').toBeGreaterThan(20)
  })
})
