// THE SERIES-START RULE, THE REVIEW OF #5884 (2026-12-22). Through the real reducer, registry, table and lake door.
//   R1  (item 1) a fresh entry under the page's table: a dry answer (no field) lands floored, and the next non-answer
//       action deletes nothing (no second paint); the server's explicit negative clears the table and tells the
//       symbol's other entries IN THAT SAME DISPATCH, so the next action deletes nothing either
//   R2  (item 2) an answer without the field, or a negative on a store-less answer (`history_rev` null: the armed
//       server's yfinance serve layer), says nothing: the entry, the table and the siblings keep the statement
//   R3  (item 3a) the rollback is clean on an open page: the rolled-back server's answer (a HIGHER history term and
//       `series_start: null`) is taken and clears everything; (3b) the lake door takes a stitched symbol's rows
//       between `from` and `own` only from an index made under the statement's plan
//   R4  (item 4) a saved or memory copy written under the same statement keeps its stitched rows from `from`
//   R5  (item 5) two tabs: a note merges into the stored table, another tab's note arrives by the `storage` event, a
//       write that throws (QuotaExceededError) keeps the table in memory and never throws into the reducer
//   R6  (item 6) a statement in milliseconds, in the future, off the hour, or contradicted by its answer's first row is
//       no statement: it deletes nothing and is not saved
// Synthetic prices only.
import { describe, it, expect } from 'vitest'
import { reduce, initialState, seriesStartAnswered } from './reducer'
import { createRegistry } from './registry'
import { createSeriesStarts, seriesStart, seriesStartOf, seriesStartWord, SERIES_START_KEY, withSeriesFloor } from './seriesStart'
import { decodeEntry, META_VERSION } from './persist'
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
const ON = H + 2 * STEP                                   // the rule ON, table version 1 (2 x version x STEP)
const OFF = H + 3 * STEP                                  // rolled back (mode 0): one step higher, stating the negative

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
const CK = (tf) => `b1:${SYM}:${tf}:plain`
const ARMED = { own: OWN, from: OWN }
const STITCHED = { own: OWN, from: FROM }
const before = (s, t = OWN) => s.bars.filter((b) => b.t < t).length
const ts = (s) => s.bars.map((b) => b.t)

const answer = (key, tf, bars, { start, rev = H, type = ACTION.REST_FULL, ...extra } = {}) => ({
  type, key, ...(type === ACTION.REST_FULL ? { neverShrink: true } : {}),
  payload: { ticker: SYM, tf, bars, contract: 1, cache_key: CK(tf), history_rev: rev, series_rev: 2, complete_through: null, developing: null,
    ...(start ? { series_start: start } : {}), ...extra },
})
const quiet = (key, gen) => ({ type: ACTION.REST_ERROR, key, gen, payload: { error: 'warming' } })
function memStorage() {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)) }, removeItem: (k) => { m.delete(k) }, _m: m }
}
function page(storage = memStorage(), events = null) {
  const table = createSeriesStarts({ storage, events })
  return { table, r: createRegistry({ ctx: () => ({ nowMs: NOW }), frame: (fn) => fn(), seriesStarts: table }), storage }
}
/** A page whose table holds the statement (a reload after an armed answer), nothing answered yet. */
function tablePage(start = ARMED) {
  const storage = memStorage()
  storage.setItem(SERIES_START_KEY, JSON.stringify({ v: 1, m: { [SYM]: [start.own, start.from] } }))
  return page(storage)
}

describe('R1: a stale table never re-clips a fresh entry after its answer (item 1)', () => {
  it('a dry answer (no field) lands floored: the next non-answer action deletes no row', () => {
    const { r, table } = tablePage()
    const s1 = r.dispatch(K, { ...answer(K, '15', ALL, { rev: H }), gen: r.peek(K)?.gen })
    expect(before(s1), 'the table floors the dry answer as it lands').toBe(0)
    const n = s1.bars.length
    expect(n).toBe(MID.length + NEW.length)
    const s2 = r.dispatch(K, quiet(K, s1.gen))
    expect(s2.bars.length, 'no second paint: the next action deletes nothing').toBe(n)
    expect(table.get(SYM)).toEqual(ARMED)
    // a dry delta: still nothing deleted, the statement and the table kept
    const s3 = r.dispatch(K, { ...answer(K, '15', NEW.slice(-3), { rev: H, type: ACTION.REST_DELTA, since: NEW.at(-4).t }), gen: s2.gen })
    expect(s3.bars.length).toBe(n)
    expect(s3.seriesStart).toEqual(ARMED)
    expect(table.get(SYM)).toEqual(ARMED)
  })

  it('the explicit negative on a fresh entry clears the table and tells the other entries in that same dispatch', () => {
    const { r, table, storage } = tablePage()
    r.dispatch(K5, { type: ACTION.IDB_HIT, key: K5, payload: { bars: rows(['2026-11-10'], 20, 5) } })
    expect(r.peek(K5).seriesStart).toEqual(ARMED)
    const s1 = r.dispatch(K, { ...answer(K, '15', ALL, { rev: ON, series_start: null }), gen: r.peek(K)?.gen })
    expect(s1.seriesStart).toBe(null)
    expect(table.get(SYM), 'the table is cleared by this answer').toBe(null)
    expect(storage.getItem(SERIES_START_KEY)).toBe(null)
    expect(r.peek(K5).seriesStart, 'the sibling told in the same dispatch').toBe(null)
    const n = s1.bars.length
    expect(n).toBe(ALL.length)
    const s2 = r.dispatch(K, quiet(K, s1.gen))
    expect(s2.bars.length, 'the next action deletes no row').toBe(n)
    expect(before(s2)).toBe(OLD.length)
  })

  it('an answer the entry refuses says nothing to the registry either', () => {
    const { r, table } = tablePage()
    const s0 = r.dispatch(K, { type: ACTION.IDB_HIT, key: K, payload: { bars: NEW } })
    const refused = { ...answer(K, '15', ALL, { rev: ON, series_start: null }), gen: s0.gen + 9 }
    expect(seriesStartAnswered(s0, refused)).toBe(undefined)
    r.dispatch(K, refused)
    expect(table.get(SYM)).toEqual(ARMED)
  })
})

describe('R2: absence never means "off" (item 2)', () => {
  it('no field, or a negative on a store-less answer, keeps the statement on the entry, the table and the siblings', () => {
    const { r, table } = page()
    r.dispatch(K, { ...answer(K, '15', [...MID, ...NEW], { start: ARMED, rev: ON }), gen: r.peek(K)?.gen })
    r.dispatch(K5, { type: ACTION.IDB_HIT, key: K5, payload: { bars: rows(['2026-11-10'], 20, 5) } })
    for (const extra of [{}, { history_rev: null }, { history_rev: null, series_start: null }]) {
      const s = r.dispatch(K, { ...answer(K, '15', NEW.slice(-10), { rev: ON }), payload: { ...answer(K, '15', NEW.slice(-10), { rev: ON }).payload, ...extra }, gen: r.peek(K)?.gen })
      expect(s.seriesStart, JSON.stringify(extra)).toEqual(ARMED)
      expect(table.get(SYM)).toEqual(ARMED)
      expect(r.peek(K5).seriesStart).toEqual(ARMED)
    }
    expect(seriesStartWord({ history_rev: null, series_start: null })).toBe(undefined)
    expect(seriesStartWord({ history_rev: 5, series_start: null })).toBe(null)
    expect(seriesStartWord({ history_rev: 5 })).toBe(undefined)
  })
})

describe('R3: a clean rollback (item 3a) and the lake index\'s plan (item 3b)', () => {
  it('the rolled-back answer (a higher term, `series_start: null`) is taken on an open page: entry, table and siblings cleared', () => {
    const { r, table } = page()
    r.dispatch(K, { ...answer(K, '15', [...MID, ...NEW], { start: ARMED, rev: ON }), gen: r.peek(K)?.gen })
    r.dispatch(K5, { ...answer(K5, '5', rows(['2026-11-10'], 20, 5), { start: ARMED, rev: ON }), gen: r.peek(K5)?.gen })
    const off = r.dispatch(K, { ...answer(K, '15', ALL, { rev: OFF, series_start: null }), gen: r.peek(K)?.gen })
    expect(off.historyRev, 'taken: the rolled-back history is NEWER').toBe(OFF)
    expect(off.seriesStart).toBe(null)
    expect(table.get(SYM)).toBe(null)
    expect(r.peek(K5).seriesStart).toBe(null)
    expect(before(off), 'the rolled-back answer\'s rows land whole').toBe(OLD.length)
    // CONTROL (why the rollback is mode 0, never dry): a dry answer after an armed one is an OLDER history, refused
    const { r: r2 } = page()
    const armed = r2.dispatch(K, { ...answer(K, '15', [...MID, ...NEW], { start: ARMED, rev: ON }), gen: r2.peek(K)?.gen })
    expect(r2.dispatch(K, { ...answer(K, '15', ALL, { rev: H }), gen: armed.gen })).toBe(armed)
  })

  const lakeOf = (identity) => ({
    olderBars: async (key, beforeT) => ({ bars: [...rows(['2010-03-01'], 3), ...STITCH, ...MID].filter((b) => b.t <= beforeT), exhausted: false, complete: false }),
    windowBars: async () => ({ bars: [...STITCH, ...MID] }),
    identityOf: async () => identity,
  })
  it('a stitched symbol\'s rows between `from` and `own` leave the lake only from an index made under the plan', async () => {
    const startOf = () => STITCHED
    const proven = withSeriesFloor(lakeOf({ since: '2021-06-30', cut: true, stitched: [{ sym: 'PRE' }] }), startOf)
    const got = await proven.olderBars(K, MID.at(-1).t)
    expect(got.bars[0].t).toBe(STITCH[0].t)
    expect((await proven.windowBars(`${K}@to=${MID[0].t}`, {})).bars[0].t).toBe(STITCH[0].t)
    for (const identity of [null, { since: '2019-01-02', stitched: [] }, { since: 5 }]) {
      const stale = withSeriesFloor(lakeOf(identity), startOf)
      const a = await stale.olderBars(K, MID.at(-1).t)
      expect(a.bars.some((b) => b.t < OWN), JSON.stringify(identity)).toBe(false)
      expect(a.bars[0].t).toBe(MID[0].t)
      expect((await stale.windowBars(`${K}@to=${MID[0].t}`, {})).bars[0].t).toBe(MID[0].t)
    }
    // a feed that cannot say (no identityOf): the floor every other source has
    const { identityOf, ...bare } = lakeOf(null)
    expect(identityOf).toBeTypeOf('function')
    expect((await withSeriesFloor(bare, startOf).olderBars(K, MID.at(-1).t)).bars[0].t).toBe(MID[0].t)
  })
})

describe('R3b: the lake door keeps a window\'s whole-series stamps (review of #6552, item 3)', () => {
  // network `_listingWhole` reads `complete` / `contiguous` off the FLOORED read: the door must hand them on, cut or not
  const lake = (identity) => ({
    windowBars: async () => ({ bars: [...STITCH, ...MID], complete: true, contiguous: true }),
    identityOf: async () => identity,
  })
  it('a read cut at the floor and a read passed through both keep `complete` and `contiguous`', async () => {
    const startOf = () => STITCHED
    const cut = await withSeriesFloor(lake(null), startOf).windowBars(`${K}@to=${MID[0].t}`, {})
    expect(cut.bars[0].t, 'NON-VACUITY: cut at the floor').toBe(MID[0].t)
    expect(cut).toMatchObject({ complete: true, contiguous: true })
    const kept = await withSeriesFloor(lake({ since: '2021-06-30', cut: true, stitched: [{ sym: 'PRE' }] }), startOf).windowBars(`${K}@to=${MID[0].t}`, {})
    expect(kept.bars[0].t, 'NON-VACUITY: the proven stitch, not cut').toBe(STITCH[0].t)
    expect(kept).toMatchObject({ complete: true, contiguous: true })
  })
})

describe('R4: a copy written under the same statement keeps its stitched rows (item 4)', () => {
  const stamp = (ss) => ({ saved_series_start: ss })
  const copy = (type, extra) => ({ type, key: K, payload: { bars: [...STITCH, ...MID, ...NEW], cache_key: CK('15'), history_rev: ON, series_rev: 1, ...extra } })
  it('the saved and the memory copy of a reload land from `from` under the same stamp, from `own` under none or another', () => {
    for (const type of [ACTION.IDB_HIT, ACTION.MEM_HIT]) {
      const ctx = { ...CTX, seriesStart: seriesStart(OWN, FROM) }
      const same = reduce(initialState(K, ctx), copy(type, stamp({ own: OWN, from: FROM })), ctx)
      expect(same.bars[0].t, type).toBe(STITCH[0].t)
      expect(same.bars.length).toBe(STITCH.length + MID.length + NEW.length)
      for (const other of [null, { own: OWN, from: OWN }, { own: OWN, from: FROM - 86400 }]) {
        const s = reduce(initialState(K, ctx), copy(type, other ? stamp(other) : {}), ctx)
        expect(s.bars[0].t, `${type} ${JSON.stringify(other)}`).toBe(MID[0].t)
      }
    }
  })
  it('decodeEntry hands the record\'s stamp to the action', () => {
    const meta = { v: META_VERSION, key: K, cacheKey: CK('15'), historyRev: ON, seriesStart: { own: OWN, from: FROM } }
    expect(decodeEntry(K, { bars: MID, meta }).saved_series_start).toEqual({ own: OWN, from: FROM })
    expect('saved_series_start' in decodeEntry(K, { bars: MID, meta: { ...meta, seriesStart: undefined } })).toBe(false)
  })
})

describe('R5: tabs share one stored table (item 5)', () => {
  function bus() {
    const ls = new Set()
    return { addEventListener: (t, f) => { if (t === 'storage') ls.add(f) }, removeEventListener: (t, f) => ls.delete(f), fire: (e) => { for (const f of ls) f(e) } }
  }
  it('a note writes only its symbol into the stored document; another tab\'s note arrives by the storage event', () => {
    const storage = memStorage()
    const evA = bus(), evB = bus()
    const a = createSeriesStarts({ storage, events: evA })
    const b = createSeriesStarts({ storage, events: evB })
    a.note('XXX', ARMED)
    b.note('YYY', STITCHED)
    expect(JSON.parse(storage.getItem(SERIES_START_KEY)).m).toEqual({ XXX: [OWN, OWN], YYY: [OWN, FROM] })
    // the browser tells tab B of tab A's write
    expect(b.get('XXX')).toBe(null)
    evB.fire({ key: SERIES_START_KEY, newValue: storage.getItem(SERIES_START_KEY) })
    expect(b.get('XXX')).toEqual(ARMED)
    // a forget merges too: tab A's forget of XXX keeps tab B's YYY
    a.note('XXX', null)
    expect(JSON.parse(storage.getItem(SERIES_START_KEY)).m).toEqual({ YYY: [OWN, FROM] })
    evA.fire({ key: 'another.key', newValue: 'x' })
    expect(a.get('XXX')).toBe(null)
    evB.fire({ key: null })
    expect(b.size(), 'a cleared storage is an empty table').toBe(0)
  })
  it('a write that throws (QuotaExceededError) keeps the table in memory and never throws into the reducer', () => {
    const storage = { ...memStorage(), setItem: () => { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e } }
    const { r, table } = page(storage)
    expect(() => r.dispatch(K, { ...answer(K, '15', [...MID, ...NEW], { start: ARMED, rev: ON }), gen: r.peek(K)?.gen })).not.toThrow()
    expect(table.get(SYM)).toEqual(ARMED)
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => { throw new Error('denied') } }
    const t = createSeriesStarts({ storage: broken })
    expect(t.note(SYM, ARMED)).toBe(true)
    expect(t.get(SYM)).toEqual(ARMED)
    expect(t.note(SYM, null)).toBe(true)
  })
})

describe('R6: a statement that is not a plausible day is none (item 6)', () => {
  it('milliseconds, the future, off the hour, before 1980: no statement; nothing deleted, nothing saved', () => {
    const future = etMidnightEpoch('2027-03-01')
    for (const own of [OWN * 1000, future, OWN + 60, 86400 * 365]) {
      expect(seriesStart(own, Math.min(own, OWN)), String(own)).toBe(null)
      const { r, storage } = page()
      r.dispatch(K, { type: ACTION.IDB_HIT, key: K, payload: { bars: ALL } })
      const s = r.dispatch(K, { ...answer(K, '15', NEW.slice(-10), { start: { own, from: own }, rev: ON }), gen: r.peek(K)?.gen })
      expect(s.bars.length, String(own)).toBe(ALL.length)
      expect(s.seriesStart).toBe(null)
      expect(storage.getItem(SERIES_START_KEY)).toBe(null)
    }
    // the table read on a reload refuses them too
    const storage = memStorage()
    storage.setItem(SERIES_START_KEY, JSON.stringify({ v: 1, m: { AAA: [OWN * 1000, OWN * 1000], BBB: [future, future], CCC: [OWN, OWN] } }))
    const t = createSeriesStarts({ storage })
    expect([t.get('AAA'), t.get('BBB'), t.get('CCC')]).toEqual([null, null, ARMED])
  })
  it('an answer whose own first row is keyed before `own` carries no statement (its rows contradict it)', () => {
    const p = answer(K, '15', ALL, { start: ARMED, rev: ON }).payload
    expect(seriesStartOf(p)).toEqual(ARMED)
    expect(seriesStartWord(p)).toBe(undefined)
    const { r } = page()
    const s = r.dispatch(K, { ...answer(K, '15', ALL, { start: ARMED, rev: ON }), gen: r.peek(K)?.gen })
    expect(s.bars.length).toBe(ALL.length)
    expect(s.seriesStart).toBe(null)
    // ...a lake-sourced landing may start at `from` (network `_beforeStartRows`' stitched landing)
    expect(seriesStartWord({ bars: STITCH, source: 'lake', series_start: STITCHED })).toEqual(STITCHED)
    expect(seriesStartWord({ bars: STITCH, series_start: STITCHED })).toBe(undefined)
  })
})
