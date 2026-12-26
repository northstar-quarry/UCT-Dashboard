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
//   R1-R5 (review of #6538): F1 a restored whole copy keeps its mark through a delta; F2 a band day is a day of device rows
//       alone (a thin day is whole, painted rows never go); F3 `rthShown` defers the cut; F9 the cut's marks and seals
//   EB8 a device copy superseding a saved copy of both sessions (`_deviceOverSaved`) keeps the saved pre/post-market rows
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState, ingestCounts } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { isRthBar } from '../../components/chart/barTime'
import { decodeEntry, encodeMeta, toCacheRows } from './persist'
import { extBandEnd, bandDaysOf, sharedSessionKey, legacyBandRow } from './extBand'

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
const noD = (r) => { const o = { ...r }; delete o.d; return o }        // (a saved row without the device mark)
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
    // ⛔ (review R2-F1) ...with a thin lake day inside the device's span (no pre/post-market trade): the device's rows win
    // its regular buckets (`_wins`), yet the day is not the device's alone. Nothing is cut, every lake row is held.
    const thinDay = etUnix(DAYS[LAST - 6], 0)
    const thinLake = LAKE.filter((r) => r.t < thinDay || r.t >= thinDay + 86400 || isRthBar(r.t))
    for (const dev of [DEV, DEV.map((r) => ({ ...r, v: 2000 }))]) {                // (equal volumes, and the device's larger)
      let t = reduce(initialState(K, ctx), device(dev), ctx)
      t = reduce(t, lake(thinLake), ctx)
      const day = t.bars.filter((b) => b.t >= thinDay && b.t < thinDay + 86400)
      expect(day.length, 'NON-VACUITY: the thin day is held, inside the device span').toBeGreaterThan(0)
      expect(dev[0].t).toBeLessThan(thinDay)
      expect(day.filter((b) => b.dv), 'no row of a shared bucket keeps the device mark').toEqual([])
      t = reduce(t, answer(ANS), ctx)
      expect(t.extCut).toBe(0)
      expect(t.bars[0].t).toBe(thinLake[0].t)
      expect(holdsAll(t, thinLake.filter((r) => r.t < ANS[0].t))).toEqual([])
    }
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
    // a copy saved by a regular-hours chart: device rows below the answer, the answer, no whole mark
    let s = reduce(initialState(K, ctx), answer(ANS, 'rth'), ctx)
    s = reduce(s, device(DEV), ctx)
    const meta = encodeMeta(s)
    expect(meta.extWhole).toBeUndefined()
    expect(meta.dv).toBe(1)
    const rows = toCacheRows(s)
    expect(rows.filter((r) => r.d === 1).length, 'NON-VACUITY: the device rows are saved marked').toBe(DEV.filter((r) => r.t < ANS[0].t).length)
    // (and the lake's both-session depth below the device's rows, as a saved copy holds it)
    const deep = [...LAKE.filter((r) => r.t < DEV[0].t), ...rows]
    const rec = { bars: deep, meta }
    const ext = decodeEntry(K, rec, { extended: true })
    expect(ext.bars.every((b) => b.t >= ANS[0].t)).toBe(true)
    expect(ext.bars.length).toBe(ANS.length)
    const reg = decodeEntry(K, rec, { extended: false })
    expect(reg.bars).toBe(deep)
    const marked = decodeEntry(K, { bars: deep, meta: { ...meta, extWhole: true } }, { extended: true })
    expect(marked.bars).toBe(deep)
    // a copy saved BEFORE the device mark (no `dv` meta, no `d` rows): judged by its minutes
    const legacyMeta = { ...meta }; delete legacyMeta.dv
    const legacy = decodeEntry(K, { bars: deep.map(noD), meta: legacyMeta }, { extended: true })
    expect(legacy.bars.length).toBe(ANS.length)
    // ...a copy written with the mark and NO device row is never cut by its minutes (a thin day is whole)
    const noDev = decodeEntry(K, { bars: deep.map(noD), meta }, { extended: true })
    expect(noDev.bars.length).toBe(deep.length)
    // restored, answered, and the lake: the band is whole
    let r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: ext }, ctx)
    r = reduce(r, answer(ANS), ctx)
    r = reduce(r, lake(LAKE), ctx)
    expect(holdsAll(r, LAKE.filter((x) => x.t >= BAND[0] && x.t < BAND[1]))).toEqual([])
    expect([ext.ext_whole, ext.decoded_ext]).toEqual([true, true])
    expect([reg.ext_whole, reg.decoded_ext]).toEqual([undefined, false])
    expect(marked.decoded_ext).toBeUndefined()                           // (F4: a marked copy's decode depends on no session)
  })

  it('EB4c a restored copy with the band that the decode did not cut (a regular view then): the extended answer cuts it', () => {
    let s = reduce(initialState(K, ctx), answer(ANS, 'rth'), ctx)
    s = reduce(s, device(DEV), ctx)
    const deep = [...LAKE.filter((r) => r.t < DEV[0].t), ...toCacheRows(s)]
    const payload = decodeEntry(K, { bars: deep, meta: encodeMeta(s) }, { extended: false })
    let r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload }, ctx)
    expect(r.extWhole).toBe(false)
    expect(r.bars.filter((b) => b.dv).length, 'the saved device mark comes back').toBeGreaterThan(0)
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
    expect(extBandEnd(saved, ANS[0].t, '15', { bandRow: legacyBandRow }), 'NON-VACUITY: the minutes would cut it').not.toBeNull()
    // (its thin day even carries the device mark, as a copy saved under the mark may: the whole mark is the word that counts)
    const marked = saved.map((r) => (r.t >= thin && r.t < thin + 86400 ? { ...r, d: 1 } : r))
    let r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { bars: marked, ext_whole: true } }, ctx)
    expect(r.extWhole).toBe(true)                                        // (F1)
    expect(extBandEnd(r.bars, ANS[0].t, '15'), 'NON-VACUITY: the device mark alone would cut it').not.toBeNull()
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

  it('EB9 extBandEnd: a band day is a day of device rows alone; the look is bounded; only shared keys', () => {
    const day = (i, mark) => rth(both(i, i)).map((r) => (mark ? { ...r, ...mark } : r))
    const top = both(LAST, LAST)
    expect(extBandEnd([...day(LAST - 1, { dv: true }), ...top], top[0].t, '15')).toBe(day(LAST - 1).at(-1).t)
    // a thin day with no pre/post-market trade held from anywhere else is whole
    expect(extBandEnd([...day(LAST - 1, null), ...top], top[0].t, '15')).toBeNull()
    expect(extBandEnd([...day(LAST - 1, { lk: true }), ...top], top[0].t, '15')).toBeNull()
    // ...one device row on a day another source also holds: not the device's alone
    const mixed = day(LAST - 1, { dv: true }); mixed[3] = { ...mixed[3], dv: undefined }
    expect(extBandEnd([...mixed, ...top], top[0].t, '15')).toBeNull()
    // the minutes rule of a copy saved before the mark: no pre/post-market row and no lake row; `adjacent`: up to `below` only
    expect(extBandEnd([...day(LAST - 1, null), ...top], top[0].t, '15', { bandRow: legacyBandRow })).toBe(day(LAST - 1).at(-1).t)
    expect(extBandEnd([...day(LAST - 2, null), ...both(LAST - 1, LAST - 1), ...top], top[0].t, '15', { bandRow: legacyBandRow })).toBe(day(LAST - 2).at(-1).t)
    expect(extBandEnd([...day(LAST - 2, null), ...both(LAST - 1, LAST - 1), ...top], top[0].t, '15', { bandRow: legacyBandRow, adjacent: true })).toBeNull()
    expect(extBandEnd([...day(LAST - 1, { lk: true }), ...top], top[0].t, '15', { bandRow: legacyBandRow })).toBeNull()
    // a band day older than the look (the pack's depth in days) is not seen
    // (1m: five ET days; the rows' spacing does not matter to the look)
    expect(bandDaysOf('1')).toBe(5)
    const far = LAST - bandDaysOf('1') - 1
    expect(extBandEnd([...day(far, { dv: true }), ...both(far + 1, LAST - 1), ...top], top[0].t, '1')).toBeNull()
    expect(extBandEnd([...day(far + 1, { dv: true }), ...both(far + 2, LAST - 1), ...top], top[0].t, '1')).toBe(day(far + 1).at(-1).t)
    expect(['1', '5', '15', '30', '60', '60e', 'D', 'W', 'M'].map((tf) => sharedSessionKey(keyOf({ sym: 'SIM', tf })))).toEqual([true, true, true, true, false, false, false, false, false])
    expect(sharedSessionKey(keyOf({ sym: 'SIM', tf: '60', session: 'eth' }))).toBe(false)
  })

  // ── Round 2 (review of #6538) ──
  const thin = etUnix(DAYS[LAST - 6], 0)
  // a WHOLE copy of both sessions with one thin day (no pre/post trade), as IndexedDB stores it (no `lk`)
  const savedWhole = both(LAST - 25, LAST).filter((r) => r.t < thin || r.t >= thin + 86400 || isRthBar(r.t))
  const wholeMeta = () => {
    let s = reduce(initialState(K, ctx), answer(savedWhole.filter((r) => r.t >= ANS[0].t)), ctx)
    s = reduce(s, lake(savedWhole), ctx)
    return { s, meta: encodeMeta(s) }
  }

  it('R1 (F1) a restored copy marked whole stays marked through a since= delta: the next load does not look again', () => {
    const { meta } = wholeMeta()
    const un = { ...meta }; delete un.extWhole; delete un.dv                // (a copy saved before the deploy)
    const dec = decodeEntry(K, { bars: savedWhole, meta: un }, { extended: true })
    expect(dec.ext_whole).toBe(true)
    let r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: dec }, ctx)
    expect(r.extWhole).toBe(true)
    const last = r.bars.at(-1).t
    r = reduce(r, { type: ACTION.REST_DELTA, payload: { ...answer([row(last)]).payload, since: last } }, ctx)
    expect(r.restSeen).toBe(true)
    expect(encodeMeta(r).extWhole).toBe(true)
    // ...and a regular-hours device copy joining the restored copy still takes the mark away
    const j = reduce(reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: dec }, ctx), device(DEV), ctx)
    expect(j.extWhole).toBe(false)
  })

  it('R2 (F2, P1) a marked whole thin copy survives decode; a copy with the device mark and no device row is never cut', () => {
    const { s, meta } = wholeMeta()
    expect(s.bars.length).toBe(savedWhole.length)
    expect(meta.extWhole).toBe(true)
    expect(decodeEntry(K, { bars: savedWhole, meta }, { extended: true }).bars.length).toBe(savedWhole.length)
    expect(meta.dv, 'no device row: the record is written as before').toBeUndefined()
    const un = { ...meta }; delete un.extWhole
    // unmarked, written beside device rows (`dv`): judged by the device mark, so the thin day is whole
    expect(decodeEntry(K, { bars: toCacheRows(s), meta: { ...un, dv: 1 } }, { extended: true }).bars.length).toBe(savedWhole.length)
    // unmarked with no device mark (every copy saved before the deploy): the one-time look by the minutes reads only the
    // days reaching up to the server's rows, so a thin day with whole days above it is kept; the restore is marked whole
    const legacy = decodeEntry(K, { bars: savedWhole, meta: un }, { extended: true })
    expect(legacy.bars.length).toBe(savedWhole.length)
    expect(legacy.ext_whole).toBe(true)
    // ...the one case it cannot tell: the thin day IS the day below the server's rows. Cut, once (named in the PR)
    const edge = etUnix(DAYS[LAST - 5], 0)
    const edgeCopy = both(LAST - 25, LAST).filter((r) => r.t < edge || r.t >= edge + 86400 || isRthBar(r.t))
    expect(decodeEntry(K, { bars: edgeCopy, meta: un }, { extended: true }).bars[0].t).toBeGreaterThan(edge)
  })

  it('R3 (F2, P3) a whole saved copy on an extended view, a regular device copy, a FULL extended answer: no painted row goes', () => {
    const { meta } = wholeMeta()
    const dec = decodeEntry(K, { bars: savedWhole, meta }, { extended: true })
    let r = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: dec }, ctx)
    const painted = r.bars.map((b) => b.t)
    r = reduce(r, device(DEV), ctx)
    expect([r.extWhole, r.deviceRows]).toEqual([false, true])             // (NON-VACUITY: rule 1 looks)
    expect(r.bars.filter((b) => b.dv && b.t >= thin && b.t < thin + 86400)).toEqual([])   // (the thin day is not the device's alone)
    r = reduce(r, answer(ANS), ctx)
    const held = new Set(r.bars.map((b) => b.t))
    expect(painted.filter((t) => !held.has(t))).toEqual([])
    expect(r.extCut).toBe(0)
  })

  it('R4 (F3, P4) a regular-hours chart shows the key too (`rthShown`): the extended answer cuts nothing, the entry stays not whole', () => {
    let s = reduce(initialState(K, ctx), device(DEV), ctx)
    const before = s.bars.filter((b) => isRthBar(b.t)).length
    const a = answer(ANS)
    const shown = reduce(s, { ...a, rthShown: true }, ctx)
    expect(shown.bars.filter((b) => isRthBar(b.t)).length).toBeGreaterThanOrEqual(before)
    expect(shown.extWhole).toBe(false)
    expect(encodeMeta(shown).extWhole).toBeUndefined()
    const alone = reduce(s, a, ctx)
    expect(alone.bars[0].t, 'CONTROL: without it the cut runs').toBe(ANS[0].t)
    expect(alone.extCut).toBe(DEV.filter((r) => r.t < ANS[0].t).length)
  })

  it('R6 (F2) a thin lake day the device copy joins is not the device\'s alone: the lake\'s depth is not cut', () => {
    const thinLake = LAKE.filter((r) => r.t < thin || r.t >= thin + 86400 || isRthBar(r.t))
    let s = reduce(initialState(K, ctx), lake(thinLake), ctx)
    s = reduce(s, device(DEV.map((r) => ({ ...r, v: 2000 }))), ctx)               // (the device's complete rows: more volume)
    expect(s.bars.filter((b) => b.t >= thin && b.t < thin + 86400).length, 'NON-VACUITY: the thin day is held').toBeGreaterThan(0)
    expect(s.bars.filter((b) => b.t >= thin && b.t < thin + 86400 && b.v === 2000).length, 'NON-VACUITY: the device\'s rows won the merge').toBeGreaterThan(0)
    s = reduce(s, answer(ANS), ctx)
    expect(s.extCut).toBe(0)
    expect(s.bars[0].t).toBe(thinLake[0].t)
  })

  it('R7 (review R3, Q6) a lake on ANOTHER basis is refused whole: the same entry, every device mark kept, the band still cut', () => {
    const s = reduce(initialState(K, ctx), device(DEV), ctx)
    const marks = s.bars.filter((b) => b.dv).length
    expect(marks, 'NON-VACUITY').toBe(DEV.length)
    // (a corporate action between the two builds: every price of the lake's twice the device's)
    const other = LAKE.map((r) => ({ ...r, o: r.o * 2, h: r.h * 2, l: r.l * 2, c: r.c * 2 }))
    const r = reduce(s, lake(other), ctx)
    expect(r).toBe(s)
    const a = reduce(r, answer(ANS), ctx)
    expect(a.extCut).toBe(DEV.filter((x) => x.t < ANS[0].t).length)
    expect(a.bars[0].t).toBe(ANS[0].t)
    // CONTROL: the same lake on the device's basis joins, and its shared buckets lose the mark
    const j = reduce(s, lake(LAKE), ctx)
    expect(j.bars.filter((b) => b.dv).length).toBeLessThan(marks)
  })

  it('R8 (review R3, cost) the strip walks the held rows and looks up only marked ones: a join onto an entry with none looks up nothing', () => {
    const look = () => ingestCounts().dvLookups || 0
    const big = both(0, LAST)                                              // (every row of the fixture, both sessions)
    const plain = reduce(initialState(K, ctx), lake(big.filter((r) => r.t < ANS[0].t)), ctx)
    expect(plain.bars.filter((b) => b.dv)).toEqual([])
    let n0 = look()
    reduce(plain, { type: ACTION.IDB_HIT, payload: { bars: big } }, ctx)    // (a saved copy over all of it: no device row held)
    expect(look() - n0).toBe(0)
    // a device-held entry: one lookup per MARKED held row, never one per incoming row
    const s = reduce(initialState(K, ctx), device(DEV), ctx)
    n0 = look()
    const j = reduce(s, lake(big), ctx)
    expect(look() - n0).toBe(DEV.length)
    expect(big.length, 'NON-VACUITY: many more incoming rows than marked ones').toBeGreaterThan(2 * DEV.length)
    // ⛔ (Q7) a held device row keeps its mark beside an incoming row that is the device's too (`d: 1`, a saved copy)
    const saved = reduce(s, { type: ACTION.IDB_HIT, payload: { bars: DEV.map((r) => ({ ...r, d: 1 })) } }, ctx)
    expect(saved.bars.filter((b) => b.dv).length).toBe(DEV.length)
    expect(j.bars.filter((b) => b.dv).length).toBe(0)
  })

  it('R5 (F9) the cut takes the device\'s whole-series mark, the seals and the hole mark below it', () => {
    // wholeFrom: the device's pack names its series' oldest row
    let w = reduce(initialState(K, ctx), device(DEV, { whole_from: DEV[0].t }), ctx)
    expect(w.wholeFrom, 'NON-VACUITY').toBe(DEV[0].t)
    w = reduce(w, answer(ANS), ctx)
    expect(w.wholeFrom).toBeNull()
    // seals and a hole: a stamped saved copy (sealed through its rows, a hole named) the device copy joins above
    const saved = both(LAST - 25, LAST - 18)
    const sealTo = saved[100].t + 900
    const idb = { type: ACTION.IDB_HIT, payload: { bars: saved, cache_key: 'b1:SIM:15:eth-clock', history_rev: 5, series_rev: 900,
      sealed_spans: [[saved[0].t, sealTo]], complete_through: sealTo, repair_from: saved[300].t } }
    let s = reduce(initialState(K, ctx), idb, ctx)
    expect(s.sealedSpans.length, 'NON-VACUITY: sealed').toBe(1)
    expect(s.localHoleFrom, 'NON-VACUITY: a hole').toBe(saved[300].t)
    s = reduce(s, device(DEV), ctx)
    expect(s.extWhole).toBe(false)
    s = reduce(s, answer(ANS), ctx)
    expect(s.extCut).toBeGreaterThan(0)
    const first = s.bars[0].t
    expect(first).toBeGreaterThan(sealTo)                                  // (the cut reached below the saved rows)
    for (const sp of s.sealedSpans) expect(sp[0], `seal ${sp} starts below the rows held`).toBeGreaterThanOrEqual(first)
    expect(s.localHoleFrom).toBeNull()
    expect(s.restFrom).toBe(first)
  })
})
