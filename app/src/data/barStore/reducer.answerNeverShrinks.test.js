// A FULL ANSWER OF THE SAME SERIES NEVER MAKES HISTORY VANISH (2026-11-29, cloud sweep 46211526393, EVGN D -> 1m).
// Rows went 267 -> 14,743 (the lake joined the shadow's pack copy) -> 267 (the first REST answer, bars(sd-partial)) -> 4,309
// -> 14,743 (the SAME lake rows, back through two scroll-back windows). The entry held NO identity before that answer (a pack
// seed and a lake load carry no cache_key / history_rev / adj_basis), so neither the cache_key nor the history_rev reset
// could fire: the branch was applyRest's BASIS test. The answer's rows and the lake's disagree non-uniformly on the rows they
// share (an illiquid name: the live-aggregated minutes and the lake's differ in h/l), so `basisVerdict` read 'unknown', and a
// full answer naming its adj_basis discarded every unproven local row: the lake's whole depth. The lake's own window join
// (network _joinLakeWindow: the lake holds the answer's oldest bar, closes agree to 2%) then re-joined the very same rows.
// Rule (the lead): the identity did not change => MERGE into the held rows, never shrink. 'unknown' rows that MEET the
// answer (a row at its oldest bar, closes agree: the window join's seam rule) are kept and stamped; rows that do not reach
// it (a hole) or that are rescaled ('changed', a split) still go. Synthetic prices.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState, basisVerdict, answerReplacesHistory } from './reducer'
import { keyOf, dateLabelToUnix } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const DAYS = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23']
const TODAY = '2026-11-24'
const T = (d, m) => etUnix(d, m)
const NOW = T(TODAY, 13 * 60 + 0) * 1000 + 30_000           // 13:00:30 ET
const ctx = { nowMs: NOW, streamLive: true }
const K = keyOf({ sym: 'SIM', tf: '1' })
const px = (t) => 0.30 + ((t / 60) % 97) * 0.0001
const bar = (t, dh = 0) => ({ t, o: px(t), h: px(t) + 0.0004 + dh, l: px(t) - 0.0004 - dh, c: px(t) + 0.0001, v: 1000 })
const minutes = (d, from, to, dh = 0) => { const o = []; for (let m = from; m < to; m++) o.push(bar(T(d, m), dh)); return o }
const session = (d, dh = 0) => minutes(d, 570, 960, dh)
// the answer: yesterday's last 57 minutes and today's 210 (267 rows), the live aggregate's h/l
const answerRows = (dh = 0.002) => [...minutes('2026-11-23', 903, 960, dh), ...minutes(TODAY, 570, 780, dh)]
const lakeRows = () => DAYS.flatMap((d) => session(d))               // the lake: through yesterday's close
const packRows = () => [...minutes('2026-11-23', 902, 960), ...minutes(TODAY, 570, 780)]   // the universe pack: 268 newest
const full = (bars, x = {}) => ({ type: 'rest-full', payload: { bars, contract: 1, grid: 'session', session: 'rth',
  cache_key: 'b1:SIM:1:session', series_rev: 3000, history_rev: 5, adj_basis: 'A',
  complete_through: T(TODAY, 780), verified_through: Math.floor(NOW / 1000) - 5, tail_status: 'verified', ...x } })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** The EVGN entry before its first answer: the pack's 268 newest rows, the lake's depth joined onto them. */
function heldBeforeAnswer(lake = lakeRows(), pack = packRows()) {
  const s0 = reduce(initialState(K, ctx), { type: 'seed-from-pack', key: K, payload: { bars: pack } }, ctx)
  const s1 = reduce(s0, { type: 'lake-hit', key: K, payload: { sym: 'SIM', bars: lake } }, ctx)
  return { s0, s1 }
}

describe('a full answer of the same series never makes history vanish', () => {
  it('REPRO: the EVGN shape is the basis branch (no identity held), verdict unknown', () => {
    const { s0, s1 } = heldBeforeAnswer()
    expect(s0.bars.length).toBe(268)
    expect(s1.bars.length).toBeGreaterThan(2000)                          // the lake joined (proved on the pack's rows)
    expect([s1.cacheKey, s1.historyRev, s1.adjBasis]).toEqual([null, null, null])   // no identity to change
    const ans = answerRows()
    // the rows the entry holds where the answer has rows: the answer's h/l differ non-uniformly from them
    const local = s1.bars.filter((b) => b.src === 'local')
    expect(basisVerdict(local, ans.map((b) => ({ ...b })))).toBe('unknown')
  })

  it('the first full answer keeps the lake depth that meets it (merge, never shrink), stamped with its basis', () => {
    const { s1 } = heldBeforeAnswer()
    const ans = answerRows()
    const s2 = reduce(s1, full(ans), ctx)
    expect(s2.bars[0].t, 'the deep history is still there').toBe(s1.bars[0].t)
    expect(s2.bars.length).toBeGreaterThanOrEqual(s1.bars.length - 1)
    // the answer owns every bucket it carries
    const at = new Map(s2.bars.map((b) => [b.t, b]))
    for (const r of ans) expect(at.get(r.t)?.h).toBeCloseTo(r.h, 9)
    // older rows are kept and stamped (proven for the next answer, which shares nothing with them)
    const older = s2.bars.filter((b) => b.t < ans[0].t)
    expect(older.length).toBeGreaterThan(2000)
    expect(older.every((b) => b.ab === 'A')).toBe(true)
    expect(s2.invalidatedFor).not.toBe('basis')
    const s3 = reduce(s2, full(ans.slice(-60), { series_rev: 3001 }), ctx)
    expect(s3.bars[0].t, 'and the next (shorter) answer keeps it too').toBe(s1.bars[0].t)
  })

  it('a shorter sd-partial answer of the SAME identity after a deep answer merges (never replaces)', () => {
    const deep = reduce(initialState(K, ctx), full([...lakeRows(), ...minutes(TODAY, 570, 780)]), ctx)
    const short = reduce(deep, full(minutes(TODAY, 600, 780), { series_rev: 3001 }), ctx)
    expect(short.bars[0].t).toBe(deep.bars[0].t)
    expect(short.bars.length).toBe(deep.bars.length)
  })

  it('CONTROL: lake rows that do not reach the answer (a hole at its oldest bar) still go', () => {
    // the lake ends two days before the answer's oldest bar; the pack is not there to bridge it
    const lake = DAYS.slice(0, 4).flatMap((d) => session(d))
    const s1 = reduce(initialState(K, ctx), { type: 'lake-hit', key: K, payload: { sym: 'SIM', bars: lake } }, ctx)
    const s2 = reduce(s1, full(answerRows()), ctx)
    expect(s2.bars[0].t).toBe(answerRows()[0].t)
    expect(s2.invalidatedFor).toBe('basis')
  })

  it('CONTROL: a seam close that disagrees by more than 2% still goes', () => {
    const ans = answerRows()
    const lake = lakeRows().map((b) => (b.t === ans[0].t ? { ...b, c: b.c * 1.05, h: b.h * 1.05 } : b))
    const s1 = reduce(initialState(K, ctx), { type: 'lake-hit', key: K, payload: { sym: 'SIM', bars: lake } }, ctx)
    const s2 = reduce(s1, full(ans), ctx)
    expect(s2.bars[0].t).toBe(ans[0].t)
  })

  it('CONTROL: a lake on ANOTHER basis (a 1-for-10 reverse split since) still goes', () => {
    const lake = lakeRows().map((b) => ({ ...b, o: b.o / 10, h: b.h / 10, l: b.l / 10, c: b.c / 10, v: b.v * 10 }))
    const s1 = reduce(initialState(K, ctx), { type: 'lake-hit', key: K, payload: { sym: 'SIM', bars: lake } }, ctx)
    const s2 = reduce(s1, full(answerRows(0)), ctx)
    expect(s2.bars[0].t).toBe(answerRows()[0].t)
    expect(s2.bars.every((b) => b.c > 0.2)).toBe(true)
  })

  it('a held answer of ANOTHER identity lands WITH its deeper rows in one reduce, under the window seam rules', () => {
    const deep = reduce(initialState(K, ctx), full([...lakeRows(), ...minutes(TODAY, 570, 780)]), ctx)
    const ans = answerRows(0)
    const act = (deeper) => ({ ...full(ans, { history_rev: 6 }), deeper })
    const older = lakeRows().filter((b) => b.t <= ans[0].t)
    expect(reduce(deep, act(null), ctx).bars[0].t, 'alone: the reset leaves the answer window').toBe(ans[0].t)
    const joined = reduce(deep, act({ bars: older }), ctx)
    expect([joined.historyRev, joined.bars[0].t]).toEqual([6, deep.bars[0].t])
    expect(joined.bars.length).toBe(deep.bars.length)
    // a lake load that does not hold the answer's oldest bar (a hole) is refused; so is a seam close off by > 2%
    expect(reduce(deep, act({ bars: older.filter((b) => b.t < ans[0].t - 3600) }), ctx).bars[0].t).toBe(ans[0].t)
    const offSeam = older.map((b) => (b.t === ans[0].t ? { ...b, c: b.c * 1.05 } : b))
    expect(reduce(deep, act({ bars: offSeam }), ctx).bars[0].t).toBe(ans[0].t)
    // a server window (json) joins by the server window rule (seam close)
    const win = reduce(deep, act({ json: { bars: older, history_rev: 6 } }), ctx)
    expect(win.bars[0].t).toBe(deep.bars[0].t)
    // ...and a server window that does NOT hold the answer's oldest bar (it could end before it: a hole) is refused too
    const short = older.filter((b) => b.t < ans[0].t - 3600)
    expect(reduce(deep, act({ json: { bars: short, history_rev: 6 } }), ctx).bars[0].t, 'a server window joined across a hole').toBe(ans[0].t)
  })

  // ⛔ (review of #3170) a dividend re-adjustment / small re-basing moves older closes by well under 2%: an 'unknown'
  // copy is merged only on PROOF of the same basis (closes agree to BASIS_EPS at the seam and on >= 3 shared rows, no
  // shared row a uniform rescale), never on a 2% seam. Each shape on 1m AND on D.
  const SHAPES = {
    '1m': {
      key: K,
      older: () => lakeRows(),                                    // the lake, through yesterday's close
      answer: (dh = 0.002) => answerRows(dh),                      // 267 rows: yesterday's last 57 minutes + today
      full: (bars, x) => full(bars, x),
    },
    D: {
      key: keyOf({ sym: 'SIM', tf: 'D' }),
      older: () => DLAKE.map((d, i) => dbar(d, i)),
      answer: (dh = 0.02) => DANS.map((d, i) => dbar(d, i + DLAKE.length - 3, dh)),   // shares the lake's last 3 days
      full: (bars, x = {}) => full(bars, { cache_key: 'b1:SIM:D:plain', grid: 'plain', complete_through: null, ...x }),
    },
  }
  const scaleRow = (b, r) => ({ ...b, o: b.o * r, h: b.h * r, l: b.l * r, c: b.c * r })
  const lakeOnto = (shape, rows) => reduce(initialState(shape.key, ctx), { type: 'lake-hit', key: shape.key, payload: { sym: 'SIM', bars: rows } }, ctx)

  for (const [name, shape] of Object.entries(SHAPES)) {
    it(`P1 ${name}: closes equal, h/l differ (EVGN) -> merged`, () => {
      const s1 = lakeOnto(shape, shape.older())
      const ans = shape.answer()
      const s2 = reduce(s1, shape.full(ans), ctx)
      expect(s2.bars[0].t).toBe(s1.bars[0].t)
      expect(s2.invalidatedFor).not.toBe('basis')
    })

    it(`P2 ${name}: meeting at ONE row whose close is x0.99 (a dividend re-adjustment) -> not glued`, () => {
      const ans = shape.answer(0)
      const older = shape.older().filter((b) => rowT(shape, b) <= rowT(shape, ans[0])).map((b) => scaleRow(b, 0.99))
      const s2 = reduce(lakeOnto(shape, older), shape.full(ans), ctx)
      expect(s2.bars[0].t).toBe(rowT(shape, ans[0]))
    })

    it(`P3 ${name}: two shared rows, noisy h/l, closes x0.99 -> not glued`, () => {
      const ans = shape.answer()
      const shared = new Set(ans.slice(0, 2).map((b) => rowT(shape, b)))
      const older = shape.older().filter((b) => rowT(shape, b) <= rowT(shape, ans[1])).map((b) => (shared.has(rowT(shape, b)) ? { ...b, c: b.c * 0.99, h: b.h * 1.004 } : { ...b, c: b.c * 0.99 }))
      const s2 = reduce(lakeOnto(shape, older), shape.full(ans), ctx)
      expect(s2.bars[0].t).toBe(rowT(shape, ans[0]))
    })
  }

  // each condition of the proof, alone (1m; the answer's 57 shared minutes differ from the lake in h/l only)
  const proofCase = (edit, lake = lakeRows(), editAns = null) => {
    const ans = editAns ? answerRows().map((b, i) => editAns(b, i)) : answerRows()
    const shared = ans.filter((b) => b.t < T(TODAY, 0))
    const at = new Map(shared.map((b, i) => [b.t, i]))
    const rows = lake.map((b) => (at.has(b.t) ? edit(b, at.get(b.t), shared[at.get(b.t)]) : b))
    const s1 = lakeOnto(SHAPES['1m'], rows)
    return reduce(s1, full(ans), ctx).bars[0].t === s1.bars[0].t   // glued (merged) or not
  }
  it('P5 CONTROL: all 57 shared closes agree -> merged', () => {
    expect(proofCase((b) => b)).toBe(true)
  })
  it('P6 ONE shared row a uniform rescale (x0.99 on o/h/l/c), the other 56 agreeing -> not glued', () => {
    expect(proofCase((b, i, a) => (i === 10 ? { ...b, o: a.o / 0.99, h: a.h / 0.99, l: a.l / 0.99, c: a.c / 0.99 } : b))).toBe(false)
  })
  it('P7 the seam close off by 1% (within 2%), the other 56 agreeing -> not glued', () => {
    expect(proofCase((b, i) => (i === 0 ? { ...b, c: b.c * 1.01 } : b))).toBe(false)
  })
  it('P8 ten of 57 shared closes off by 1% -> not glued', () => {
    expect(proofCase((b, i) => (i >= 20 && i < 30 ? { ...b, c: b.c * 1.01 } : b))).toBe(false)
  })
  it('P10 ONE single-print bucket (o=h=l=c) one tick (1%, a penny name) off on both copies, the other 56 agreeing -> still merged', () => {
    expect(proofCase((b, i, a) => (i === 10 ? { ...b, o: a.c * 1.01, h: a.c * 1.01, l: a.c * 1.01, c: a.c * 1.01 } : b),
      undefined, (b, i) => (i === 10 ? { ...b, o: b.c, h: b.c, l: b.c } : b))).toBe(true)
  })
  it('P11 a real x0.99 re-basing of single-print buckets is still refused', () => {
    expect(proofCase((b, i, a) => ({ ...b, o: a.c / 0.99, h: a.c / 0.99, l: a.c / 0.99, c: a.c / 0.99 }),
      undefined, (b) => ({ ...b, o: b.c, h: b.c, l: b.c }))).toBe(false)
  })
  it('P9 TWO shared rows agreeing is not proof; THREE is', () => {
    const ans = answerRows()
    const upTo = (n) => lakeRows().filter((b) => b.t <= ans[n - 1].t)
    expect(proofCase((b) => b, upTo(2))).toBe(false)
    expect(proofCase((b) => b, upTo(3))).toBe(true)
  })

  it('P4 the network is told: an unproven copy deeper than the answer is a replace ("basis"), a proven one is not', () => {
    const ans = answerRows(0)
    const off = lakeOnto(SHAPES['1m'], lakeRows().filter((b) => b.t <= ans[0].t).map((b) => scaleRow(b, 0.99)))
    expect(answerReplacesHistory(off, full(ans).payload)).toBe('basis')
    const ok = heldBeforeAnswer().s1
    expect(answerReplacesHistory(ok, full(answerRows()).payload)).toBe(null)
  })
})

// the D shape: 30 sessions of lake, an answer of the last 3 lake days + 5 newer
const DDAYS = []
for (let d = new Date('2026-10-12T12:00:00Z'); DDAYS.length < 35; d.setUTCDate(d.getUTCDate() + 1)) {
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) DDAYS.push(d.toISOString().slice(0, 10))
}
const DLAKE = DDAYS.slice(0, 30)
const DANS = DDAYS.slice(27, 33)
function dbar(day, i, dh = 0) { const p = 40 + (i % 7) * 0.5; return { t: day, o: p, h: p + 0.6 + dh, l: p - 0.6 - dh, c: p + 0.2, v: 1e5 } }
function rowT(shape, b) { return typeof b.t === 'string' ? dateLabelToUnix(b.t) : b.t }
