// ⛔ (2026-12-22, builders/volume-flip-1222.md, review-6052 finding 1) A SAVED CLOSED ROW THE SERVER CONTRADICTS IS REWRITTEN.
// Devices hold closed 60m rows the intraday pack froze part-way through their hour (UBER 12-21 09:30 60m: v 1,734,257,
// l 60.215, c 60.30; the full hour is v 3,466,871, l 59.83, c 60.25), in records the next pack's delta never reaches
// (chunked, 5m, a deeper local copy). The server's answer is what corrects them: it replaces the saved row on screen, and
// the store's write of that answer must rewrite the saved record, or the frozen row is painted again on the next open.
// Real write path: persist -> barsMemCache.memPutMonotonic + barsIDB.idbPutMonotonic on a fake IndexedDB.
//   H1 (red on the write rule) saved frozen hour + the server's full hour: painted = the answer's, stored = the answer's,
//      and the next page (memory gone, IndexedDB kept) paints the full hour from its saved copy
//   H2 CONTROL: a saved row the answer agrees with is stored as it was, and the rows the answer does not cover are kept
//   H3 (review of #6072, F2) ROWS OLDER THAN THE ANSWER keep what the lake-vs-saved merge decided, and the write stores it:
//      a frozen partial hour the lake held whole is stored as the lake's; a spike-repaired saved row (the lake holds the
//      wick, the same volume) is stored as it was saved. Only the narrowed win (`_partOfLake`) reaches the record.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'
import { memClear } from '../../utils/barsMemCache'
import { idbGet, idbPut } from '../../utils/barsIDB'

const T = (d, m) => etUnix(d, m)
const NOW = T('2026-12-22', 18 * 60) * 1000                 // 18:00 ET: every regular-session hour has ended
const K = keyOf({ sym: 'UBER', tf: '60' })
const HOURS = [570, 630, 690, 750, 810, 870, 930]
const plain = (t, k = 0) => ({ t, o: 60 + k, h: 60.5 + k, l: 59.5 + k, c: 60.1 + k, v: 1_000_000 })
const FULL = { o: 60.28, h: 60.87, l: 59.83, c: 60.25, v: 3_466_871 }
const FROZEN = { o: 60.28, h: 60.87, l: 60.215, c: 60.30, v: 1_734_257 }
const AT = T('2026-12-21', 570)
const day = (d, over) => HOURS.map((m, i) => { const t = T(d, m); return t === AT ? { t, ...over } : plain(t, i * 0.01) })
const ohlcv = (b) => ({ o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })
const atRow = (bars, t) => bars.find((b) => b.t === t)

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

const answer = (over) => ({ type: 'rest-full', key: K, payload: { ticker: 'UBER', tf: '60', bars: [...day('2026-12-21', over), ...day('2026-12-22', over)],
  contract: 1, grid: 'session', session: 'rth', cache_key: 'b1:UBER:60:session', series_rev: 3000, history_rev: 5,
  verified_through: Math.floor(NOW / 1000) - 5, tail_status: 'verified' } })

async function openSwitch(savedOver, answerOver) {
  // the record the intraday pack wrote (no provenance), the frozen hour inside it
  await idbPut('UBER', '60', [...day('2026-12-18', savedOver), ...day('2026-12-21', savedOver), ...day('2026-12-22', savedOver)])
  const registry = createRegistry({ ctx: () => ({ nowMs: NOW }) })
  const persist = createPersist({ registry })
  await persist.hydrate(K)
  const painted = ohlcv(atRow(registry.peek(K).bars, AT))
  registry.dispatch(K, answer(answerOver))
  const answered = ohlcv(atRow(registry.peek(K).bars, AT))
  await persist.writeOnce(K)
  const stored = await idbGet('UBER', '60')
  memClear()                                                   // the next page: memory gone, IndexedDB kept
  const next = createRegistry({ ctx: () => ({ nowMs: NOW }) })
  await createPersist({ registry: next }).hydrate(K)
  return { painted, answered, stored, nextPaint: next.peek(K) }
}

describe('a saved closed row the server contradicts', () => {
  it('H1 the frozen hour: replaced on screen by the answer, rewritten in the saved record, painted right on the next open', async () => {
    const r = await openSwitch(FROZEN, FULL)
    expect(r.painted).toEqual(FROZEN)                          // (no lake held: the saved copy is all this page had)
    expect(r.answered).toEqual(FULL)
    expect(ohlcv(atRow(r.stored.bars, AT))).toEqual(FULL)
    expect(ohlcv(atRow(r.nextPaint.bars, AT))).toEqual(FULL)
    expect(r.nextPaint.restSeen).toBe(false)                   // that paint is the saved copy's, before any answer
  })

  it('H2 CONTROL: a row the answer agrees with is stored as it was; the deeper saved rows stay', async () => {
    const r = await openSwitch(FULL, FULL)
    expect(r.painted).toEqual(FULL)
    expect(ohlcv(atRow(r.stored.bars, AT))).toEqual(FULL)
    expect(atRow(r.stored.bars, T('2026-12-18', 570))).toBeTruthy()
    expect(ohlcv(atRow(r.nextPaint.bars, T('2026-12-18', 630)))).toEqual(ohlcv(plain(T('2026-12-18', 630), 0.01)))
  })

  it('H3 rows older than the answer: only the frozen partial is stored as the lake\'s; a repaired row stays as saved', async () => {
    const P = T('2026-12-18', 570), R = T('2026-12-18', 630)
    const deep = (overs) => HOURS.map((m, i) => { const t = T('2026-12-18', m); return overs[t] ? { t, ...overs[t] } : plain(t, i * 0.01) })
    const REPAIRED = { o: 60.01, h: 60.51, l: 59.51, c: 60.11, v: 1_000_000 }
    await idbPut('UBER', '60', [...deep({ [P]: FROZEN, [R]: REPAIRED }), ...day('2026-12-21', FULL), ...day('2026-12-22', FULL)])
    const registry = createRegistry({ ctx: () => ({ nowMs: NOW }) })
    const persist = createPersist({ registry })
    await persist.hydrate(K)
    const lake = [...day('2026-12-17', FULL), ...deep({ [P]: FULL, [R]: { ...REPAIRED, l: 57.0 } }), ...day('2026-12-21', FULL)]
    registry.dispatch(K, { type: 'lake-hit', key: K, payload: { sym: 'UBER', bars: lake } })
    expect(ohlcv(atRow(registry.peek(K).bars, P))).toEqual(FULL)
    expect(ohlcv(atRow(registry.peek(K).bars, R))).toEqual(REPAIRED)
    registry.dispatch(K, answer(FULL))                        // its window starts 12-21: it never re-reads 12-18
    await persist.writeOnce(K)
    const stored = await idbGet('UBER', '60')
    expect(ohlcv(atRow(stored.bars, P))).toEqual(FULL)
    expect(ohlcv(atRow(stored.bars, R))).toEqual(REPAIRED)
  })
})
