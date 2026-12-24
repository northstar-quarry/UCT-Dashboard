// ⭐⭐ (2026-12-21) SAME ROWS (adapter.js): a drawn row keeps its object across an answer that only re-sources it, and rows
// that all do keep their array. Through the REAL reducer (the store's rows as it makes them) and the chart's own tail
// rule (chart/tailDerive tailStart). Synthetic symbols and prices only.
//   SR1 the server's first answer over the device's copy, the same candles: the store's array and every row it carries
//       are NEW objects (non-vacuity: where the identity is lost), the array handed out is THE SAME ARRAY
//   SR2 ...an answer that moved ONE closed row's price: a new array in which exactly that row is new (the store's own
//       row), every other row the object already drawn
//   SR3 ...one closed row's VOLUME only: the same, that row
//   SR4 ...a split-adjusted answer (every row moved): no row kept, the store's own array (no copy)
//   SR5 ...an answer with one NEWER closed row: every older row in place, so the chart's tail path applies (tailStart);
//       on the store's own arrays it does not (non-vacuity: this is what a one-bar change cost)
//   SR6 ...an answer DEEPER than the copy: the rows already drawn keep their objects behind the older ones
//   SR7 a daily key (its rows are copies: the time becomes the label date): an equal answer, and a change of a mark
//       alone (the same store rows), hand out the same array; it was a new array of reused rows each time
//   SR8 EXACT: over seeded answers (rows moved, appended, joined in front, re-sourced), the array handed out always
//       equals the store's rows value for value, and each row is the store's own or an object equal to it
//   SR9 a developing row equal to the one last handed out is that object (the whole array is the same); one that
//       moved is a new last row on the same closed rows
//   SR10 a caller-owned (static) array is never another caller's, however equal
//   SR11 the slot is weighed by the rows it keeps, and a revision that keeps none weighs nothing
//   OFF forced off, and wherever neighbor frames are off: every array is the store's own again (the control of SR1 / SR5)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf, ACTION, unixToDateLabel } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { legacyBars, legacyRowStats, staticSnapshot, sameDrawnRow, _resetAdapterMemos, _adapterMemoStats, __setSameRowsForTests } from './adapter'
import { tailStart } from '../../components/chart/tailDerive'
import { __setNeighborFramesForTests } from '../../components/chart/neighborFrames'

const DAY = '2026-11-18'
const T = (m) => etUnix(DAY, m)
const NOW = T(691) * 1000                                       // 11:31:00 ET
const ctx = { nowMs: NOW, streamLive: true }
const K = keyOf({ sym: 'SIM', tf: '5' })
const bar = (m, k = 1) => ({ t: T(m), o: 100 * k, h: 101 * k, l: 99 * k, c: 100.5 * k, v: 10 })
const closed = (fromM, lastM, k = 1) => { const o = []; for (let m = fromM; m <= lastM; m += 5) o.push(bar(m, k)); return o }
const device = (bars, extra = {}) => ({ type: ACTION.DEVICE_HIT, payload: { sym: 'SIM', bars, saved_at: NOW, through: T(690), ...extra } })
const answer = (bars, extra = {}) => ({
  type: ACTION.REST_FULL, payload: {
    bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock', series_rev: 1000, history_rev: 5,
    verified_through: T(690), complete_through: T(690), tail_status: 'verified', developing: null, ...extra,
  },
})
const drawn = (r) => ({ t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v })
const withDevice = (rows = closed(570, 685)) => reduce(initialState(K, ctx), device(rows), ctx)
const newAt = (a, b) => b.map((r, i) => (r === a[i] ? -1 : i)).filter((i) => i >= 0)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); _resetAdapterMemos(); __setSameRowsForTests(true) })
afterEach(() => { vi.useRealTimers(); __setSameRowsForTests(null) })

describe('a drawn row keeps its object, and rows that all do keep their array', () => {
  it('SR1 the first answer over the device copy, the same candles: the same array', () => {
    const s0 = withDevice()
    const a = legacyBars(s0)
    expect(a, 'NON-VACUITY: an intraday key is handed its own rows').toBe(s0.bars)
    const s1 = reduce(s0, answer(closed(570, 685)), ctx)
    expect(s1.restSeen).toBe(true)
    expect(s1.bars, 'NON-VACUITY: the store made a new array').not.toBe(s0.bars)
    expect(s1.bars.every((r, i) => r !== s0.bars[i] && r.src === 'rest' && s0.bars[i].src === 'local'), 'NON-VACUITY: ...of new objects, re-sourced').toBe(true)
    expect(s1.bars.map(drawn), 'NON-VACUITY: the same candles').toEqual(s0.bars.map(drawn))
    const kept0 = legacyRowStats().kept
    const b = legacyBars(s1)
    expect(b).toBe(a)
    expect(legacyRowStats().kept - kept0).toBe(1)
    // (a second, later revision of the same candles: still that array)
    const s2 = reduce(s1, answer(closed(570, 685), { series_rev: 1001, verified_through: T(691) }), ctx)
    expect(s2).not.toBe(s1)
    expect(legacyBars(s2)).toBe(a)
  })

  it.each([
    ['SR2 a price', (r) => ({ ...r, c: r.c + 0.25, h: r.h + 0.25 })],
    ['SR3 the volume only', (r) => ({ ...r, v: r.v + 7 })],
  ])('%s of one closed row moved: exactly that row is new', (_name, move) => {
    const s0 = withDevice()
    const a = legacyBars(s0)
    const rows = closed(570, 685)
    const k = rows.length - 4
    rows[k] = move(rows[k])
    const s1 = reduce(s0, answer(rows), ctx)
    const b = legacyBars(s1)
    expect(b).not.toBe(a)
    expect(newAt(a, b), 'the rows that are not the objects already drawn').toEqual([k])
    expect(b[k], 'the moved row is the store\u2019s own').toBe(s1.bars[k])
    expect(drawn(b[k])).toEqual(drawn(rows[k]))
    expect(b.map(drawn)).toEqual(s1.bars.map(drawn))
  })

  it('SR4 a split-adjusted answer (every row moved): no row kept, the store\u2019s own array', () => {
    const s0 = withDevice()
    const a = legacyBars(s0)
    const s1 = reduce(s0, answer(closed(570, 685, 0.5)), ctx)
    expect(s1.bars[0].o, 'NON-VACUITY: the answer\u2019s basis').toBe(50)
    const b = legacyBars(s1)
    expect(b, 'no copy: the store\u2019s array').toBe(s1.bars)
    expect(b.some((r) => a.includes(r))).toBe(false)
  })

  it('SR5 one newer closed row: every older row in place, the chart\u2019s tail path applies', () => {
    const s0 = withDevice()
    const a = legacyBars(s0)
    vi.setSystemTime(T(696) * 1000)
    const s1 = reduce(s0, answer(closed(570, 690), { verified_through: T(695), complete_through: T(695) }), { ...ctx, nowMs: T(696) * 1000 })
    expect(s1.bars.length).toBe(s0.bars.length + 1)
    expect(tailStart(s0.bars, s1.bars), 'NON-VACUITY: on the store\u2019s own arrays every row is a new object: no tail').toBe(-1)
    const b = legacyBars(s1)
    expect(b.length).toBe(a.length + 1)
    expect(newAt(a, b)).toEqual([a.length])
    expect(b[a.length]).toBe(s1.bars[a.length])
    expect(tailStart(a, b), 'the previous newest row').toBe(a.length - 1)
    expect(b.map(drawn)).toEqual(s1.bars.map(drawn))
  })

  it('SR6 an answer deeper than the copy: the drawn rows keep their objects behind the older ones', () => {
    const s0 = withDevice(closed(600, 685))
    const a = legacyBars(s0)
    const s1 = reduce(s0, answer(closed(570, 685)), ctx)
    const b = legacyBars(s1)
    const off = b.length - a.length
    expect(off).toBe(6)
    expect(b.slice(off).every((r, i) => r === a[i])).toBe(true)
    expect(b.slice(0, off).every((r, i) => r === s1.bars[i])).toBe(true)
    expect(b.map(drawn)).toEqual(s1.bars.map(drawn))
  })

  it('SR7 a daily key: an equal answer, and a mark alone, hand out the same array', () => {
    const KD = keyOf({ sym: 'SIM', tf: 'D' })
    const D0 = Date.UTC(2026, 8, 1) / 1000
    const days = (n) => { const o = []; for (let i = 0; i < n; i++) o.push({ t: unixToDateLabel(D0 + i * 86400), o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 100 + i }); return o }
    const ans = (extra = {}) => ({ type: ACTION.REST_FULL, payload: { bars: days(40), contract: 1, cache_key: 'b1:SIM:D:plain', series_rev: 5, history_rev: 2, tail_status: 'ok', developing: null, ...extra } })
    const s0 = reduce(initialState(KD, ctx), { type: ACTION.IDB_HIT, payload: { bars: days(40) } }, ctx)
    const a = legacyBars(s0)
    expect(a[0], 'NON-VACUITY: a daily row is a copy (its time is the label date)').not.toBe(s0.bars[0])
    expect(typeof a[0].t).toBe('string')
    const s1 = reduce(s0, ans(), ctx)
    expect(s1.bars).not.toBe(s0.bars)
    expect(legacyBars(s1)).toBe(a)
    // a mark alone: the same store rows under a new base
    const s2 = reduce(s1, ans({ verified_through: D0 + 40 * 86400 }), ctx)
    expect(s2).not.toBe(s1)
    expect(s2.bars, 'NON-VACUITY: the store kept its rows').toBe(s1.bars)
    expect(s2.baseRev).toBeGreaterThan(s1.baseRev)
    expect(legacyBars(s2)).toBe(a)
    // the same days under a newer series revision (every poll of an unsealed series): the store re-makes every row
    const s3 = reduce(s2, ans({ series_rev: 6, verified_through: D0 + 40 * 86400 }), ctx)
    expect(s3.bars.every((r, i) => r !== s2.bars[i]), 'NON-VACUITY: new objects for the same days').toBe(true)
    expect(legacyBars(s3)).toBe(a)
    // one day's close moved: a new array, exactly that day new
    const movedDays = days(40)
    movedDays[30] = { ...movedDays[30], c: movedDays[30].c + 0.25 }
    const s4 = reduce(s3, { ...ans({ series_rev: 7 }), payload: { ...ans({ series_rev: 7 }).payload, bars: movedDays } }, ctx)
    const d = legacyBars(s4)
    expect(d).not.toBe(a)
    expect(newAt(a, d)).toEqual([30])
    expect(d[30].c).toBe(movedDays[30].c)
    // OFF: each was a new array of the same rows (new snapshots: an array is remembered per snapshot)
    _resetAdapterMemos(); __setSameRowsForTests(false)
    const o0 = reduce(initialState(KD, ctx), { type: ACTION.IDB_HIT, payload: { bars: days(40) } }, ctx)
    const o1 = reduce(o0, ans(), ctx)
    const o2 = reduce(o1, ans({ verified_through: D0 + 40 * 86400 }), ctx)
    const a0 = legacyBars(o0)
    const a1 = legacyBars(o1)
    expect(a1).not.toBe(a0)
    expect(a1.every((r, i) => r === a0[i])).toBe(true)
    expect(o2.bars).toBe(o1.bars)
    expect(legacyBars(o2)).not.toBe(a1)
  })

  it('SR8 EXACT over seeded answers: the array handed out equals the store\u2019s rows, each row its own or equal to it', () => {
    for (const seed of [3, 17, 101]) {
      _resetAdapterMemos()
      let x = seed
      const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648 }
      let from = 600, last = 660
      let rows = closed(from, last)
      let s = reduce(initialState(K, ctx), device(rows, { through: T(last + 5) }), { ...ctx, nowMs: T(last + 6) * 1000 })
      let keptRows = 0, keptArrays = 0, prev = legacyBars(s)
      for (let step = 0; step < 40; step++) {
        const r = rnd()
        rows = rows.map((b) => ({ ...b }))
        if (r < 0.25) { const i = Math.floor(rnd() * rows.length); rows[i] = { ...rows[i], c: rows[i].c + 0.5, h: rows[i].h + 0.5 } }
        else if (r < 0.4) { const i = Math.floor(rnd() * rows.length); rows[i] = { ...rows[i], v: rows[i].v + 3 } }
        else if (r < 0.6 && last < 900) { last += 5; rows.push(bar(last, 1 + step / 1000)) }
        else if (r < 0.7 && from > 575) { from -= 5; rows.unshift(bar(from, 1 + step / 1000)) }
        // (else: the same rows restated under a newer revision)
        const nowMs = T(last + 6) * 1000
        vi.setSystemTime(nowMs)
        // (nothing sealed: `complete_through` null, so a later answer's correction of any row lands)
        s = reduce(s, answer(rows, { series_rev: 1000 + step, verified_through: T(last + 5), complete_through: null }), { ...ctx, nowMs })
        const out = legacyBars(s)
        expect(out.length).toBe(s.bars.length)
        for (let i = 0; i < out.length; i++) {
          if (out[i] === s.bars[i]) continue
          keptRows++
          expect(sameDrawnRow(out[i], s.bars[i]), `seed ${seed} step ${step} row ${i}`).toBe(true)
          expect(Object.isFrozen(out[i])).toBe(true)
        }
        expect(out.map(drawn)).toEqual(s.bars.map(drawn))
        expect(s.bars.map(drawn), 'NON-VACUITY: the store holds the answer').toEqual(rows.map(drawn))
        if (out === prev) keptArrays++
        prev = out
      }
      expect(keptRows, 'NON-VACUITY: rows were kept').toBeGreaterThan(50)
      expect(keptArrays, 'NON-VACUITY: whole arrays were kept').toBeGreaterThan(3)
    }
  })

  it('SR9 the developing row: an equal one is the object last handed out; a moved one is a new last row', () => {
    const dev = (c) => ({ t: T(690), o: 100, h: 101, l: 99, c, v: 4, rev: 2000 })
    const s0 = reduce(initialState(K, ctx), answer(closed(570, 685), { developing: dev(100.5) }), ctx)
    const a = legacyBars(s0)
    expect(a.length).toBe(s0.bars.length + 1)
    // the same candles and the same forming bar under a newer revision
    const s1 = reduce(s0, answer(closed(570, 685), { series_rev: 1001, verified_through: T(691), developing: dev(100.5) }), ctx)
    expect(s1).not.toBe(s0)
    expect(legacyBars(s1)).toBe(a)
    // closed rows re-sourced (a local copy answered) AND the forming bar moved: the closed rows in place, one new last row
    _resetAdapterMemos()
    const l0 = reduce(initialState(K, ctx), device([...closed(570, 685), dev(100.5)], { forming_t: T(690) }), ctx)
    expect(l0.developing?.t, 'NON-VACUITY: the copy holds a forming bar').toBe(T(690))
    const la = legacyBars(l0)
    const l1 = reduce(l0, answer(closed(570, 685), { developing: dev(100.9) }), ctx)
    const lb = legacyBars(l1)
    expect(lb).not.toBe(la)
    expect(newAt(la, lb)).toEqual([la.length - 1])
    expect(lb.at(-1).c).toBe(100.9)
    expect(tailStart(la, lb)).toBe(la.length - 1)
  })

  it('SR10 a caller-owned array is never another caller\u2019s', () => {
    const rowsA = closed(570, 600).map((r) => Object.freeze(r))
    const rowsB = closed(570, 600).map((r) => Object.freeze(r))
    expect(legacyBars(staticSnapshot(rowsA, { key: 'static', tf: '5' }))).toBe(rowsA)
    expect(legacyBars(staticSnapshot(rowsB, { key: 'static', tf: '5' }))).toBe(rowsB)
  })

  it('SR11 the slot is weighed by the rows it keeps; a revision that keeps none weighs nothing', () => {
    const s0 = withDevice()
    legacyBars(s0)
    expect(_adapterMemoStats().legacy.bars, 'the store\u2019s own rows cost nothing').toBe(0)
    const s1 = reduce(s0, answer(closed(570, 685)), ctx)
    legacyBars(s1)
    expect(_adapterMemoStats().legacy.bars, 'every row kept is an object the store no longer holds').toBe(s1.bars.length)
    const s2 = reduce(s1, answer(closed(570, 685, 0.5), { history_rev: 6 }), ctx)
    expect(legacyBars(s2)).toBe(s2.bars)
    expect(_adapterMemoStats().legacy.bars).toBe(0)
  })

  it('OFF (the control): every array is the store\u2019s own again', () => {
    __setSameRowsForTests(false)
    const s0 = withDevice()
    const a = legacyBars(s0)
    const s1 = reduce(s0, answer(closed(570, 685)), ctx)
    const b = legacyBars(s1)
    expect(b).toBe(s1.bars)
    expect(b).not.toBe(a)
    expect(tailStart(a, b)).toBe(-1)
  })

  it('OFF with neighbor frames off (their switch, the chart-speed kill): the store\u2019s own array too', () => {
    __setSameRowsForTests(null)
    __setNeighborFramesForTests(false)
    try {
      const s0 = withDevice()
      const a = legacyBars(s0)
      const s1 = reduce(s0, answer(closed(570, 685)), ctx)
      expect(legacyBars(s1)).toBe(s1.bars)
      expect(legacyBars(s1)).not.toBe(a)
    } finally { __setNeighborFramesForTests(null) }
  })
})
