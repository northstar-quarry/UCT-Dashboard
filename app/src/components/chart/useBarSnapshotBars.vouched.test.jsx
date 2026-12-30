// (2026-12-29, `uct.press.vouch`, data/barStore/heldVouch.js) A TIMEFRAME PRESS SHOWS A COPY HELD FROM THE SERVER WHEN A WITNESS
// SAYS THAT NOTHING TRADED SINCE. Two scoreboard runs in market hours: 14 timeframe presses waited `behind+unanswered`, 185 ms
// to 2.4 s, and 12 of the 14 names had not traded since the copy was read. Through the real hook, the real store and facade and
// the rule itself; the server and the device are one market told twice (data/barStore/testing/quietMarket).
//   TV1 regular hours, each witness: shown in the press's own render. CONTROL: with the switch off it is held for the answer
//   TV2 ...and the answer that lands after it changes no candle and adds none: what was shown was the answer
//   TV3 a candle closed since, or forming now, as the device tells it: held for the answer, as before
//   TV4 60m with extended hours, whose edge no other proof settles (`edgeSettled` says nothing there): each witness shows it
//   TV5 the press's record and the speed rig's count name the witness; a press that needed none names none
//   TV6 a copy that another chart follows, not asked again while the page lay in the background: the hold for an ANSWERED copy
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { createBarStore } from '../../data/barStore/index'
import { createHeldVouch } from '../../data/barStore/heldVouch'
import { fakeCandle, fakePrices } from '../../data/barStore/testing/fakeFeeds'
import { et, steady, answerOf, wordOf, minuteMessage } from '../../data/barStore/testing/quietMarket'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../../data/deviceStore/extHours'
import { deviceDiagLog, clearDeviceDiag, DEVICE_DIAG_KEY } from '../../data/deviceStore/diag'

const S = vi.hoisted(() => ({ store: null, pf: null, asked: 0 }))
vi.mock('../../data/barStore/index', async (orig) => {
  const m = await orig()
  return { ...m, getBarStore: () => S.store }
})
vi.mock('../../data/barStore/prefetch', async (orig) => {
  const m = await orig()
  return { ...m, vouchedBy: (...a) => { S.asked += 1; return S.pf.vouchedBy(...a) } }   // (the facade over THIS test's store, switch and device)
})
const { createPrefetch } = await import('../../data/barStore/prefetch')
const { useBarSnapshotBars, __resetTfPressDiagForTests } = await import('./useBarSnapshotBars')

const FRI = '2026-11-20', THU = '2026-11-19'
const SYM = 'QQ'
const ANSWER_MS = 400
/** Traded every minute from `open` to 10:21, and all of yesterday's session. */
const market = (open) => [...steady(et(THU, 9, 30), et(THU, 15, 59)), ...steady(et(FRI, ...open), et(FRI, 10, 21))]

function world({ mode, ext = false, trades }) {
  vi.setSystemTime(et(FRI, 9, 0) * 1000)
  _resetExtHours({ on: ext, account: ext })
  const dev = { through: 0 }
  let channel = null
  const page = { hidden: false }
  const request = vi.fn((url) => new Promise((resolve, reject) => setTimeout(() => {
    const u = String(url), tf = /[?&]tf=(\w+)/.exec(u)?.[1]
    if (!u.startsWith('/api/bars/')) { reject(new Error('not in this rail')); return }
    resolve(answerOf(SYM, trades, tf === '60' && ext ? '60e' : tf, Math.floor(Date.now() / 1000)))
  }, ANSWER_MS)))
  S.store = createBarStore({
    request, history: null, candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => false, isHidden: () => page.hidden, onVisible: () => () => {}, idle: (fn) => fn(),
    io: { memPeekEntry: () => null, idbGet: async () => null, idbGetHistoryEntry: async () => null, memPutMonotonic: () => {}, idbPutMonotonic: async () => {}, idbPutHistory: async () => {} },
  })
  S.pf = createPrefetch({
    store: S.store, tickerMeta: () => {}, extended: () => ext,
    heldVouch: (deps) => (mode ? createHeldVouch({ ...deps, mode, source: () => ({ tails: async (syms, slot) => syms.map(() => wordOf(trades, slot, dev.through)) }), makeChannel: () => (channel = { onmessage: null }) }) : null),
  })
  return {
    page,
    async go(to) { await act(async () => { await vi.advanceTimersByTimeAsync(Math.max(0, to * 1000 - Date.now())) }) },
    /** Asked ahead so that the answer lands at `at`. */
    async answered(tf, at) {
      await this.go(at - ANSWER_MS / 1000)
      S.pf.prefetch([`${SYM}_${tf}`], { priority: 'urgent' })
      await this.go(at + 0.05)
      expect(S.store.peek(`${SYM}_${tf}`)?.restSeen, `the server answered ${tf}`).toBe(true)
    },
    async minute(through) {
      await this.go(through + 9)
      dev.through = through
      await act(async () => { channel?.onmessage?.({ data: minuteMessage(FRI, through) }); await vi.advanceTimersByTimeAsync(1) })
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

// `read`: when the pressed timeframe's copy was answered, and `press`, for the device's witness; `proof`, pressed 45 s later, for the server's
const REG = { ext: false, from: '15', to: '5', key: '5', open: [9, 30], read: [10, 33], proof: [10, 45, 40], minute: [10, 46], press: [10, 46, 20], last: et(FRI, 10, 20), closed: [10, 41] }
const HOUR = { ext: true, from: '5', to: '60', key: '60e', open: [4, 0], read: [11, 5], proof: [12, 0, 40], minute: [12, 46], press: [12, 46, 20], last: et(FRI, 10, 0), closed: [11, 30] }

/** The copy of `c.to` was answered, `c.from` is on screen, and the member presses `c.to`. `moreAfter`: trades after that answer. */
async function press(c, mode, { witness = mode, moreAfter = [], followed = false } = {}) {
  const trades = market(c.open)
  const w = world({ mode, ext: c.ext, trades })
  const at = witness === 'server' ? et(FRI, ...c.proof) + 45 : et(FRI, ...c.press)
  await w.answered(c.key, et(FRI, ...(witness === 'server' ? c.proof : c.read)))
  trades.push(...moreAfter)
  const p = params({ resolvedTf: c.from, _barsTf: c.from, showExtended: c.ext, activeTfRef: { current: c.from } })
  const h = renderHook((pp) => useBarSnapshotBars(pp), { initialProps: p })
  if (followed) {   // both charts were asked for a while, then the page lay in the background until the press
    S.store.subscribe(`${SYM}_${c.key}`, () => {}, { session: c.ext ? 'eth' : 'rth' })
    await w.go(et(FRI, ...c.read) + 60)
    w.page.hidden = true
  }
  if (witness === 'device') await w.minute(et(FRI, ...c.minute))
  await w.go(at)
  w.page.hidden = false
  h.rerender(p)
  const shown = h.result.current.bars
  expect(shown?.length, 'NON-VACUITY: the chart being left is on screen').toBeGreaterThan(0)
  clearDeviceDiag()
  const q = { ...p, resolvedTf: c.to, _barsTf: c.to, activeTfRef: { current: c.to } }
  q._onScreenSrcRef.current = { sym: SYM, tf: c.from, ext: c.ext, bars: shown }
  q._shownTfRef.current = { sym: SYM, tf: c.from }
  const before = { ...window.__uctTfEdge }
  h.rerender(q)
  return {
    h, q, w, pressedAt: at,
    at: () => ({ held: !h.result.current.bars?.length, last: h.result.current.bars?.at(-1)?.t ?? null }),
    rows: () => h.result.current.bars?.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v]),
    vouchedPresses: () => window.__uctTfEdge.vouched - before.vouched,
    /** the chart StockChart drew: what it shows from here on is this timeframe */
    drawn: () => { q._shownTfRef.current = { sym: SYM, tf: c.to }; q._onScreenSrcRef.current = { sym: SYM, tf: c.to, ext: c.ext, bars: h.result.current.bars } },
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
  localStorage.removeItem(DEVICE_DIAG_KEY)
  __resetTfPressDiagForTests()
  clearDeviceDiag()
})

describe.each([['regular hours, 15m to 5m', REG], ['TV4 extended hours, 5m to 60m', HOUR]])('a timeframe press in the session onto a copy held from the server: %s', (_, c) => {
  it.each(['device', 'server'])('TV1 the witness %s: shown at the press; with the switch off it is held for the answer', async (witness) => {
    const off = await press(c, null, { witness })
    expect(off.at(), 'CONTROL').toEqual({ held: true, last: null })
    off.h.unmount(); S.store.dispose()
    const on = await press(c, witness)
    expect(on.at()).toEqual({ held: false, last: c.last })
    expect(on.h.result.current._tfSwitchHold).toBe(false)
  })

  it('TV2 the answer that lands after it changes no candle and adds none, and a chart that has drawn asks no witness', async () => {
    S.asked = 0
    const a = await press(c, 'device')
    expect(S.asked, 'NON-VACUITY: the press asked').toBeGreaterThan(0)
    const shown = a.rows()
    a.drawn()
    S.asked = 0
    a.h.rerender(a.q)
    await a.w.go(a.pressedAt + 3)
    a.h.rerender(a.q)
    expect(a.rows()).toEqual(shown)
    expect(S.store.network.answered(`${SYM}_${c.key}`), 'NON-VACUITY: the press asked and was answered').toBe(true)
    expect(S.asked).toBe(0)
  })

  it('TV3 a candle closed since, or one forming now, which the copy lacks: held for the answer', async () => {
    for (const t of [et(FRI, ...c.closed), et(FRI, ...c.minute) - 30]) {
      const a = await press(c, 'device', { moreAfter: [[t, 11.5]] })
      expect([t, a.at().held]).toEqual([t, true])
      a.h.unmount(); S.store.dispose()
    }
  })

  it('TV5 the record and the rig\'s count name the witness', async () => {
    const on = await press(c, 'device')
    expect(rec()).toHaveLength(1)
    expect(rec()[0]).toMatchObject({ sym: SYM, tf: c.to, outcome: 'shown', hold: 'vouched:device' })
    expect(on.vouchedPresses()).toBe(1)
    on.h.unmount(); S.store.dispose()
    const off = await press(c, null, { witness: 'device' })
    expect(rec()[0].outcome).toBe(null)
    await off.w.go(off.pressedAt + 3)
    off.h.rerender(off.q)
    expect(rec()[0].outcome).toBe('shown')
    expect(rec()[0].hold).not.toContain('vouched')
    expect(off.vouchedPresses()).toBe(0)
  })
})

describe('a timeframe press onto a copy this page life answered, whose proof has aged', () => {
  it('TV6 shown at the press on the witness\'s word, and counted; with the switch off it is held', async () => {
    const off = await press(REG, null, { witness: 'device', followed: true })
    expect(S.store.network.answered(`${SYM}_5`), 'NON-VACUITY: this page life answered it').toBe(true)
    expect([off.at().held, off.vouchedPresses()], 'CONTROL').toEqual([true, 0])
    off.h.unmount(); S.store.dispose()
    const on = await press(REG, 'device', { followed: true })
    expect([on.at(), on.vouchedPresses()]).toEqual([{ held: false, last: REG.last }, 1])
  })
})
