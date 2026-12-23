// THE CLIP IS SAVED (2026-12-22, the client half of #5858). The bar caches are written by ONE monotonic rule that keeps
// the stored rows older than an answer (utils/barsMerge.mergeMonotonic), so a write of an entry that dropped the earlier
// company's rows would leave them in IndexedDB and in the memory cache for good, and the next page would read them back.
// A record's stamp therefore carries the series-start statement it was written under (barsMerge `seriesStartStamp`),
// and a write under another statement REPLACES the record.
//   P1  after the armed answer the saved tail and the memory copy hold no row before the start
//   P2  a reload reads back no such row, on a page that knows nothing of the statement (the copy itself is clean)
//   P3  NO STATEMENT, NO CHANGE: the same two writes without the field keep the deeper stored rows, as the one write
//       rule always did, and the record's stamp is the string it always was
//   P4  the deep-history segment saved before the statement brings no earlier row back after a reload: it is another
//       history than the tail (the server's per-symbol history term), and a page that knows the statement floors it
//   P5  (why the fixtures hand over with no gap) a record holding both companies across the dark stretch a table symbol
//       has (21+ days) is one the reader already refuses and a write replaces: the 7-day splice rule, pinned here
// Real registry, reducer, persist, barsIDB and barsMemCache over the fake IndexedDB. Synthetic prices only.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist, encodeMeta } from './persist'
import { createSeriesStarts } from './seriesStart'
import { ACTION, keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'
import { etMidnightEpoch } from '../historyLake/adjust'
import { memClear, memPeekEntry, memPutMonotonic } from '../../utils/barsMemCache'
import { idbGet, idbGetHistory, idbPutMonotonic, _entryReadable, _CACHE_LOGIC_VERSION } from '../../utils/barsIDB'
import { seriesStartStamp } from '../../utils/barsMerge'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SYM = 'SSS'
const NOW = Date.UTC(2026, 10, 10, 23, 0)
// (the handover with no gap: a record that holds both companies more than 7 days apart reads as absent anyway, P5)
const OWN = etMidnightEpoch('2026-10-30')
const H = 1_796_000_000_000
const CK = `b1:${SYM}:15:plain`
function rows(days, px) {
  const out = []
  for (const iso of days) for (let m = 570; m < 960; m += 15) {
    const c = Math.round((px + (out.length % 23) * 0.01) * 100) / 100
    out.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 1000 + out.length })
  }
  return out
}
const OLD = rows(['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29'], 20)                    // the earlier holder
const MID = rows(['2026-10-30', '2026-11-02', '2026-11-03', '2026-11-04'], 20)                    // its own
const NEW = rows(['2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10'], 20)
const ALL = [...OLD, ...MID, ...NEW]
const K = keyOf({ sym: SYM, tf: '15' })
const ARMED = { own: OWN, from: OWN }
const answer = (bars, { start = null, rev = H } = {}) => ({
  type: ACTION.REST_FULL, key: K, neverShrink: true,
  payload: { ticker: SYM, tf: '15', bars, contract: 1, cache_key: CK, history_rev: rev, series_rev: 2, complete_through: null, developing: null, adj_basis: 'b0',
    ...(start ? { series_start: start } : {}) },
})
const memStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, v) }, removeItem: (k) => { m.delete(k) } } }
function page(storage = memStorage()) {
  const registry = createRegistry({ ctx: () => ({ nowMs: NOW }), seriesStarts: createSeriesStarts({ storage }) })
  const persist = createPersist({ registry, idle: (fn) => fn(), now: () => NOW, lastInput: () => 0, pressNow: () => 10 * 60_000 })
  return { registry, persist }
}
const earlier = (bars) => (bars || []).filter((b) => b.t < OWN).length

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** A page that saved the symbol's rows before the rule (the earlier company's among them), then met the armed answer. */
async function savedThenArmed(start) {
  const p1 = page()
  p1.registry.dispatch(K, answer(ALL))                         // the server's own answer, before its rule
  expect(await p1.persist.writeOnce(K)).toBe(true)
  expect(earlier((await idbGet(SYM, '15')).bars), 'the saved copy holds the earlier rows').toBe(OLD.length)
  expect(earlier(memPeekEntry(SYM, '15').bars)).toBe(OLD.length)
  p1.registry.dispatch(K, { ...answer(NEW.slice(-40), { start }), gen: p1.registry.peek(K).gen })
  expect(await p1.persist.writeOnce(K)).toBe(true)
  return p1
}

describe('P1 / P2: the saved copy loses the earlier company for good', () => {
  it('the tail record and the memory copy hold no row before the start, and a page that knows nothing reads none back', async () => {
    const p1 = await savedThenArmed(ARMED)
    expect(earlier(p1.registry.peek(K).bars)).toBe(0)
    const rec = await idbGet(SYM, '15')
    expect(earlier(rec.bars), 'IndexedDB').toBe(0)
    expect(rec.bars.map((b) => b.t)).toEqual([...MID, ...NEW].map((b) => b.t))
    expect(rec.meta.seriesStart).toEqual(ARMED)
    expect(earlier(memPeekEntry(SYM, '15').bars), 'the memory cache').toBe(0)
    // the next page: an EMPTY table (it never heard of the statement) and an empty memory cache
    memClear()
    const p2 = page()
    expect(p2.registry.seriesStart(SYM)).toBe(null)
    const s = await p2.persist.hydrate(K)
    expect(s.bars.length).toBe(MID.length + NEW.length)
    expect(earlier(s.bars)).toBe(0)
  })
})

describe('P3: no statement, no change', () => {
  it('the same two writes without the field keep the deeper stored rows (the one write rule), under the old stamp', async () => {
    const p1 = await savedThenArmed(null)
    const rec = await idbGet(SYM, '15')
    expect(earlier(rec.bars)).toBe(OLD.length)
    expect(rec.bars.map((b) => b.t)).toEqual(ALL.map((b) => b.t))
    expect('seriesStart' in rec.meta).toBe(false)
    expect(earlier(memPeekEntry(SYM, '15').bars)).toBe(OLD.length)
    const s = p1.registry.peek(K)
    expect('seriesStart' in encodeMeta(s)).toBe(false)
    expect(seriesStartStamp(encodeMeta(s))).toBe('')
    expect(seriesStartStamp(null)).toBe('')
    expect(seriesStartStamp({ seriesStart: { own: OWN, from: OWN } })).toBe(`|ss:${OWN}:${OWN}`)
  })

  it('two memory writes with no statement merge as before; one under a statement replaces', () => {
    const cache = (b) => b.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }))
    memPutMonotonic(SYM, '15', cache(ALL), { meta: { v: 1 } })
    memPutMonotonic(SYM, '15', cache(NEW), { meta: { v: 1 } })
    expect(earlier(memPeekEntry(SYM, '15').bars)).toBe(OLD.length)
    memPutMonotonic(SYM, '15', cache(NEW), { meta: { v: 1, seriesStart: ARMED } })
    expect(memPeekEntry(SYM, '15').bars.length).toBe(NEW.length)
  })
})

describe('P5: a record that holds both companies across the dark stretch', () => {
  it('reads as absent (the 7-day splice rule), so the next write replaces it whole: nothing to resurrect', async () => {
    const cache = (b) => b.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }))
    const far = rows(['2026-09-01', '2026-09-02'], 6)          // the earlier holder, dark for weeks before the run
    const both = cache([...far, ...MID, ...NEW])
    expect(_entryReadable({ bars: both, lastT: both.at(-1).t, savedAt: NOW, v: _CACHE_LOGIC_VERSION }, '15', NOW)).toBe(false)
    expect(_entryReadable({ bars: cache([...MID, ...NEW]), lastT: NEW.at(-1).t, savedAt: NOW, v: _CACHE_LOGIC_VERSION }, '15', NOW)).toBe(true)
    await idbPutMonotonic(SYM, '15', both, {})
    expect(await idbGet(SYM, '15')).toBe(null)
    await idbPutMonotonic(SYM, '15', cache(NEW), {})
    expect((await idbGet(SYM, '15')).bars.map((b) => b.t)).toEqual(NEW.map((b) => b.t))
  })
})

describe('P4: the deep-history segment saved before the statement', () => {
  it('stays in IndexedDB (a short series writes none) and brings no earlier row back, even to a page that knows nothing', async () => {
    // a 1m series deep enough for a segment: 8 sessions, the first two the earlier holder's
    const K1 = keyOf({ sym: SYM, tf: '1' })
    const OWN1 = etMidnightEpoch('2026-11-03')
    const mins = []
    for (const iso of ['2026-10-30', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10']) {
      for (let m = 570; m < 960; m++) { const c = Math.round((20 + (mins.length % 23) * 0.01) * 100) / 100; mins.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 1000 + mins.length }) }
    }
    const ans = (bars, extra) => ({ type: ACTION.REST_FULL, key: K1, neverShrink: true,
      payload: { ticker: SYM, tf: '1', bars, contract: 1, cache_key: `b1:${SYM}:1:plain`, series_rev: 2, complete_through: null, developing: null, adj_basis: 'b0', ...extra } })
    const early = (bars) => (bars || []).filter((b) => b.t < OWN1).length
    const p1 = page()
    p1.registry.dispatch(K1, ans(mins, { history_rev: H }))
    expect(await p1.persist.writeOnce(K1)).toBe(true)
    expect(early(await idbGetHistory(SYM, '1')), 'the segment saved before the rule holds the earlier rows').toBe(780)
    // the armed answer: the statement, and the server's per-symbol history term
    p1.registry.dispatch(K1, { ...ans(mins.slice(780), { history_rev: H + 10_000, series_start: { own: OWN1, from: OWN1 } }), gen: p1.registry.peek(K1).gen })
    expect(early(p1.registry.peek(K1).bars)).toBe(0)
    expect(p1.registry.peek(K1).historyRev).toBe(H + 10_000)
    expect(await p1.persist.writeOnce(K1)).toBe(true)
    expect(early((await idbGet(SYM, '1')).bars), 'the tail record').toBe(0)
    // the next page, with an EMPTY table and an empty memory cache
    memClear()
    const p2 = page()
    const s = await p2.persist.hydrate(K1)
    expect(s.bars.length).toBeGreaterThan(2000)
    expect(early(s.bars), 'the old segment is another history than the tail: refused whole').toBe(0)
    // ...and a page that knows the statement takes none of it whatever its stamp says
    memClear()
    const storage = memStorage()
    createSeriesStarts({ storage }).note(SYM, { own: OWN1, from: OWN1 })
    const p3 = page(storage)
    p3.registry.dispatch(K1, { type: ACTION.IDB_HIT, key: K1, payload: { bars: mins.slice(780).map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v })) } })
    p3.registry.dispatch(K1, { type: ACTION.IDB_HIT, key: K1, payload: { bars: mins.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v })), history: true } })
    expect(early(p3.registry.peek(K1).bars)).toBe(0)
  })
})

describe('P6: a stitched symbol reloads its stitched rows (review of #5884, item 4)', () => {
  it('the saved tail and the memory copy, written under the statement, land from `from` on the next page', async () => {
    const FROM = etMidnightEpoch('2026-10-26')
    const STITCHED = { own: OWN, from: FROM }
    const storage = memStorage()
    const p1 = page(storage)
    p1.registry.dispatch(K, answer([...MID, ...NEW], { start: STITCHED }))
    // the lake joins the stitched predecessor's rows (between `from` and `own`: the lake's alone)
    p1.registry.dispatch(K, { type: ACTION.LAKE_HIT, key: K, payload: { sym: SYM, bars: [...OLD, ...MID.slice(0, 2)], lakeFrom: FROM, lakeOwn: OWN } })
    expect(earlier(p1.registry.peek(K).bars), 'NON-VACUITY: the stitched rows are held').toBe(OLD.length)
    expect(await p1.persist.writeOnce(K)).toBe(true)
    const rec = await idbGet(SYM, '15')
    expect(rec.meta.seriesStart).toEqual(STITCHED)
    expect(earlier(rec.bars)).toBe(OLD.length)
    // the next page knows the statement (its table): the memory copy, then IndexedDB
    for (const fresh of [false, true]) {
      if (fresh) memClear()
      const p2 = page(storage)
      expect(p2.registry.seriesStart(SYM)).toEqual(STITCHED)
      const s = await p2.persist.hydrate(K)
      expect(s.bars.length, fresh ? 'IndexedDB' : 'memory').toBe(ALL.length)
      expect(earlier(s.bars)).toBe(OLD.length)
    }
  })
})
