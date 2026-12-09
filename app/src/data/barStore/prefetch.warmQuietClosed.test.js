// The WARM click on a quiet thin name after the close (A/B records 2026-12-08, abl-4319..4332, every build and production):
// a watchlist row the member already viewed (WLCOW, GUAC, IRAB, HACQU, GHXIW, FJDIR, RNAQ, UPLT: warrants, units, rights,
// SPACs; the device holds each in its EXT pack) committed 40-90 ms after the click, `rest|held:rest|ext:ok`, gate
// `route:prepare`, 1-8 misses a run per symbol. The first visit's server answer is the copy every later click reads (a REST
// answer makes the entry `source: 'rest'`; the device is not consulted for it any more). The name's newest bar is days old
// (HACQU 5m: Fri 12-04 15:40), so by the clock that copy is buckets behind, and the server's proof through the session's
// close (`verified_through`) was honoured only for BEHIND_RECHECK_MS after the switch's OWN ask (`_ownGrace`); the list's
// next-row warm re-answers the key without `own`. So each warm click asked the server again and waited for it. The chart's
// own paint rule already reads that proof as settled for the whole closed period (edgeSettled 'closed', useBarSnapshotBars).
// (review of #4348) Both doors now read ONE rule (prefetch `_closedSettled`): every case below asks both (`rules`), the
// proof is timed by the landing of the answer that SET it (reducer `verifiedAt`), and the tail judgement travels with a
// saved copy (persist `tailStatus`). Through the real store and prefetch facade, the real NYSE calendar.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, BEHIND_RECHECK_MS, closedSessionCloseUnix } from './prefetch'
import { encodeMeta, decodeEntry } from './persist'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

/** Unix s of ET wall time (EST: every date below is after 2026-11-01). */
const et = (iso, hh, mm, ss = 0) => {
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d, hh + 5, mm, ss) / 1000
}
const bar = (t) => { const i = Math.floor(t / 60) % 997; const o = Math.round((10 + ((i * 7) % 13) / 40) * 100) / 100; return { t, o, h: o + 0.05, l: o - 0.05, c: o + 0.02, v: 100 + i } }
const rowsOn = (iso, minutes) => minutes.map((m) => bar(et(iso, Math.floor(m / 60), m % 60)))
// a SPAC unit's 5m rows: a handful of prints on 12-03 and 12-04, the last at 15:40 Friday, nothing since (HACQU)
const ROWS = [...rowsOn('2026-12-03', [600, 645, 720, 810, 900]), ...rowsOn('2026-12-04', [575, 610, 700, 765, 880, 940])]
// ...the same name around Thanksgiving: its last print 15:40 on Wednesday 11-25 (the 26th is a holiday)
const ROWS_WED = [...rowsOn('2026-11-24', [600, 720, 900]), ...rowsOn('2026-11-25', [575, 700, 940])]
// ...and on the half day after it: its last print 12:40 on Friday 11-27 (the close is 13:00)
const ROWS_HALF = [...ROWS_WED, ...rowsOn('2026-11-27', [580, 700, 760])]
const CLOSE = et('2026-12-08', 16, 0)

function answer({ rows = ROWS, verifiedThrough, tailStatus = 'verified', ext = false, historyRev = 1 }) {
  return {
    ticker: 'QSPU', tf: '5', bars: rows, contract: 1, grid: 'eth-clock', session: ext ? 'eth' : 'rth',
    cache_key: 'b1:QSPU:5:eth-clock', series_rev: 9000, history_rev: historyRev, verified_through: verifiedThrough,
    complete_through: rows[rows.length - 1].t + 300, tail_status: tailStatus, developing: null,
  }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function world({ ext = false, request = vi.fn(async () => { throw new Error('no network in this world') }) } = {}) {
  const store = createBarStore({
    request,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => ext })
  const key = pf.keyFor('QSPU', '5', { showExtended: ext })
  // ⭐ BOTH DOORS: the switch's (peekDisplayable: _behindClock / _ownGrace) and the chart's (edgeSettled 'closed')
  const rules = () => ({
    switch: pf.peekDisplayable('QSPU', '5', { showExtended: ext }),
    chart: pf.edgeSettled(key, { showExtended: ext }) === 'closed',
  })
  return { pf, store, request, key, ext, rules }
}

/** The first visit at `nowSec`: `ask` is how the key's answer is asked (the switch's own prepare, or the list's warm).
 *  `answers`: the server's answers in order (default: one, built from the other options, for every ask). */
async function visited({ nowSec, verifiedThrough = CLOSE, tailStatus = 'verified', ask = 'own', ext = false, rows = ROWS, answers = null }) {
  vi.setSystemTime(nowSec * 1000)
  const queue = answers ? [...answers] : null
  const w = world({ ext, request: vi.fn(async () => (queue ? (queue.length > 1 ? queue.shift() : queue[0]) : answer({ rows, verifiedThrough, tailStatus, ext }))) })
  if (ask === 'own') w.pf.prepareForDisplay('QSPU', '5', { showExtended: ext })
  else w.pf.prefetchBars(['QSPU'], '5', { urgent: true })     // the list's next-row warm (not the switch's own ask)
  await vi.advanceTimersByTimeAsync(600)
  // (the answer landed whole, the tail as served: a rail whose fixture failed would read 'not painted' for the wrong reason)
  const held = w.store.peek(w.key)
  expect(w.request).toHaveBeenCalledTimes(1)
  expect(held.restSeen).toBe(true)
  expect(held.source).toBe('rest')
  expect(held.bars[held.bars.length - 1].t).toBe((answers ? answers[0].bars : rows).at(-1).t)
  return w
}

const BOTH = { switch: true, chart: true }
const NEITHER = { switch: false, chart: false }

describe('a warm click on a quiet name after the close paints the copy the server proved, with no ask', () => {
  it('the switch asked it once; clicked again a minute later (past the own grace): displayable at once', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0) })
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(true)                 // (the own grace: as before)
    await vi.advanceTimersByTimeAsync(BEHIND_RECHECK_MS + 55_000)
    expect(w.rules()).toEqual(BOTH)
  })

  it("the list's next-row warm answered it (not the switch's own ask): displayable at once", async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm' })
    expect(w.rules()).toEqual(BOTH)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.rules()).toEqual(BOTH)
  })

  it('...and a prepare of it asks the server nothing', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await w.pf.prepareForDisplay('QSPU', '5')).toBe('current')
    expect(w.request).toHaveBeenCalledTimes(1)
  })
})

describe('ONE closed-session rule (review of #4348, F1): the switch and the chart answer alike in every case', () => {
  it('settled, landed inside the after-close lag, unverified, short of the close: both doors, the same answer', async () => {
    const cases = [
      ['proved, landed 18:14', { nowSec: et('2026-12-08', 18, 14, 0) }, 0, true],
      ['proved, landed 16:00:04, read an hour later', { nowSec: et('2026-12-08', 16, 0, 4) }, 3_600_000, false],
      ['unverified tail', { nowSec: et('2026-12-08', 18, 14, 0), tailStatus: 'unverified' }, 30_000, false],
      ['proof 15:55', { nowSec: et('2026-12-08', 18, 14, 0), verifiedThrough: et('2026-12-08', 15, 55) }, 30_000, false],
    ]
    for (const [name, opts, later, want] of cases) {
      const w = await visited({ ...opts, ask: 'warm' })
      await vi.advanceTimersByTimeAsync(later)
      const got = w.rules()
      // (soft: a change to the one rule shows in BOTH doors' lines of the report)
      expect.soft(got.switch, `${name}: the switch`).toBe(want)
      expect.soft(got.chart, `${name}: the chart`).toBe(want)
    }
  })
})

describe('the proof is timed by the landing of the answer that SET it (review of #4348, F3)', () => {
  it('an early answer at 16:00:03 proved past the close, then a later answer the reducer REFUSED (16:05): not settled', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 16, 0, 3), ask: 'warm', answers: [
      answer({ verifiedThrough: CLOSE + 1, historyRev: 2 }),
      answer({ verifiedThrough: CLOSE + 300, historyRev: 1 }),     // an older history: refused whole (staleReason)
    ] })
    vi.setSystemTime(et('2026-12-08', 16, 5, 0) * 1000)
    w.pf.prepareForDisplay('QSPU', '5')                             // the click: the switch's own ask, answered at 16:05
    await vi.advanceTimersByTimeAsync(600)
    expect(w.request, 'NON-VACUITY: the later answer landed').toHaveBeenCalledTimes(2)
    expect(w.store.peek(w.key).verifiedThrough, 'NON-VACUITY: ...and was refused').toBe(CLOSE + 1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.rules()).toEqual(NEITHER)
  })

  it('control: a later answer that RAISES the proof, landed past the lag, settles', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 16, 0, 3), ask: 'warm', answers: [
      answer({ verifiedThrough: CLOSE + 1 }),
      answer({ verifiedThrough: CLOSE + 300 }),
    ] })
    expect(w.rules()).toEqual(NEITHER)
    vi.setSystemTime(et('2026-12-08', 16, 5, 0) * 1000)
    w.pf.prepareForDisplay('QSPU', '5')
    await vi.advanceTimersByTimeAsync(600)
    expect(w.request).toHaveBeenCalledTimes(2)
    expect(w.store.peek(w.key).verifiedThrough).toBe(CLOSE + 300)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.rules()).toEqual(BOTH)
  })
})

describe('the tail judgement travels with the saved copy (review of #4348, F2)', () => {
  /** Visit at 18:14 with the server's watermark proof (18:13), save the copy, reload it into a fresh page. */
  async function reloaded({ tailStatus, edit = (m) => m }) {
    const first = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm', verifiedThrough: et('2026-12-08', 18, 13), tailStatus })
    const s = first.store.peek(first.key)
    const rec = { bars: s.bars, meta: edit({ ...encodeMeta(s) }) }
    await vi.advanceTimersByTimeAsync(60_000)
    const w = world()
    const payload = decodeEntry(w.key, rec)
    w.store.registry.dispatch(w.key, { type: 'idb-hit', key: w.key, payload })
    expect(w.store.peek(w.key).bars.at(-1).t, 'NON-VACUITY: the copy loaded').toBe(ROWS.at(-1).t)
    return { w, payload }
  }

  it('a copy saved with a proved tail reloads settled (its proof well past the close, no landing record)', async () => {
    const { w, payload } = await reloaded({ tailStatus: 'verified' })
    expect(payload.verified_through).toBe(et('2026-12-08', 18, 13))
    expect(w.rules().chart).toBe(true)
  })

  it('a copy saved with an UNVERIFIED tail and a proof past the close reloads NOT settled', async () => {
    const { w, payload } = await reloaded({ tailStatus: 'unverified' })
    expect(payload.verified_through).toBeUndefined()
    expect(w.rules()).toEqual(NEITHER)
  })

  it('a copy saved by older code (no tail status in its meta) reloads NOT settled', async () => {
    const { w, payload } = await reloaded({ tailStatus: 'verified', edit: (m) => { delete m.tailStatus; return m } })
    expect(payload.verified_through).toBeUndefined()
    expect(w.rules()).toEqual(NEITHER)
  })
})

describe("the view's session and the NYSE calendar decide which close the proof must reach", () => {
  it('an EXTENDED view at 18:14: its session is running, so the closed rule settles nothing (the in-session rule decides)', async () => {
    const warm = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm', ext: true, verifiedThrough: et('2026-12-08', 18, 13) })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(warm.rules()).toEqual(NEITHER)
    // ...the switch's own answer, proved through the extended session's roll (18:10), is the in-session grace
    const own = await visited({ nowSec: et('2026-12-08', 18, 14, 30), ask: 'own', ext: true, verifiedThrough: et('2026-12-08', 18, 14, 20) })
    expect(own.rules().switch).toBe(true)
  })

  it('an EXTENDED view after 20:00: a proof through the 20:00 close settles; one through 16:00 does not', async () => {
    const ok = await visited({ nowSec: et('2026-12-08', 20, 14, 0), ask: 'warm', ext: true, verifiedThrough: et('2026-12-08', 20, 13) })
    expect(closedSessionCloseUnix(et('2026-12-08', 20, 14, 0), true)).toBe(et('2026-12-08', 20, 0))
    expect(ok.rules()).toEqual(BOTH)
    const short = await visited({ nowSec: et('2026-12-08', 20, 14, 0), ask: 'warm', ext: true, verifiedThrough: et('2026-12-08', 16, 0, 30) })
    expect(short.rules()).toEqual(NEITHER)
  })

  it('the half day (Fri 2026-11-27): at 14:00 the session closed at 13:00, and a proof through it settles', async () => {
    const now = et('2026-11-27', 14, 0)
    expect(closedSessionCloseUnix(now, false)).toBe(et('2026-11-27', 13, 0))
    const ok = await visited({ nowSec: now, ask: 'warm', rows: ROWS_HALF, verifiedThrough: et('2026-11-27', 13, 59) })
    expect(ok.rules()).toEqual(BOTH)
    const short = await visited({ nowSec: now, ask: 'warm', rows: ROWS_HALF, verifiedThrough: et('2026-11-27', 12, 55) })
    expect(short.rules()).toEqual(NEITHER)
  })

  it("the weekend (Sat 2026-12-05): Friday's close is the one, an earlier session's proof does not reach it", async () => {
    const now = et('2026-12-05', 12, 0)
    expect(closedSessionCloseUnix(now, false)).toBe(et('2026-12-04', 16, 0))
    const ok = await visited({ nowSec: now, ask: 'warm', verifiedThrough: et('2026-12-04', 20, 0) })
    expect(ok.rules()).toEqual(BOTH)
    const short = await visited({ nowSec: now, ask: 'warm', verifiedThrough: et('2026-12-03', 20, 0) })
    // (the chart's door only: on a day with no session the switch's clock rule counts no bucket behind at all, proof or
    // none (marketSession expectedLatestCompletedBar is null), so _behindClock never reaches the closed rule there)
    expect(short.rules().chart).toBe(false)
  })

  it("a holiday (Thanksgiving, Thu 2026-11-26, noon): no session runs; Wednesday's close is the one", async () => {
    const now = et('2026-11-26', 12, 0)
    expect(closedSessionCloseUnix(now, false)).toBe(et('2026-11-25', 16, 0))
    const ok = await visited({ nowSec: now, ask: 'warm', rows: ROWS_WED, verifiedThrough: et('2026-11-25', 20, 0) })
    expect(ok.rules()).toEqual(BOTH)
    const short = await visited({ nowSec: now, ask: 'warm', rows: ROWS_WED, verifiedThrough: et('2026-11-25', 15, 55) })
    expect(short.rules().chart).toBe(false)                          // (the chart's door only: see the weekend)
  })
})

describe('controls: what never paints the copy as current', () => {
  it('a proof short of the close (15:55)', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), verifiedThrough: et('2026-12-08', 15, 55), ask: 'warm' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.rules()).toEqual(NEITHER)
  })

  it('no proof at all', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), verifiedThrough: null, tailStatus: 'current', ask: 'warm' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.rules()).toEqual(NEITHER)
  })

  it('a tail the server marked unverified, whatever the proof', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), tailStatus: 'unverified', ask: 'warm' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.rules()).toEqual(NEITHER)
  })

  it('an answer that landed within TAIL_LAG_WINDOW_MS of the close (16:00:04), read an hour later', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 16, 0, 4), ask: 'warm' })
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(w.rules()).toEqual(NEITHER)
  })

  it('the next session open (09:36 ET): the proof through yesterday says nothing about today', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 18, 14, 0), ask: 'warm' })
    vi.setSystemTime(et('2026-12-09', 9, 36) * 1000)
    expect(w.rules()).toEqual(NEITHER)
  })

  it('in the session, a warm answer proved through the roll is still not the name not printing (the own grace rule stands)', async () => {
    const w = await visited({ nowSec: et('2026-12-08', 11, 0, 30), verifiedThrough: et('2026-12-08', 11, 0), ask: 'warm' })
    await vi.advanceTimersByTimeAsync(BEHIND_RECHECK_MS + 1_000)
    expect(w.pf.peekDisplayable('QSPU', '5')).toBe(false)
  })
})
