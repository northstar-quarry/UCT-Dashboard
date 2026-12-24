// THE SERIES-START RULE, BEFORE ARMING (the second review of #5884, 2026-12-22). Through the real reducer, registry,
// table and lake door.
//   A1  (M1) a cached answer never brings an old statement back: every word carries the server's term
//       (`series_start_term`), the page keeps the highest, and a word of a lower term is no word, for the answering
//       entry (the reducer, `ctx.seriesStartTerm`) and for the table, its stored copy and the symbol's other entries
//       (`note`); a statement said under a lower term is void; a reload keeps the term
//   A2  (L1) a `storage` event about another storage area is not the table's
//   A3  (M3) the reducer takes a lake row between `from` and `own` only from a read the lake door proved
//       (`lakeFrom` and `lakeOwn`: the whole statement, review of #5949 L2), and the lake door marks exactly the reads
//       it proved (`provenLakeFloor`)
// Synthetic prices only.
import { describe, it, expect } from 'vitest'
import { reduce, initialState } from './reducer'
import { createRegistry } from './registry'
import { createSeriesStarts, seriesStartWord, seriesStartTermOf, provenLakeFloor, withSeriesFloor, SERIES_START_KEY } from './seriesStart'
import { ACTION, keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { etMidnightEpoch } from '../historyLake/adjust'

const SYM = 'SSS'
const NOW = Date.UTC(2026, 10, 10, 23, 0)
const CTX = { nowMs: NOW }
const OWN = etMidnightEpoch('2021-06-30')
const FROM = etMidnightEpoch('2012-05-18')
const H = 1_796_000_000_000
const STEP = 10_000                                       // bars_series_start.EPOCH_STEP
const ON = H + 2 * STEP                                   // term 2: ON at table version 1
const OFF = H + 3 * STEP                                  // term 3: rolled back
const REARMED = H + 4 * STEP                              // term 4: ON at table version 2

function rows(days, px, tf = 15) {
  const out = []
  for (const iso of days) for (let m = 570; m < 960; m += tf) {
    const c = Math.round((px + (out.length % 23) * 0.01) * 100) / 100
    out.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 1000 + out.length })
  }
  return out
}
const OLD = rows(['2019-03-04', '2019-03-05', '2019-03-06'], 6)
const STITCH = rows(['2015-06-01', '2015-06-02'], 80)
const MID = rows(['2021-08-02', '2021-08-03'], 40)
const NEW = rows(['2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10'], 20)
const ALL = [...OLD, ...MID, ...NEW]
const K = keyOf({ sym: SYM, tf: '15' })
const K5 = keyOf({ sym: SYM, tf: '5' })
const K60 = keyOf({ sym: SYM, tf: '60' })
const KW = `${K}@to=${etUnix('2021-08-03', 720)}`
const KW2 = `${K}@to=${etUnix('2021-08-02', 720)}`
const CK = (tf) => `b1:${SYM}:${tf}:plain`
const ARMED = { own: OWN, from: OWN }
const STITCHED = { own: OWN, from: FROM }
const before = (s, t = OWN) => (s ? s.bars.filter((b) => b.t < t).length : 0)
const OLD60 = rows(['2019-03-04'], 6, 60)

const answer = (key, tf, bars, { start, rev = H, term, type = ACTION.REST_FULL, ...extra } = {}) => ({
  type, key, ...(type === ACTION.REST_FULL ? { neverShrink: true } : {}),
  payload: { ticker: SYM, tf, bars, contract: 1, cache_key: CK(tf), history_rev: rev, series_rev: 2, complete_through: null, developing: null,
    ...(start ? { series_start: start } : {}), ...(term != null ? { series_start_term: term } : {}), ...extra },
})
function memStorage() {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)) }, removeItem: (k) => { m.delete(k) }, _m: m }
}
function page(storage = memStorage(), events = null) {
  const table = createSeriesStarts({ storage, events })
  return { table, r: createRegistry({ ctx: () => ({ nowMs: NOW }), frame: (fn) => fn(), seriesStarts: table }), storage }
}
const send = (r, a) => r.dispatch(a.key, { ...a, gen: r.peek(a.key)?.gen })
const stored = (storage) => JSON.parse(storage.getItem(SERIES_START_KEY) || 'null')

describe('A1: a cached answer of an earlier term never brings an old statement back (M1)', () => {
  it('armed, rolled back, then a cached armed answer on a new window key: the table, its stored copy and the other entries keep the rollback', () => {
    const { r, table, storage } = page()
    send(r, answer(K, '15', [...MID, ...NEW], { start: ARMED, rev: ON, term: 2 }))
    expect(table.get(SYM)).toEqual(ARMED)
    expect(table.term()).toBe(2)
    send(r, answer(K, '15', NEW.slice(-10), { rev: OFF, series_start: null, term: 3 }))
    expect(table.get(SYM), 'the rollback clears the statement').toBe(null)
    expect(stored(storage)).toEqual({ v: 1, t: 3, m: {} })
    // an entry opened after the rollback holds the earlier company's rows again (nothing says whose they were)
    send(r, { type: ACTION.IDB_HIT, key: K60, payload: { bars: [...OLD60, ...rows(['2026-11-10'], 20, 60)] } })
    expect(before(r.peek(K60))).toBe(OLD60.length)
    // the HTTP cache hands a new window key the ARMED answer (term 2) of an hour ago; and an answer with no term at all
    for (const [key, extra] of [[KW, { term: 2 }], [KW2, {}]]) {
      const s = send(r, answer(key, '15', MID, { start: ARMED, rev: ON, ...extra }))
      expect(s.seriesStart ?? null, `${key}: the answering entry takes no statement`).toBe(null)
      expect(table.get(SYM), 'the table is not written back').toBe(null)
      expect(stored(storage)).toEqual({ v: 1, t: 3, m: {} })
      expect(before(r.peek(K60)), 'the other entries keep their rows').toBe(OLD60.length)
      expect(r.peek(K60).seriesStart ?? null).toBe(null)
    }
    // NON-VACUITY: the next term (a new table version) arms again, through the same doors
    send(r, answer(KW, '15', MID, { start: ARMED, rev: REARMED, term: 4 }))
    expect(table.get(SYM)).toEqual(ARMED)
    expect(before(r.peek(K60))).toBe(0)
    expect(stored(storage)).toEqual({ v: 1, t: 4, m: { [SYM]: [OWN, OWN, 4] } })
  })

  it('the answering entry alone: a word of a lower term than the page has seen is no word (the reducer)', () => {
    const s0 = reduce(initialState(K, CTX), { type: ACTION.IDB_HIT, key: K, payload: { bars: ALL } }, CTX)
    const a = { ...answer(K, '15', NEW.slice(-10), { start: ARMED, rev: ON, term: 2 }), gen: s0.gen }
    const low = reduce(s0, a, { ...CTX, seriesStartTerm: 3 })
    expect(before(low), 'nothing cut').toBe(OLD.length)
    expect(low.seriesStart ?? null).toBe(null)
    const same = reduce(s0, a, { ...CTX, seriesStartTerm: 2 })
    expect(before(same), 'NON-VACUITY: the same answer at the page\'s term cuts').toBe(0)
    expect(seriesStartWord(a.payload, 3)).toBe(undefined)
    expect(seriesStartWord(a.payload, 2)).toEqual(ARMED)
    expect([seriesStartTermOf({ series_start_term: 4 }), seriesStartTermOf({ series_start_term: '4' }), seriesStartTermOf({})]).toEqual([4, 0, 0])
  })

  it('a reload keeps the highest term: a cached armed answer is no word on the next page either', () => {
    const storage = memStorage()
    storage.setItem(SERIES_START_KEY, JSON.stringify({ v: 1, t: 3, m: {} }))
    const { r, table } = page(storage)
    expect(table.term()).toBe(3)
    send(r, { type: ACTION.IDB_HIT, key: K, payload: { bars: ALL } })
    const s = send(r, answer(K, '15', NEW.slice(-10), { start: ARMED, rev: ON, term: 2 }))
    expect(before(s)).toBe(OLD.length)
    expect(table.get(SYM)).toBe(null)
    expect(stored(storage)).toEqual({ v: 1, t: 3, m: {} })
  })

  it('a statement said under a lower term is void, and the symbol\'s own negative still reaches its other entries', () => {
    const storage = memStorage()
    storage.setItem(SERIES_START_KEY, JSON.stringify({ v: 1, t: 2, m: { [SYM]: [OWN, OWN, 2] } }))
    const { r, table } = page(storage)
    send(r, { type: ACTION.IDB_HIT, key: K5, payload: { bars: rows(['2026-11-10'], 20, 5) } })
    expect(r.peek(K5).seriesStart).toEqual(ARMED)
    // the rollback's first word is on ANOTHER symbol: every statement of the armed term is void at once
    expect(table.note('OTH', null, 3)).toBe(false)
    expect(table.get(SYM)).toBe(null)
    expect(stored(storage), 'not kept').toEqual({ v: 1, t: 3, m: {} })
    send(r, { type: ACTION.IDB_HIT, key: K60, payload: { bars: [...OLD60, ...rows(['2026-11-10'], 20, 60)] } })
    expect(before(r.peek(K60)), 'a fresh entry is not floored by a void statement').toBe(OLD60.length)
    // the symbol's own negative (term 3) still tells the entry that holds the armed statement
    send(r, answer(K, '15', NEW.slice(-10), { rev: OFF, series_start: null, term: 3 }))
    expect(r.peek(K5).seriesStart ?? null).toBe(null)
  })

  it('(review of #5949, L1) the same statement at a higher term revives a void one and tells the other entries', () => {
    const storage = memStorage()
    storage.setItem(SERIES_START_KEY, JSON.stringify({ v: 1, t: 2, m: { [SYM]: [OWN, OWN, 2] } }))
    const { r, table } = page(storage)
    table.note('OTH', null, 3)                                       // a higher term voids the held statement
    expect(table.get(SYM)).toBe(null)
    send(r, { type: ACTION.IDB_HIT, key: K60, payload: { bars: [...OLD60, ...rows(['2026-11-10'], 20, 60)] } })
    expect(before(r.peek(K60)), 'unfloored while void').toBe(OLD60.length)
    send(r, answer(K, '15', [...MID, ...NEW], { start: ARMED, rev: REARMED, term: 4 }))
    expect(table.get(SYM)).toEqual(ARMED)
    expect(before(r.peek(K60)), 'the other entry is told: its earlier rows go').toBe(0)
    expect(r.peek(K60).seriesStart).toEqual(ARMED)
    // an equal statement at an equal or higher term over a LIVE one changes nothing to tell
    expect(table.note(SYM, ARMED, 4)).toBe(false)
    expect(table.note(SYM, ARMED, 5)).toBe(false)
  })
})

describe('A2: a storage event about another storage area is not the table\'s (L1)', () => {
  it('sessionStorage\'s event with the same key changes nothing; this storage\'s does', () => {
    const storage = memStorage()
    let fire = null
    const events = { addEventListener: (t, f) => { if (t === 'storage') fire = f }, removeEventListener: () => {} }
    const table = createSeriesStarts({ storage, events })
    table.note(SYM, ARMED)
    const other = memStorage()
    fire({ key: SERIES_START_KEY, newValue: null, storageArea: other })
    expect(table.get(SYM), 'another area cleared its own copy').toEqual(ARMED)
    fire({ key: null, storageArea: other })
    expect(table.get(SYM)).toEqual(ARMED)
    fire({ key: SERIES_START_KEY, newValue: JSON.stringify({ v: 1, m: {} }), storageArea: storage })
    expect(table.get(SYM), 'NON-VACUITY: this area\'s event is taken').toBe(null)
  })
})

describe('A3: the lake\'s rows between `from` and `own` need the lake door\'s proof (M3)', () => {
  const stitched = () => reduce(reduce(initialState(K, CTX), { type: ACTION.SERIES_START, key: K, start: STITCHED }, CTX),
    { type: ACTION.IDB_HIT, key: K, payload: { bars: [...MID, ...NEW] } }, CTX)
  const lakeRows = [...rows(['2010-03-01'], 3), ...STITCH, ...MID.slice(0, 2)]
  const kinds = {
    'a lake load': (s, mark) => ({ type: ACTION.LAKE_HIT, key: K, payload: { sym: SYM, bars: lakeRows, ...mark } }),
    'a lake window': (s, mark) => ({ type: ACTION.SCROLL_BACK, key: K, gen: s.gen, lake: true, payload: { bars: lakeRows, ...mark } }),
    'a full answer\'s deeper lake rows': (s, mark) => ({ ...answer(K, '15', NEW.slice(-10), { start: STITCHED, rev: H }), gen: s.gen, deeper: { bars: lakeRows, ...mark } }),
  }
  for (const [name, make] of Object.entries(kinds)) {
    it(`${name}: unmarked or marked for another statement, floored at \`own\`; marked, from \`from\``, () => {
      const s0 = stitched()
      for (const mark of [{}, { lakeFrom: OWN, lakeOwn: OWN }, { lakeFrom: FROM + 3600, lakeOwn: OWN }, { lakeFrom: FROM }, { lakeFrom: FROM, lakeOwn: OWN + 86400 }]) {
        expect(before(reduce(s0, make(s0, mark), CTX)), JSON.stringify(mark)).toBe(0)
      }
      const s1 = reduce(s0, make(s0, { lakeFrom: FROM, lakeOwn: OWN }), CTX)
      expect(before(s1), 'proven: the stitched rows').toBe(STITCH.length)
      expect(before(s1, FROM), 'and never a row before `from`').toBe(0)
    })
  }

  it('the lake door marks exactly the reads it proved', async () => {
    const lakeOf = (identity) => ({
      olderBars: async (key, beforeT) => ({ bars: [...rows(['2010-03-01'], 3), ...STITCH, ...MID].filter((b) => b.t <= beforeT), exhausted: false, complete: false }),
      windowBars: async () => ({ bars: [...STITCH, ...MID] }),
      identityOf: async () => identity,
    })
    const proven = lakeOf({ since: '2021-06-30', stitched: [{ sym: 'PRE' }] })
    expect(await provenLakeFloor(proven, K, STITCHED)).toBe(FROM)
    expect(await provenLakeFloor(lakeOf(null), K, STITCHED)).toBe(OWN)
    expect(await provenLakeFloor({ ...lakeOf(null), identityOf: async () => { throw new Error('index read failed') } }, K, STITCHED),
      'a failed index read (historyFeed rejects it): the floor every other source has').toBe(OWN)
    expect(await provenLakeFloor(proven, K, ARMED)).toBe(OWN)
    const w = withSeriesFloor(proven, () => STITCHED)
    expect((await w.olderBars(K, MID.at(-1).t))).toMatchObject({ lakeFrom: FROM, lakeOwn: OWN })
    expect((await w.windowBars(`${K}@to=${MID[0].t}`, {})), 'rows already at or after `from`: marked too').toMatchObject({ lakeFrom: FROM, lakeOwn: OWN })
    const stale = withSeriesFloor(lakeOf(null), () => STITCHED)
    expect('lakeFrom' in (await stale.olderBars(K, MID.at(-1).t))).toBe(false)
    const none = withSeriesFloor(proven, () => null)
    expect('lakeFrom' in (await none.olderBars(K, MID.at(-1).t)), 'no statement: the feed\'s own answer').toBe(false)
    expect('lakeFrom' in (await withSeriesFloor(proven, () => ARMED).olderBars(K, MID.at(-1).t))).toBe(false)
  })
})

describe('A4: a start that moves earlier, or goes, drops the "whole from" claims (review of #5949 r2, F4/F5)', () => {
  const EARLIER = { own: etMidnightEpoch('2021-06-01'), from: etMidnightEpoch('2021-06-01') }
  const whole = () => {
    const s0 = reduce(initialState(K, CTX), { type: ACTION.SERIES_START, key: K, start: ARMED }, CTX)
    const s1 = reduce(s0, { ...answer(K, '15', [...MID, ...NEW], { start: ARMED, rev: ON, series_from: MID[0].t }), gen: s0.gen }, CTX)
    expect(s1.wholeFrom, 'NON-VACUITY: the entry holds a whole-series claim at the old start').toBe(MID[0].t)
    return s1
  }
  it('an earlier `own`, an earlier stitched `from`, or no statement: the claim goes, so the chart asks for the new days', () => {
    for (const next of [EARLIER, { own: OWN, from: FROM }, null]) {
      const s = reduce(whole(), { type: ACTION.SERIES_START, key: K, start: next }, CTX)
      expect(s.wholeFrom ?? null, JSON.stringify(next)).toBe(null)
      expect(s.serverFrom ?? null, JSON.stringify(next)).toBe(null)
    }
  })
  it('the same statement, or one that moves later, keeps what still holds', () => {
    const s1 = whole()
    expect(reduce(s1, { type: ACTION.SERIES_START, key: K, start: ARMED }, CTX)).toBe(s1)
    const later = etMidnightEpoch('2021-07-01')
    const s2 = reduce(s1, { type: ACTION.SERIES_START, key: K, start: { own: later, from: later } }, CTX)
    expect(s2.seriesStart).toEqual({ own: later, from: later })
  })
})
