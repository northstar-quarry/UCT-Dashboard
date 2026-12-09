// The WARM click on a quiet thin name after the close (A/B records 2026-12-08, abl-4319..4332, every build and production):
// a watchlist row the member already viewed (WLCOW, GUAC, IRAB, HACQU, GHXIW, FJDIR, RNAQ, UPLT: warrants, units, rights,
// SPACs; the device holds each in its EXT pack) committed 40-90 ms after the click, `rest|held:rest|ext:ok`, gate
// `route:prepare`, 1-8 misses a run per symbol. The first visit's server answer is the copy every later click reads (a REST
// answer makes the entry `source: 'rest'`; the device is not consulted for it any more). The name's newest bar is days old
// (HACQU 5m: Fri 12-04 15:40), so by the clock that copy is buckets behind, and the server's proof through the session's
// close (`verified_through`) was honoured only for BEHIND_RECHECK_MS after the switch's OWN ask (`_ownGrace`); the list's
// next-row warm re-answers the key without `own`. So each warm click asked the server again and waited for it. The chart's
// own paint rule already reads that proof as settled for the whole closed period (edgeSettled 'closed', useBarSnapshotBars).
// Through the real store and prefetch facade, the real NYSE calendar. The clock is 18:14 ET (23:14Z): before 19:00 ET the
// ET and UTC dates agree, so the rail reads the same in any runner time zone.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, BEHIND_RECHECK_MS } from './prefetch'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

/** Unix s of ET wall time (EST: December). */
const et = (iso, hh, mm, ss = 0) => {
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000
}
const bar = (t) => { const i = Math.floor(t / 60) % 997; const o = Math.round((10 + ((i * 7) % 13) / 40) * 100) / 100; return { t, o, h: o + 0.05, l: o - 0.05, c: o + 0.02, v: 100 + i } }
// a SPAC unit's 5m rows: a handful of prints on 12-03 and 12-04, the last at 15:40 Friday, nothing since (HACQU)
const ROWS = [
  ...[600, 645, 720, 810, 900].map((m) => bar(et('2026-12-03', Math.floor(m / 60), m % 60))),
  ...[575, 610, 700, 765, 880, 940].map((m) => bar(et('2026-12-04', Math.floor(m / 60), m % 60))),
]
const CLOSE = et('2026-12-08', 16, 0)

function answer({ verifiedThrough, tailStatus }) {
  return {
    ticker: 'QSPU', tf: '5', bars: ROWS, contract: 1, grid: 'eth-clock', session: 'rth',
    cache_key: 'b1:QSPU:5:eth-clock', series_rev: 9000, history_rev: 1, verified_through: verifiedThrough,
    complete_through: ROWS[ROWS.length - 1].t + 300, tail_status: tailStatus, developing: null,
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The first visit at `nowSec`: `ask` is how the key's answer is asked (the switch's own prepare, or the list's warm). */
async function visited({ nowSec, verifiedThrough = CLOSE, tailStatus = 'verified', ask = 'own' }) {
  vi.setSystemTime(nowSec * 1000)
  const request = vi.fn(async () => answer({ verifiedThrough, tailStatus }))
  const store = createBarStore({
    request,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  if (ask === 'own') pf.prepareForDisplay('QSPU', '5')
  else pf.prefetchBars(['QSPU'], '5', { urgent: true })     // the list's next-row warm (not the switch's own ask)
  await vi.advanceTimersByTimeAsync(600)
  // (the answer landed whole, the tail as served: a rail whose fixture failed would read 'not painted' for the wrong reason)
  const key = keyOf({ sym: 'QSPU', tf: '5' })
  const held = store.peek(key)
  expect(request).toHaveBeenCalledTimes(1)
  expect(held.restSeen).toBe(true)
  expect(held.source).toBe('rest')
  expect(held.bars[held.bars.length - 1].t).toBe(ROWS[ROWS.length - 1].t)
  return { pf, store, request, key }
}

describe('a warm click on a quiet name after the close paints the copy the server proved, with no ask', () => {
  it('the switch asked it once; clicked again a minute later (past the own grace): displayable at once', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0) })
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(true)                 // (the own grace: as before)
    await vi.advanceTimersByTimeAsync(BEHIND_RECHECK_MS + 55_000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(true)
  })

  it("the list's next-row warm answered it (not the switch's own ask): displayable at once", async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm' })
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(true)
  })

  it('...and a prepare of it asks the server nothing', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await w.pf.prepareForDisplay('QSPU', '5')).toBe('current')
    expect(w.request).toHaveBeenCalledTimes(1)
  })

  it('the next morning before the open (07:00 ET), a regular-hours view: still proved through the last close', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm' })
    vi.setSystemTime(et('2026-12-09', 7, 0) * 1000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(true)
  })
})

describe('controls: what never paints the copy as current', () => {
  it('a proof short of the close (15:55)', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), verifiedThrough: et('2026-12-08', 15, 55), ask: 'warm' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(false)
  })

  it('no proof at all', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), verifiedThrough: null, tailStatus: 'current', ask: 'warm' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(false)
  })

  it('a tail the server marked unverified, whatever the proof', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), tailStatus: 'unverified', ask: 'warm' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(false)
  })

  it('an answer that landed within TAIL_LAG_WINDOW_MS of the close (16:00:04), read an hour later', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 16, 0, 4), ask: 'warm' })
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(false)
  })

  it('the next session open (09:31 ET): the proof through yesterday says nothing about today', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm' })
    vi.setSystemTime(et('2026-12-09', 9, 36) * 1000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(false)
  })

  it('in the session, a warm answer proved through the roll is still not the name not printing (the own grace rule stands)', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 11, 0, 30), verifiedThrough: et('2026-12-08', 11, 0), ask: 'warm' })
    await vi.advanceTimersByTimeAsync(BEHIND_RECHECK_MS + 1_000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(false)
  })
})
