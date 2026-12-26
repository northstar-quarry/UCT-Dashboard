// ⛔⛔ (2026-12-26) THE EXTENDED-HOURS BAND: NO REGULAR-HOURS COPY STANDS BELOW AN EXTENDED ANSWER. Synthetic prices only.
// 1 / 5 / 15 / 30 share ONE key between the sessions. With the extended-hours packs off (the default) the device holds only
// the REGULAR-session pack, so an extended chart's entry held the device's regular-session rows from the pack's oldest
// row, the server's first answer of both sessions from ITS oldest row (newer: 960 ETH rows), and the lake, which only
// ever PREPENDS (rows older than the oldest held), never filled the days between: every pre- and post-market bar there
// was missing, painted once, and saved to IndexedDB that way.
//   EB1 device (regular) -> ETH answer -> lake: every lake ETH bar in the band is held; no device row stands there
//   EB2 the lake before the device and the answer (a pre-answer union): nothing is cut, every ETH bar held
//   EB3 a regular device copy arriving AFTER the extended answer: refused as deeper history (rule 2)
//   EB4 a restored saved copy carrying the band (no `extWhole` mark): cut on decode for an extended view; kept whole for a
//       regular-hours view, and for a copy saved with the mark
//   EB5 ETH packs on: a regular-hours copy joining an x15 entry, then the answer and the lake: every ETH bar held
//   EB6 a regular-hours answer (a regular-hours chart) keeps the device's rows (unchanged), and marks the copy not whole
//   EB7 60m, D: unchanged (no shared key)
//   EB9 extBandEnd itself: a lake day with no pre/post-market trade is whole; the look stops at the main pack's depth;
//       only 1/5/15/30 keys are shared
//   EB8 a device copy superseding a saved copy of both sessions (`_deviceOverSaved`) keeps the saved pre/post-market rows
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { isRthBar } from '../../components/chart/barTime'
import { decodeEntry, encodeMeta } from './persist'
import { extBandEnd, bandDaysOf, sharedSessionKey } from './extBand'

// Trading days 2026-10-12 .. 2026-11-20 (weekdays; no market holiday in the range).
const DAYS = (() => {
  const out = []
  for (let d = new Date(Date.UTC(2026, 9, 12)); d <= new Date(Date.UTC(2026, 10, 20)); d.setUTCDate(d.getUTCDate() + 1)) {
    const w = d.getUTCDay()
    if (w !== 0 && w !== 6) out.push(d.toISOString().slice(0, 10))
  }
  return out
})()
const LAST = DAYS.length - 1
const NOW = etUnix(DAYS[LAST], 20 * 60 + 30) * 1000                 // 20:30 ET on the newest day
const ctx = { nowMs: NOW, streamLive: false }
const px = (t) => 100 + ((t / 900) % 97) / 10
const row = (t) => ({ t, o: px(t), h: px(t) + 0.5, l: px(t) - 0.5, c: px(t) + 0.1, v: 1000 })
/** Every `tf`-minute bar of days [a, b] in the extended session (04:00-20:00 ET). */
function both(a, b, tf = 15) {
  const out = []
  for (let i = a; i <= b; i++) for (let m = 240; m < 1200; m += tf) out.push(row(etUnix(DAYS[i], m)))
  return out
}
const rth = (rows) => rows.filter((r) => isRthBar(r.t))
const K = keyOf({ sym: 'SIM', tf: '15' })
const answer = (bars, session = 'eth', extra = {}) => ({ type: ACTION.REST_FULL, payload: {
  bars, contract: 1, grid: 'eth-clock', session, cache_key: 'b1:SIM:15:eth-clock', series_rev: 1000, history_rev: 5,
  verified_through: bars.at(-1).t + 900, complete_through: bars.at(-1).t + 900, tail_status: 'verified', developing: null, ...extra } })
const device = (bars, extra = {}) => ({ type: ACTION.DEVICE_HIT, payload: { sym: 'SIM', bars, through: etUnix(DAYS[LAST], 1200), saved_at: NOW, ...extra } })
const lake = (bars) => ({ type: ACTION.LAKE_HIT, payload: { sym: 'SIM', bars } })
const ethIn = (s, lo, hi) => s.bars.filter((b) => b.t >= lo && b.t < hi && !isRthBar(b.t))
/** Every bar of `want` is held, with its time. */
const holdsAll = (s, want) => { const has = new Set(s.bars.map((b) => b.t)); return want.filter((r) => !has.has(r.t)) }

// The shapes of the trace (15m): the device's 1000-ish regular rows reach far deeper than the answer's ETH rows.
const DEV = rth(both(LAST - 25, LAST))                              // 26 days of regular-session rows (676)
const ANS = both(LAST - 4, LAST)                                     // 5 days of both sessions (320)
const LAKE = both(0, LAST - 1)                                       // the lake: both sessions, published a day behind
const BAND = [DEV[0].t, ANS[0].t]

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('the extended-hours band (1/5/15/30 shared keys)', () => {
  it('EB1 device (regular) -> ETH answer -> lake: every lake ETH bar in the band is held', () => {
    let s = reduce(initialState(K, ctx), device(DEV), ctx)
    expect(s.deviceRows).toBe(true)
    expect(s.deviceExt).toBeFalsy()
    s = reduce(s, answer(ANS), ctx)
    expect(s.restSeen).toBe(true)
    expect(s.extWhole).toBe(true)
    // no device row stands below the answer
    expect(s.bars.filter((b) => b.t < ANS[0].t)).toEqual([])
    expect(s.wholeFrom).toBeNull()
    s = reduce(s, lake(LAKE), ctx)
    const wantEth = LAKE.filter((r) => r.t >= BAND[0] && r.t < BAND[1] && !isRthBar(r.t))
    expect(wantEth.length).toBeGreaterThan(500)                        // (non-vacuity: the band is ~3 weeks of 15m)
    expect(holdsAll(s, wantEth)).toEqual([])
    expect(holdsAll(s, LAKE.filter((r) => r.t < ANS[0].t))).toEqual([])
    expect(ethIn(s, BAND[0], BAND[1]).length).toBe(wantEth.length)
  })

  for (const [tf, devDays, ansDays] of [['1', 3, 2], ['5', 13, 5], ['30', 39, 15]]) {
    it(`EB1/${tf}m the same order at ${tf}m: every lake ETH bar in the band is held`, () => {
      const k = keyOf({ sym: 'SIM', tf })
      const m = Number(tf)
      const dev = rth(both(LAST - devDays + 1, LAST, m)), ans = both(LAST - ansDays + 1, LAST, m), lk = both(LAST - devDays - 2, LAST - 1, m)
      const ckOf = { ...answer(ans).payload, cache_key: `b1:SIM:${tf}:eth-clock`, verified_through: ans.at(-1).t + m * 60, complete_through: ans.at(-1).t + m * 60 }
      let s = reduce(initialState(k, ctx), device(dev), ctx)
      s = reduce(s, { type: ACTION.REST_FULL, payload: ckOf }, ctx)
      expect(s.bars[0].t).toBe(ans[0].t)
      s = reduce(s, lake(lk), ctx)
      const want = lk.filter((r) => r.t >= dev[0].t && r.t < ans[0].t && !isRthBar(r.t))
      expect(want.length).toBeGreaterThan(0)
      expect(holdsAll(s, want)).toEqual([])
    })
  }

  it('EB1n a lake that does not reach the answer (1m after the close): no regular-only day is left; the server\'s window fills it', () => {
    const k = keyOf({ sym: 'SIM', tf: '1' })
    const dev = rth(both(LAST - 2, LAST, 1)), ans = both(LAST, LAST, 1), lk = both(LAST - 6, LAST - 1, 1)
    const pay = (bars) => ({ ...answer(bars).payload, cache_key: 'b1:SIM:1:eth-clock', verified_through: bars.at(-1).t + 60, complete_through: bars.at(-1).t + 60 })
    let s = reduce(initialState(k, ctx), device(dev), ctx)
    s = reduce(s, { type: ACTION.REST_FULL, payload: pay(ans) }, ctx)
    s = reduce(s, lake(lk), ctx)
    expect(s.bars[0].t).toBe(ans[0].t)                                   // (the lake could not seam: refused, as any gap is)
    s = reduce(s, { type: ACTION.SCROLL_BACK, server: true, payload: { ...pay(both(LAST - 2, LAST - 1, 1)), bars: both(LAST - 2, LAST - 1, 1) } }, ctx)
    expect(holdsAll(s, both(LAST - 2, LAST, 1))).toEqual([])
  })

  it('EB2 the lake first (a union before the answer): nothing is cut, every ETH bar held', () => {
    let s = reduce(initialState(K, ctx), lake(LAKE), ctx)
    s = reduce(s, device(DEV), ctx)
    s = reduce(s, answer(ANS), ctx)
    expect(holdsAll(s, LAKE)).toEqual([])
    expect(s.bars[0].t).toBe(LAKE[0].t)
  })

  it('EB2b device -> lake -> answer (a union before the answer): nothing is cut', () => {
    let s = reduce(initialState(K, ctx), device(DEV), ctx)
    s = reduce(s, lake(LAKE), ctx)
    s = reduce(s, answer(ANS), ctx)
    expect(holdsAll(s, LAKE)).toEqual([])
  })

  it('EB3 a regular device copy AFTER the extended answer is refused as deeper history', () => {
    let s = reduce(initialState(K, ctx), answer(ANS), ctx)
    s = reduce(s, device(DEV), ctx)
    expect(s.bars.filter((b) => b.t < ANS[0].t)).toEqual([])
    s = reduce(s, lake(LAKE), ctx)
    expect(holdsAll(s, LAKE.filter((r) => r.t >= BAND[0] && r.t < BAND[1]))).toEqual([])
  })

  it('EB3b ...the same copy after a REGULAR-hours answer still joins (a regular chart\'s depth), and marks the entry not whole', () => {
    let s = reduce(initialState(K, ctx), answer(ANS, 'rth'), ctx)
    expect(s.extWhole).toBe(true)
    s = reduce(s, device(DEV), ctx)
    expect(s.bars[0].t).toBe(DEV[0].t)
    expect(s.extWhole).toBe(false)
  })

  it('EB4 a restored copy carrying the band: cut on decode for an extended view, whole for a regular one', () => {
    // the copy saved before the fix: device rows below the answer, the answer, no mark
    let s = reduce(initialState(K, ctx), answer(ANS, 'rth'), ctx)
    s = reduce(s, device(DEV), ctx)
    const meta = encodeMeta(s)
    expect(meta.extWhole).toBeUndefined()
    delete meta.extWhole
    // (and the lake's both-session depth below the device's rows, as a saved copy holds it)
    const deep = [...LAKE.filter((r) => r.t < DEV[0].t), ...s.bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }))]
    const rec = { bars: deep, meta }
    const ext = decodeEntry(K, rec, { extended: true })
    expect(ext.bars.every((b) => b.t >= ANS[0].t)).toBe(true)
    expect(ext.bars.length).toBe(ANS.length)
    const reg = decodeEntry(K, rec, { extended: false })
    expect(reg.bars).toBe(deep)
    const marked = decodeEntry(K, { bars: deep, meta: { ...meta, extWhole: true } }, { extended: true })
    expect(marked.bars).toBe(deep)
    // restored, answered, and the lake: the band is whole
    let r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: ext }, ctx)
    r = reduce(r, answer(ANS), ctx)
    r = reduce(r, lake(LAKE), ctx)
    expect(holdsAll(r, LAKE.filter((x) => x.t >= BAND[0] && x.t < BAND[1]))).toEqual([])
    expect(ext.ext_whole).toBe(true)
    expect(reg.ext_whole).toBeUndefined()
  })

  it('EB4c a restored copy with the band that the decode did not cut (a regular view then): the extended answer cuts it', () => {
    let s = reduce(initialState(K, ctx), answer(ANS, 'rth'), ctx)
    s = reduce(s, device(DEV), ctx)
    const deep = [...LAKE.filter((r) => r.t < DEV[0].t), ...s.bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }))]
    const payload = decodeEntry(K, { bars: deep, meta: encodeMeta(s) }, { extended: false })
    let r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload }, ctx)
    expect(r.extWhole).toBe(false)
    expect(ethIn(r, BAND[0], BAND[1])).toEqual([])                       // (NON-VACUITY: the band is in the copy)
    r = reduce(r, answer(ANS), ctx)
    expect(r.bars[0].t).toBe(ANS[0].t)
    expect(r.restFrom).toBe(ANS[0].t)
    r = reduce(r, lake(LAKE), ctx)
    expect(holdsAll(r, LAKE)).toEqual([])
  })

  it('EB4d a copy restored whole is not looked at again (its thin day with no pre/post-market trade stays)', () => {
    const thin = etUnix(DAYS[LAST - 6], 0)
    const saved = both(LAST - 25, LAST).filter((r) => r.t < thin || r.t >= thin + 86400 || isRthBar(r.t))
    expect(extBandEnd(saved, ANS[0].t, '15'), 'NON-VACUITY: the look would cut it').not.toBeNull()
    let r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { bars: saved, ext_whole: true } }, ctx)
    expect(r.extWhole).toBe(null)
    r = reduce(r, answer(ANS), ctx)
    expect(r.bars[0].t).toBe(saved[0].t)
    expect(r.extWhole).toBe(true)
  })

  it('EB4b a copy saved after an extended answer carries the mark', () => {
    let s = reduce(initialState(K, ctx), device(DEV), ctx)
    s = reduce(s, answer(ANS), ctx)
    s = reduce(s, lake(LAKE), ctx)
    expect(encodeMeta(s).extWhole).toBe(true)
  })

  it('EB5 ETH packs on: a regular copy joins an x15 entry, then the answer and the lake: every ETH bar held', () => {
    const X15 = both(LAST - 9, LAST)                                     // the x15 pack: 10 days of both sessions
    let s = reduce(initialState(K, ctx), device(X15, { eth: true }), ctx)
    expect(s.deviceExt).toBe(true)
    s = reduce(s, device(DEV), ctx)                                      // the second door (persist `deeper`)
    expect(s.deviceExt).toBe(false)
    s = reduce(s, answer(ANS), ctx)
    // the x15 rows stay (both sessions); the main pack's regular rows below them go
    expect(s.bars[0].t).toBe(X15[0].t)
    expect(holdsAll(s, X15)).toEqual([])
    s = reduce(s, lake(LAKE), ctx)
    expect(holdsAll(s, LAKE.filter((r) => r.t >= DEV[0].t && r.t < X15[0].t))).toEqual([])
  })

  it('EB5b ETH packs on, the x15 copy alone: nothing is cut', () => {
    const X15 = both(LAST - 9, LAST)
    let s = reduce(initialState(K, ctx), device(X15, { eth: true }), ctx)
    s = reduce(s, answer(ANS), ctx)
    expect(s.bars[0].t).toBe(X15[0].t)
  })

  it('EB6 a regular-hours answer keeps the device\'s rows (a regular chart, unchanged) and is not whole', () => {
    let s = reduce(initialState(K, ctx), device(DEV), ctx)
    s = reduce(s, answer(ANS, 'rth'), ctx)
    expect(s.bars[0].t).toBe(DEV[0].t)
    expect(s.extWhole).toBe(false)
    expect(encodeMeta(s).extWhole).toBeUndefined()
  })

  it('EB7 60m and D: unchanged', () => {
    const K60 = keyOf({ sym: 'SIM', tf: '60' })
    const hours = rth(both(LAST - 25, LAST, 60))
    const ans60 = both(LAST - 4, LAST, 60)
    let s = reduce(initialState(K60, ctx), device(hours), ctx)
    s = reduce(s, { ...answer(ans60, 'eth'), payload: { ...answer(ans60, 'eth').payload, cache_key: 'b1:SIM:60:rth-tv', grid: 'rth-tv' } }, ctx)
    expect(s.bars[0].t).toBeLessThan(ans60[0].t)
    const KD = keyOf({ sym: 'SIM', tf: 'D' })
    const days = DAYS.map((d) => ({ t: d, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }))
    let d = reduce(initialState(KD, ctx), device(days), ctx)
    d = reduce(d, { type: ACTION.REST_FULL, payload: { bars: days.slice(-5), contract: 1, grid: 'plain', session: null, cache_key: 'b1:SIM:D:plain', series_rev: 1, history_rev: 5, developing: null } }, ctx)
    expect(d.bars.length).toBe(days.length)
    expect(d.extWhole).toBeNull()
    expect(s.extWhole).toBeNull()
  })

  it('EB8 a device copy superseding a saved copy keeps the saved pre/post-market rows in its span', () => {
    const saved = both(LAST - 25, LAST)
    let s = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { bars: saved, cache_key: 'b1:SIM:15:eth-clock', history_rev: 5, series_rev: 900 } }, ctx)
    s = reduce(s, device(DEV, { built_at: 10 }), ctx)                    // built after the saved history (5)
    expect(holdsAll(s, saved)).toEqual([])
  })

  it('EB9 extBandEnd: lake days are whole, the look is bounded, only shared keys', () => {
    const day = (i, lk) => rth(both(i, i)).map((r) => (lk ? { ...r, lk: true } : r))
    const top = both(LAST, LAST)
    expect(extBandEnd([...day(LAST - 1, false), ...top], top[0].t, '15')).toBe(day(LAST - 1, false).at(-1).t)
    expect(extBandEnd([...day(LAST - 1, true), ...top], top[0].t, '15')).toBeNull()
    // a band day older than the look (the pack's depth in days) is not seen
    // (1m: five ET days; the rows' spacing does not matter to the look)
    expect(bandDaysOf('1')).toBe(5)
    const far = LAST - bandDaysOf('1') - 1
    expect(extBandEnd([...day(far, false), ...both(far + 1, LAST - 1), ...top], top[0].t, '1')).toBeNull()
    expect(extBandEnd([...day(far + 1, false), ...both(far + 2, LAST - 1), ...top], top[0].t, '1')).toBe(day(far + 1, false).at(-1).t)
    expect(['1', '5', '15', '30', '60', '60e', 'D', 'W', 'M'].map((tf) => sharedSessionKey(keyOf({ sym: 'SIM', tf })))).toEqual([true, true, true, true, false, false, false, false, false])
    expect(sharedSessionKey(keyOf({ sym: 'SIM', tf: '60', session: 'eth' }))).toBe(false)
  })
})
