// THE ROLL HOLD THAT MISSED ITS OWN DEVICE JOIN (2026-12-11, the market-hours sweep on production: 15 typed 60m presses
// between 09:40 and 10:29 ET held 75-209 ms, `wait=roll pre=held:lake`, GOOGL 174 ms, IONQ 116, LYB 106). The held lake /
// saved copy has no bar of today, so inside the session's first 60m bucket it reads one bucket behind (`_bucketsBehind`, the
// first-bucket rule) and the prepare holds for the closed bar (`_untilClosed`). Its own urgent device read (`_deviceRead`,
// the vouched one) joined a fresh device copy holding today's 09:30 bar in the SAME task, from the device's recently-read
// cache, before the hold subscribed: `_untilCurrent` only woke on a later change, so the hold sat on the switch's own request.
// Real store (registry + reducer + persist), real prefetch, a fake device source, a server that never answers.
//   P1 (red first) 60m, Fri 09:40:30 ET: the joined device copy (complete through 09:40) ends the hold at once: 'current'
//   P1c CONTROL the same saved copy with no device copy: the prepare sits on the roll hold (the branch P1 exercises)
//   P2 a device copy complete only through 10:19 at 10:20:30 (5m: the closed 10:15 bucket lacks its last minute) joins and
//      reads "not behind" by the clock, but the device rule refuses it (`_deviceRefusal` 'stale'): the hold goes on
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const DAYS = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19']
const FRI = '2026-11-20'
const dayUnix = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
// November: 09:30 ET = 14:30 UTC
const etOpen = (iso) => dayUnix(iso) + 14 * 3600 + 30 * 60
const et = (iso, hh, mm, ss = 0) => etOpen(iso) + ((hh - 9) * 60 + (mm - 30)) * 60 + ss
const px = (t) => { const i = (t / 300) % 23; const o = 50 + i / 4; return { o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i } }
/** The regular-session buckets of `iso` on the `tf` (minutes) session grid, the first `n`. */
function rth(iso, tf, n = Math.ceil(390 / tf)) {
  const out = []
  for (let i = 0; i < n; i++) { const t = etOpen(iso) + i * tf * 60; out.push({ t, ...px(t) }) }
  return out
}

/** The device source, its copy already in the recently-read cache (`peek`: the typed warm read it before Enter), or none. */
function fakeDevice(copy) {
  return {
    peek: vi.fn((s) => (copy && s === 'NEWB' ? copy : null)),
    read: vi.fn(async (s) => (copy && s === 'NEWB' ? copy : null)),
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function boot(device, tf, bars, savedAtMs) {
  const request = vi.fn(() => new Promise(() => {}))    // the server never answers: only local copies decide
  const io = {
    idbGet: vi.fn(async () => null), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {},
  }
  const store = createBarStore({
    request, device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  const key = pf.keyFor('NEWB', tf, { showExtended: false })
  // a saved SERVER answer, as an earlier visit's hydrate put it in the store (stamped: its identity and history)
  store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: {
    sym: 'NEWB', bars, cache_key: `b1:NEWB:${tf}:rth`, history_rev: 3, series_rev: 9000, saved_at: savedAtMs } })
  return { store, pf, key, request }
}
/** The switch's prepare, left running: `out()` its report so far ('pending' until it settles). */
function prepare(pf, tf) {
  const ctl = new AbortController()
  let out = 'pending'
  pf.prepareForDisplay('NEWB', tf, { need: 20, showExtended: false, signal: ctl.signal }).then((r) => { out = r })
  return { ctl, out: () => out }
}

describe('60m inside the session\'s first bucket (Fri 09:40:30 ET): a saved copy ending yesterday, a fresh device copy', () => {
  const NOW = et(FRI, 9, 40, 30) * 1000
  const SAVED = DAYS.flatMap((d) => rth(d, 60))                // through Thursday's 15:30 bucket: no bar of today
  const THROUGH = et(FRI, 9, 40)                               // the device: complete through 09:40, today's 09:30 forming
  const DEV = { rows: [...SAVED, { t: et(FRI, 9, 30), ...px(et(FRI, 9, 30)) }], through: THROUGH, savedAt: THROUGH * 1000, formingT: et(FRI, 9, 30) }

  it('P1 the device copy the prepare\'s own read joined ends the roll hold at once', async () => {
    vi.setSystemTime(NOW)
    const { store, pf, key } = boot(fakeDevice(DEV), '60', SAVED, et(DAYS[3], 16, 5) * 1000)
    expect(pf.peekDisplayable('NEWB', '60', { showExtended: false }), 'NON-VACUITY: the saved copy is behind').toBe(false)
    const run = prepare(pf, '60')
    await vi.advanceTimersByTimeAsync(5)
    expect(store.peek(key).source, 'NON-VACUITY: joined').toBe('device')
    expect(store.peek(key).developing?.t).toBe(et(FRI, 9, 30))
    expect(pf.peekDisplayable('NEWB', '60', { showExtended: false }), 'the switch paints the joined copy').toBe(true)
    expect(run.out(), 'held ROLL_HOLD_MAX_MS for the server with today\'s bar in the entry').toBe('current')
    run.ctl.abort()
    store.dispose()
  })

  it('P1c CONTROL with no device copy the same saved copy waits on the roll hold', async () => {
    vi.setSystemTime(NOW)
    const { store, pf } = boot(fakeDevice(null), '60', SAVED, et(DAYS[3], 16, 5) * 1000)
    const run = prepare(pf, '60')
    await vi.advanceTimersByTimeAsync(40)
    expect(run.out()).toBe('pending')
    expect(pf.prepareWaitOf('NEWB', '60', { showExtended: false })?.on).toBe('roll')
    run.ctl.abort()
    store.dispose()
  })
})

describe('5m just after a roll (Fri 10:20:30 ET): a fresh device copy that lacks the closed bucket\'s last minute', () => {
  const NOW = et(FRI, 10, 20, 30) * 1000
  const PAST = DAYS.flatMap((d) => rth(d, 5))
  const SAVED = [...PAST, ...rth(FRI, 5, 9)]                    // through the 10:10 bucket: one behind (10:15 closed)
  const THROUGH = et(FRI, 10, 19)                              // complete through 10:19: the 10:15 bucket is not whole
  const DEV = { rows: [...PAST, ...rth(FRI, 5, 10)], through: THROUGH, savedAt: THROUGH * 1000, formingT: et(FRI, 10, 15) }

  it('P2 joined, "not behind" by the clock, refused by the device rule: the hold goes on', async () => {
    vi.setSystemTime(NOW)
    const { store, pf, key } = boot(fakeDevice(DEV), '5', SAVED, et(FRI, 10, 16) * 1000)
    const run = prepare(pf, '5')
    await vi.advanceTimersByTimeAsync(40)
    expect(store.peek(key).source, 'NON-VACUITY: joined').toBe('device')
    expect(pf.peekDisplayable('NEWB', '5', { showExtended: false }), 'NON-VACUITY: the switch refuses it').toBe(false)
    expect(run.out(), 'a copy missing the closed bucket\'s last minute never ends the hold').toBe('pending')
    expect(pf.prepareWaitOf('NEWB', '5', { showExtended: false })?.on).toBe('roll')
    run.ctl.abort()
    store.dispose()
  })
})
