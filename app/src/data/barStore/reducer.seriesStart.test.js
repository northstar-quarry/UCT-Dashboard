// A REUSED TICKER'S INTRADAY SERIES STARTS AT ITS CURRENT COMPANY (2026-12-22, the client half of #5858).
// The server states `series_start: { own, from }` on the bar contract of a table symbol while its rule is on
// (api/services/bars_series_start.py). The device then holds no row keyed before it, whoever brought it: the ONE exception
// to the reducer's "a held row older than an answer is never deleted" (`_riseNeverShrinks`), made in `reduce`.
//   S1  a device holding the earlier company's rows and its own (an S-like symbol) takes an armed answer: the earlier
//       rows are gone, in that one reduce; its OWN rows older than the answer stay (the rule is not weakened for them)
//   S2  NO STATEMENT, NO CHANGE: over a whole life of an entry (copies, a rise, a delta, a lake join, windows, frames)
//       `reduce` equals the reducer without the rule, state for state; and the rule the exception is cut from still
//       holds to the letter (the same answer without the field deletes nothing)
//   S3  after the statement no source brings such a row back: a saved copy, a device copy, the memory copy, a pack,
//       a lake load, a lake window, a server window, the deeper rows a full answer lands with
//   S4  a stitched symbol (META-like, `from` < `own`): the lake's rows from `from` stay and enter; nobody else's
//       rows before `own` do; no lake row before `from` does
//   S5  only the server speaks, and only on an answer the entry takes; a contract answer without the field clears it
//   S6  the registry: one answer on the 15m key tells every other intraday entry of the symbol in the same task (5m,
//       60e, a window at a date), each subscriber woken exactly once; another symbol is untouched; the table survives
//       a reload, and a reloaded page lands no earlier row before its first answer
//   S7  timeframes derived from the held base (2h from 60m) follow the clipped base
// Synthetic prices only.
import { describe, it, expect, beforeEach } from 'vitest'
import { reduce, initialState, __reduceWithoutStartForTests as bare } from './reducer'
import { createRegistry } from './registry'
import { createSeriesStarts, seriesStart, seriesStartOf, SERIES_START_KEY, withSeriesFloor } from './seriesStart'
import { ACTION, keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { etMidnightEpoch } from '../historyLake/adjust'
import { legacyBars } from './adapter'
import { deriveCustomTf } from '../../components/chart/customTfRows'
import { resampleSpec } from '../../components/chart/timeframes'

const SYM = 'SSS'
const NOW = Date.UTC(2026, 10, 10, 23, 0)                    // Tue 2026-11-10 18:00 ET: every bar below has closed
const CTX = { nowMs: NOW }
const OWN = etMidnightEpoch('2021-06-30')                    // the current company's first day under the symbol
const FROM = etMidnightEpoch('2012-05-18')                   // (S4) the day a stitched predecessor's bars begin
const H = 1_796_000_000_000
const TERM = 10_000                                          // bars_series_start.EPOCH_STEP: the per-symbol history term

/** RTH bars of `tf` minutes for each ISO day, at `px` (a day's bars differ, so every row is its own). */
function rows(days, px, tf = 15) {
  const out = []
  for (const iso of days) for (let m = 570; m < 960; m += tf) {
    const c = Math.round((px + (out.length % 23) * 0.01) * 100) / 100
    out.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 1000 + out.length })
  }
  return out
}
const OLD = rows(['2019-03-04', '2019-03-05', '2019-03-06', '2019-03-07', '2019-03-08'], 6)        // the earlier holder
const MID = rows(['2021-08-02', '2021-08-03', '2021-08-04', '2021-08-05', '2021-08-06'], 40)       // its own, long ago
const NEW = rows(['2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10'], 20)       // its own, now
const STITCH = rows(['2015-06-01', '2015-06-02'], 80)                                              // (S4) the predecessor's
const BEFORE = rows(['2010-03-01', '2010-03-02'], 3)                                               // (S4) before `from`
const ALL = [...OLD, ...MID, ...NEW]
const K = keyOf({ sym: SYM, tf: '15' })
const CK = `b1:${SYM}:15:plain`
const ts = (s) => s.bars.map((b) => b.t)
const before = (s, t) => s.bars.filter((b) => b.t < t).length

const saved = (bars, extra = {}) => ({ type: ACTION.IDB_HIT, key: K, payload: { bars, cache_key: CK, history_rev: H, series_rev: 1, ...extra } })
/** A server answer with the bar contract; `start`: its `series_start` (omit: a server whose rule is dry). */
const answer = (bars, { start = undefined, rev = H, type = ACTION.REST_FULL, ...extra } = {}) => ({
  type, key: K, ...(type === ACTION.REST_FULL ? { neverShrink: true } : {}),
  payload: { ticker: SYM, tf: '15', bars, contract: 1, cache_key: CK, history_rev: rev, series_rev: 2, complete_through: null, developing: null,
    ...(start ? { series_start: start } : {}), ...extra },
})
const ARMED = { own: OWN, from: OWN }
const held = () => reduce(initialState(K, CTX), saved(ALL), CTX)

describe('S1: an armed answer on a device that holds the earlier company', () => {
  it('drops every row keyed before the start in that one reduce, and keeps its own older rows', () => {
    const s1 = held()
    expect(ts(s1)).toEqual(ALL.map((b) => b.t))
    expect(s1.seriesStart).toBe(null)
    const s2 = reduce(s1, { ...answer(NEW.slice(-40), { start: ARMED, rev: H + TERM }), gen: s1.gen }, CTX)
    expect(before(s2, OWN), 'no row of the earlier holder').toBe(0)
    expect(s2.seriesStart).toEqual(ARMED)
    // the rule the exception is cut from: the entry's OWN rows older than the answer's window are not deleted
    expect(ts(s2)).toEqual([...MID, ...NEW].map((b) => b.t))
    expect(s2.bars[0].t).toBeGreaterThanOrEqual(OWN)
    // what was said about the dropped rows went with them
    expect(s2.restFrom == null || s2.restFrom >= OWN).toBe(true)
    expect((s2.sealedSpans || []).every((sp) => sp[0] >= OWN)).toBe(true)
    expect(s2.baseRev).toBeGreaterThan(s1.baseRev)
  })

  it('a since= delta that carries the statement clips at once, before the full read it asks for', () => {
    const s1 = held()
    const s2 = reduce(s1, { ...answer(NEW.slice(-3), { start: ARMED, rev: H + TERM, type: ACTION.REST_DELTA, since: NEW.at(-4).t }), gen: s1.gen }, CTX)
    expect(before(s2, OWN)).toBe(0)
    expect(s2.needsFull, 'the risen history still asks its full read').toBe(true)
    expect(ts(s2)).toEqual([...MID, ...NEW].map((b) => b.t))
  })

  it('a whole-series mark that named the earlier holder\'s first row goes; one at the start stays', () => {
    const s1 = reduce(initialState(K, CTX), saved(ALL, { whole_from: OLD[0].t }), CTX)
    expect(s1.wholeFrom).toBe(OLD[0].t)
    const s2 = reduce(s1, { type: ACTION.SERIES_START, key: K, start: ARMED }, CTX)
    expect(s2.wholeFrom).toBe(null)
    const s3 = reduce(reduce(initialState(K, CTX), saved([...MID, ...NEW], { whole_from: MID[0].t }), CTX), { type: ACTION.SERIES_START, key: K, start: ARMED }, CTX)
    expect(s3.wholeFrom).toBe(MID[0].t)
    expect(ts(s3)).toEqual([...MID, ...NEW].map((b) => b.t))
  })
})

describe('S2: no statement, no change', () => {
  // a whole life of an entry, with no `series_start` anywhere: every state equals the reducer without the rule
  const life = (s0) => [
    saved(ALL),
    { type: ACTION.LAKE_HIT, key: K, payload: { sym: SYM, bars: [...BEFORE, ...OLD] } },
    answer(NEW.slice(-40), { rev: H + TERM }),                                    // a risen history, a short window
    answer(NEW.slice(-3), { rev: H + TERM, type: ACTION.REST_DELTA, since: NEW.at(-4).t }),
    { type: ACTION.SCROLL_BACK, key: K, lake: true, payload: { bars: [...BEFORE, ...OLD.slice(0, 1)] } },
    { type: ACTION.SCROLL_BACK, key: K, server: true, payload: { ticker: SYM, tf: '15', bars: BEFORE } },
    { type: ACTION.DEVICE_HIT, key: K, payload: { sym: SYM, bars: ALL, through: NEW.at(-1).t + 900 } },
    { type: ACTION.MEM_HIT, key: K, payload: { bars: ALL } },
    { type: ACTION.SEED_FROM_PACK, key: K, payload: { bars: NEW } },
    { type: ACTION.TICK_FALLBACK, key: K, event: { sym: SYM, price: 20.4, ts: NOW } },
    { type: ACTION.REST_ERROR, key: K, payload: { error: 'warming' } },
    { type: ACTION.INVALIDATE, key: K, reason: 'test' },
    saved(ALL),
  ].reduce((acc, a) => {
    const prev = acc.at(-1)
    const act = { ...a, ...(a.type === ACTION.REST_FULL || a.type === ACTION.REST_DELTA || a.type === ACTION.SCROLL_BACK ? { gen: prev.with.gen } : {}) }
    acc.push({ with: reduce(prev.with, act, CTX), without: bare(prev.without, act, CTX), type: a.type })
    return acc
  }, [{ with: s0, without: s0 }])

  it('`reduce` equals the reducer without the rule at every step of an entry no statement reaches', () => {
    const steps = life(initialState(K, CTX))
    expect(steps.length).toBe(14)
    for (const [i, st] of steps.entries()) {
      expect(st.with, `step ${i} (${st.type})`).toEqual(st.without)
      expect(st.with.seriesStart, `step ${i}`).toBe(null)
    }
    // (the life is not a no-op: rows did land, older rows included)
    expect(steps.some((st) => before(st.with, OWN) >= OLD.length)).toBe(true)
  })

  it('the rule still holds for every key without a statement: an answer never deletes the held rows older than its window', () => {
    const s1 = held()
    const dry = reduce(s1, { ...answer(NEW.slice(-40), { rev: H + TERM }), gen: s1.gen }, CTX)
    expect(ts(dry), 'the same risen answer without the field: every held row stays').toEqual(ALL.map((b) => b.t))
    expect(dry).toEqual(bare(s1, { ...answer(NEW.slice(-40), { rev: H + TERM }), gen: s1.gen }, CTX))
    // ...and with the field, exactly the rows before the start differ
    const armed = reduce(s1, { ...answer(NEW.slice(-40), { start: ARMED, rev: H + TERM }), gen: s1.gen }, CTX)
    expect(ts(dry).filter((t) => t >= OWN)).toEqual(ts(armed))
  })

  it('a D / W / M entry never carries a statement, whatever its answer or the page says', () => {
    const KD = keyOf({ sym: SYM, tf: 'D' })
    const day = [{ t: '2019-03-04', o: 6, h: 7, l: 5, c: 6.5, v: 10 }, { t: '2026-11-09', o: 20, h: 21, l: 19, c: 20.5, v: 10 }]
    const act = { type: ACTION.REST_FULL, key: KD, payload: { ticker: SYM, tf: 'D', bars: day, contract: 1, complete_through: null, developing: null, series_start: ARMED } }
    const ctx = { ...CTX, seriesStart: seriesStart(OWN) }
    const d = reduce(initialState(KD, CTX), act, ctx)
    expect(d).toEqual(bare(initialState(KD, CTX), act, ctx))
    expect(d.bars.length).toBe(2)
    expect(d.seriesStart).toBe(null)
    expect(reduce(d, { type: ACTION.SERIES_START, key: KD, start: ARMED }, CTX)).toBe(d)
  })
})

describe('S3: after the statement, no source brings an earlier row back', () => {
  const armedEntry = () => {
    const s1 = held()
    return reduce(s1, { ...answer(NEW.slice(-40), { start: ARMED, rev: H }), gen: s1.gen }, CTX)
  }
  const sources = {
    'a saved copy': (s) => ({ type: ACTION.IDB_HIT, key: K, gen: s.gen, payload: { bars: ALL, cache_key: CK, history_rev: H, series_rev: 1 } }),
    'the saved deep-history segment': (s) => ({ type: ACTION.IDB_HIT, key: K, gen: s.gen, payload: { bars: [...OLD, ...MID], history: true, cache_key: CK, history_rev: H } }),
    'the memory copy': (s) => ({ type: ACTION.MEM_HIT, key: K, gen: s.gen, payload: { bars: ALL } }),
    'a device copy': (s) => ({ type: ACTION.DEVICE_HIT, key: K, gen: s.gen, payload: { sym: SYM, bars: ALL, through: NEW.at(-1).t + 900, whole_from: OLD[0].t } }),
    'a pack seed': (s) => ({ type: ACTION.SEED_FROM_PACK, key: K, payload: { bars: ALL } }),
    'a lake load': () => ({ type: ACTION.LAKE_HIT, key: K, payload: { sym: SYM, bars: ALL } }),
    'a lake window': (s) => ({ type: ACTION.SCROLL_BACK, key: K, gen: s.gen, lake: true, payload: { bars: [...OLD, ...MID.slice(0, 1)] } }),
    'a server window': (s) => ({ type: ACTION.SCROLL_BACK, key: K, gen: s.gen, server: true, payload: { ticker: SYM, tf: '15', bars: [...OLD, ...MID.slice(0, 1)] } }),
    'a full answer and its deeper rows': (s) => ({ ...answer(NEW.slice(-40), { start: ARMED, rev: H }), gen: s.gen, deeper: { bars: ALL } }),
    'a full answer and its deeper server window': (s) => ({ ...answer(NEW.slice(-40), { start: ARMED, rev: H }), gen: s.gen, deeper: { json: { ticker: SYM, tf: '15', bars: ALL } } }),
  }
  for (const [name, make] of Object.entries(sources)) {
    it(`${name}`, () => {
      const s = armedEntry()
      expect(before(s, OWN)).toBe(0)
      const out = reduce(s, make(s), CTX)
      expect(before(out, OWN), name).toBe(0)
      expect(out.seriesStart).toEqual(ARMED)
      expect(out.wholeFrom == null || out.wholeFrom >= OWN).toBe(true)
      // (the control: the reducer without the rule does take those rows from this source, or the source adds nothing here)
      const loose = bare(s, make(s), CTX)
      expect(before(loose, OWN) > 0 || loose === s, `${name}: the control`).toBe(true)
    })
  }
  it('the control is not vacuous: without the rule most of these sources do land earlier rows', () => {
    const s = armedEntry()
    const landed = Object.values(sources).filter((make) => before(bare(s, make(s), CTX), OWN) > 0).length
    expect(landed).toBeGreaterThanOrEqual(5)
  })

  it('the deeper rows a full answer lands with are floored in that same reduce (a lake load\'s, a server window\'s)', () => {
    const s0 = reduce(initialState(K, CTX), { type: ACTION.SERIES_START, key: K, start: ARMED }, CTX)
    for (const deeper of [{ bars: ALL }, { json: { ticker: SYM, tf: '15', bars: ALL } }]) {
      const act = { ...answer(NEW.slice(-40), { start: ARMED }), gen: s0.gen, deeper }
      const out = reduce(s0, act, CTX)
      expect(ts(out), 'the deeper rows joined, from the start on').toEqual([...MID, ...NEW].map((b) => b.t))
      expect(before(bare(s0, act, CTX), OWN), 'the control: without the rule they land the earlier rows').toBe(OLD.length)
    }
  })

  it('a saved copy\'s seals are cut at the start too: they never keep the lake\'s rows out', () => {
    const stitched = { own: OWN, from: FROM }
    const s0 = reduce(initialState(K, CTX), { type: ACTION.SERIES_START, key: K, start: stitched }, CTX)
    const copy = saved([...STITCH, ...MID, ...NEW], { sealed_spans: [[STITCH[0].t, NEW.at(-2).t + 900]], complete_through: NEW.at(-2).t + 900 })
    const s1 = reduce(s0, copy, CTX)
    expect(before(s1, OWN)).toBe(0)
    expect(s1.sealedSpans.every((sp) => sp[0] >= OWN)).toBe(true)
    const s2 = reduce(s1, { type: ACTION.LAKE_HIT, key: K, payload: { sym: SYM, bars: [...STITCH, ...MID.slice(0, 2)], lakeFrom: FROM, lakeOwn: OWN } }, CTX)
    expect(before(s2, OWN), 'the lake\'s stitched rows enter under the copy\'s rows').toBe(STITCH.length)
  })
})

describe('S4: a stitched symbol keeps exactly what the lake serves from `from`', () => {
  const STITCHED = { own: OWN, from: FROM }
  it('first sight drops every row before `own`; the lake brings its rows back from `from`, and none before', () => {
    const s1 = reduce(initialState(K, CTX), saved([...BEFORE, ...STITCH, ...MID, ...NEW]), CTX)
    const s2 = reduce(s1, { ...answer(NEW.slice(-40), { start: STITCHED, rev: H }), gen: s1.gen }, CTX)
    expect(before(s2, OWN), 'nothing says whose those rows were').toBe(0)
    const s3 = reduce(s2, { type: ACTION.LAKE_HIT, key: K, payload: { sym: SYM, bars: [...BEFORE, ...STITCH, ...MID.slice(0, 2)], lakeFrom: FROM, lakeOwn: OWN } }, CTX)
    expect(ts(s3)).toEqual([...STITCH, ...MID, ...NEW].map((b) => b.t))
    expect(before(s3, FROM)).toBe(0)
    // a later answer leaves the lake's rows where they are
    const s4 = reduce(s3, { ...answer(NEW.slice(-40), { start: STITCHED, rev: H }), gen: s3.gen }, CTX)
    expect(ts(s4)).toEqual(ts(s3))
  })

  it('only the lake supplies the rows between `from` and `own`', () => {
    const s0 = reduce(reduce(initialState(K, CTX), { type: ACTION.SERIES_START, key: K, start: STITCHED }, CTX), saved([...MID, ...NEW]), CTX)
    const others = [
      { type: ACTION.IDB_HIT, key: K, payload: { bars: [...STITCH, ...MID, ...NEW] } },
      { type: ACTION.DEVICE_HIT, key: K, payload: { sym: SYM, bars: [...STITCH, ...MID, ...NEW], through: NEW.at(-1).t + 900 } },
      { type: ACTION.MEM_HIT, key: K, payload: { bars: [...STITCH, ...MID, ...NEW] } },
      { type: ACTION.SCROLL_BACK, key: K, server: true, payload: { ticker: SYM, tf: '15', bars: [...STITCH, ...MID.slice(0, 1)] } },
      { type: ACTION.SCROLL_BACK, key: K, payload: { bars: [...STITCH, ...MID.slice(0, 1)] } },   // (not named the lake's)
    ]
    for (const a of others) expect(before(reduce(s0, { ...a, gen: s0.gen }, CTX), OWN), a.type).toBe(0)
    const lakeWindow = reduce(s0, { type: ACTION.SCROLL_BACK, key: K, gen: s0.gen, lake: true, payload: { bars: [...BEFORE, ...STITCH, ...MID.slice(0, 1)], lakeFrom: FROM, lakeOwn: OWN } }, CTX)
    expect(before(lakeWindow, OWN)).toBe(STITCH.length)
    expect(before(lakeWindow, FROM)).toBe(0)
  })
})

describe('S5: only the server speaks', () => {
  it('an answer the entry refuses states nothing', () => {
    const s1 = held()
    const stale = reduce(s1, { ...answer(NEW.slice(-40), { start: ARMED, rev: H + TERM }), gen: s1.gen + 7 }, CTX)
    expect(stale).toBe(s1)
    const foreign = reduce(s1, { ...answer(NEW.slice(-40), { start: ARMED }), gen: s1.gen, payload: { ...answer(NEW, { start: ARMED }).payload, ticker: 'OTHER' } }, CTX)
    expect(foreign).toBe(s1)
  })

  it('only the server\'s explicit negative on a store-backed answer clears the statement; no field, a copy, a frame never does', () => {
    const s1 = held()
    const armed = reduce(s1, { ...answer(NEW.slice(-40), { start: ARMED }), gen: s1.gen }, CTX)
    expect(armed.seriesStart).toEqual(ARMED)
    // (review of #5884, item 2) a contract answer WITHOUT the field (a dry server, an armed server's store-less yfinance
    // answer: `history_rev` null) says nothing, and so does a negative on a store-less answer
    for (const a of [saved(NEW), { type: ACTION.LAKE_HIT, key: K, payload: { sym: SYM, bars: MID } },
      { type: ACTION.REST_FULL, key: K, gen: armed.gen, payload: { ticker: SYM, tf: '15', bars: NEW.slice(-5) } },
      { ...answer(NEW.slice(-40)), gen: armed.gen },
      { ...answer(NEW.slice(-40), { rev: null }), gen: armed.gen },
      { ...answer(NEW.slice(-40), { rev: null, series_start: null }), gen: armed.gen }]) {
      const out = reduce(armed, a, CTX)
      expect(out.seriesStart, `${a.type} ${JSON.stringify(a.payload?.history_rev)}`).toEqual(ARMED)
      expect(before(out, OWN)).toBe(0)
    }
    const dry = reduce(armed, { ...answer(NEW.slice(-40), { series_start: null }), gen: armed.gen }, CTX)
    expect(dry.seriesStart).toBe(null)
    expect(ts(dry), 'clearing deletes nothing and restores nothing').toEqual(ts(armed))
    // ...and from then on the entry is the reducer without the rule again
    const next = { type: ACTION.LAKE_HIT, key: K, payload: { sym: SYM, bars: [...OLD, ...MID.slice(0, 2)] } }
    expect(reduce(dry, next, CTX)).toEqual(bare(dry, next, CTX))
  })

  it('a field that is not a statement is read as absent', () => {
    for (const bad of [null, 5, 'x', {}, { own: 'a' }, { own: OWN, from: OWN + 1 }, { own: 0 }, { own: OWN + 0.5 }]) expect(seriesStartOf({ series_start: bad }), JSON.stringify(bad)).toBe(null)
    expect(seriesStartOf({ series_start: { own: OWN } })).toEqual({ own: OWN, from: OWN })
    expect(seriesStartOf({ series_start: { own: OWN, from: FROM } })).toBe(seriesStart(OWN, FROM))
  })
})

// ── the registry: the statement is the symbol's ───────────────────────────────────────────────────────────────────────
function memStorage() {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)) }, removeItem: (k) => { m.delete(k) }, _m: m }
}
const reg = (storage) => createRegistry({ ctx: () => ({ nowMs: NOW }), frame: (fn) => fn(), seriesStarts: createSeriesStarts({ storage }) })

describe('S6: one answer tells every intraday entry of the symbol', () => {
  let storage
  beforeEach(() => { storage = memStorage() })
  const K5 = keyOf({ sym: SYM, tf: '5' })
  const K60E = keyOf({ sym: SYM, tf: '60', session: 'eth' })
  const KW = `${K}@to=${etUnix('2019-03-08', 720)}`
  const KD = keyOf({ sym: SYM, tf: 'D' })
  const KO = keyOf({ sym: 'OTH', tf: '15' })
  const local = (key, bars) => ({ type: ACTION.IDB_HIT, key, payload: { bars } })

  it('the other timeframes, a window at a date and the shown key repaint once, to the right rows; another symbol and D do not move', () => {
    const r = reg(storage)
    r.dispatch(K, saved(ALL))
    r.dispatch(K5, local(K5, [...rows(['2019-03-04'], 6, 5), ...rows(['2026-11-10'], 20, 5)]))
    r.dispatch(K60E, local(K60E, [...rows(['2019-03-04'], 6, 60), ...rows(['2026-11-10'], 20, 60)]))
    r.dispatch(KW, { type: ACTION.REST_FULL, key: KW, payload: { ticker: SYM, tf: '15', bars: OLD, source: 'lake' } })
    r.dispatch(KO, { type: ACTION.IDB_HIT, key: KO, payload: { bars: ALL } })
    r.dispatch(KD, { type: ACTION.IDB_HIT, key: KD, payload: { bars: [{ t: '2019-03-04', o: 6, h: 7, l: 5, c: 6.5, v: 10 }] } })
    expect(r.peek(KW).bars.length).toBe(OLD.length)
    const calls = {}
    for (const k of [K, K5, K60E, KW, KO, KD]) { calls[k] = []; r.subscribe(k, (s) => calls[k].push(s)) }
    const other = r.peek(KO), daily = r.peek(KD)
    const s1 = r.peek(K)
    r.dispatch(K, { ...answer(NEW.slice(-40), { start: ARMED, rev: H + TERM }), gen: s1.gen })
    // the shown key: ONE notification, already the right rows
    expect(calls[K].length).toBe(1)
    expect(ts(calls[K][0])).toEqual([...MID, ...NEW].map((b) => b.t))
    // its other entries: one each, in the same task
    for (const k of [K5, K60E, KW]) {
      expect(calls[k].length, k).toBe(1)
      expect(before(r.peek(k), OWN), k).toBe(0)
      expect(r.peek(k).seriesStart, k).toEqual(ARMED)
    }
    expect(r.peek(K5).bars.length).toBe(78)
    expect(r.peek(KW).bars.length, 'a window that held only the earlier company holds nothing').toBe(0)
    // the per-symbol history term moved this symbol only
    expect(r.peek(KO)).toBe(other)
    expect(r.peek(KD)).toBe(daily)
    expect(calls[KO].length + calls[KD].length).toBe(0)
    expect(r.seriesStart(SYM)).toEqual(ARMED)
    expect(r.seriesStart('OTH')).toBe(null)
    // the same answer again changes nothing and wakes nobody
    r.dispatch(K, { ...answer(NEW.slice(-40), { start: ARMED, rev: H + TERM }), gen: r.peek(K).gen })
    for (const k of [K5, K60E, KW]) expect(calls[k].length, k).toBe(1)
  })

  it('a reload knows the start before any answer: the saved copy, the device copy and the lake land no earlier row', () => {
    const r1 = reg(storage)
    r1.dispatch(K, saved(ALL))
    r1.dispatch(K, { ...answer(NEW.slice(-40), { start: ARMED, rev: H + TERM }), gen: r1.peek(K).gen })
    expect(JSON.parse(storage.getItem(SERIES_START_KEY))).toEqual({ v: 1, m: { [SYM]: [OWN, OWN] } })
    const r2 = reg(storage)                                   // the next page: no answer yet
    expect(r2.seriesStart(SYM)).toEqual(ARMED)
    r2.dispatch(K, saved(ALL))
    expect(ts(r2.peek(K))).toEqual([...MID, ...NEW].map((b) => b.t))
    r2.dispatch(K5, { type: ACTION.DEVICE_HIT, key: K5, payload: { sym: SYM, bars: [...rows(['2019-03-04'], 6, 5), ...rows(['2026-11-10'], 20, 5)], through: NEW.at(-1).t + 900 } })
    expect(before(r2.peek(K5), OWN)).toBe(0)
    r2.dispatch(K60E, { type: ACTION.LAKE_HIT, key: K60E, payload: { sym: SYM, bars: [...rows(['2019-03-04'], 6, 60), ...rows(['2026-11-10'], 20, 60)] } })
    expect(before(r2.peek(K60E), OWN)).toBe(0)
    expect(r2.peek(K60E).bars.length).toBeGreaterThan(0)
    // a symbol the table does not name is untouched on that page
    r2.dispatch(KO, { type: ACTION.IDB_HIT, key: KO, payload: { bars: ALL } })
    expect(r2.peek(KO).bars.length).toBe(ALL.length)
    expect(r2.peek(KO).seriesStart).toBe(null)
  })

  it('the server stopping the statement (its explicit negative) clears the table, the entries and the saved table', () => {
    const r = reg(storage)
    r.dispatch(K, { ...answer(NEW.slice(-40), { start: ARMED }) })
    r.dispatch(K5, local(K5, rows(['2026-11-10'], 20, 5)))
    expect(r.peek(K5).seriesStart).toEqual(ARMED)
    // (no field: no word, nothing changes)
    r.dispatch(K, { ...answer(NEW.slice(-40)), gen: r.peek(K).gen })
    expect(r.seriesStart(SYM)).toEqual(ARMED)
    expect(r.peek(K).seriesStart).toEqual(ARMED)
    r.dispatch(K, { ...answer(NEW.slice(-40), { series_start: null }), gen: r.peek(K).gen })
    expect(r.seriesStart(SYM)).toBe(null)
    expect(r.peek(K5).seriesStart).toBe(null)
    expect(storage.getItem(SERIES_START_KEY)).toBe(null)
  })

  it('a registry with an empty table hands the reducer the ctx it always did', () => {
    const r = reg(storage)
    r.dispatch(K, saved(ALL))
    expect(r.peek(K)).toEqual(bare(initialState(K, CTX), saved(ALL), { nowMs: NOW, depthCap: undefined }))
    expect(storage._m.size).toBe(0)
  })
})

describe('S7: a timeframe derived from the held base follows it', () => {
  it('2h bars built from the clipped 60m entry start at the series start', () => {
    const K60 = keyOf({ sym: SYM, tf: '60' })
    const base = [...rows(['2019-03-04', '2019-03-05'], 6, 60), ...rows(['2026-11-09', '2026-11-10'], 20, 60)]
    const s1 = reduce(initialState(K60, CTX), { type: ACTION.IDB_HIT, key: K60, payload: { bars: base } }, CTX)
    const spec = resampleSpec('120', { extended: false })
    expect(deriveCustomTf(legacyBars(s1), spec).some((b) => b.t < OWN), 'the control: the unclipped base derives earlier bars').toBe(true)
    const s2 = reduce(s1, { type: ACTION.SERIES_START, key: K60, start: ARMED }, CTX)
    const derived = deriveCustomTf(legacyBars(s2), spec)
    expect(derived.length).toBeGreaterThan(0)
    expect(derived.every((b) => b.t >= OWN)).toBe(true)
  })
})

describe('S8: device packs, before and after the server\'s rule', () => {
  const KP = keyOf({ sym: SYM, tf: '15' })
  const ctx = { ...CTX, seriesStart: seriesStart(OWN) }       // (the page's table knows the symbol: a reload, or another key)
  const device = (bars, extra = {}) => ({ type: ACTION.DEVICE_HIT, key: KP, payload: { sym: SYM, bars, through: NEW.at(-1).t + 900, ...extra } })
  it('a pack built before the rule is served from the start on, and its whole-series mark (the earlier first row) is not', () => {
    const s = reduce(initialState(KP, CTX), device(ALL, { whole_from: OLD[0].t }), ctx)
    expect(ts(s)).toEqual([...MID, ...NEW].map((b) => b.t))
    expect(s.deviceRows).toBe(true)
    expect(s.wholeFrom).toBe(null)
  })
  it('a pack wholly of the earlier company adds nothing, by identity: the same copy is not offered in a loop (persist `_sameAnswer`)', () => {
    const s0 = reduce(initialState(KP, CTX), { type: ACTION.SERIES_START, key: KP, start: ARMED }, CTX)
    const s1 = reduce(s0, device(OLD), ctx)
    expect(s1).toBe(s0)
    expect(reduce(s1, device(OLD), ctx)).toBe(s0)
  })
  it('a pack rebuilt under the rule (rows from the start, `series_from` its first served row) lands whole and converges', () => {
    const rebuilt = device([...MID, ...NEW], { whole_from: MID[0].t })
    const s1 = reduce(initialState(KP, CTX), rebuilt, ctx)
    expect(ts(s1)).toEqual([...MID, ...NEW].map((b) => b.t))
    expect(s1.wholeFrom).toBe(MID[0].t)
    expect(s1.bars[0].t <= s1.wholeFrom, 'the device copy reaches the stated start: the whole series').toBe(true)
    // the older pack's copy applied first, then the rebuilt one: the same rows, nothing refused, nothing left to ask
    const viaOld = reduce(reduce(initialState(KP, CTX), device(ALL, { whole_from: OLD[0].t }), ctx), rebuilt, ctx)
    expect(ts(viaOld)).toEqual(ts(s1))
    expect(reduce(viaOld, rebuilt, ctx)).toBe(viaOld)
  })
})

describe('the lake door\'s floor (withSeriesFloor)', () => {
  const feed = () => ({
    calls: [],
    olderBars(key, beforeT) { this.calls.push(['older', key]); return Promise.resolve({ bars: ALL.filter((b) => b.t <= beforeT), exhausted: false, complete: false }) },
    windowBars(key) { this.calls.push(['window', key]); return Promise.resolve({ bars: OLD, through: NEW.at(-1).t }) },
    prime() { return 'primed' },
  })
  it('no statement: the feed\'s own answer, the same promise', () => {
    const f = feed()
    const w = withSeriesFloor(f, () => null)
    const p = f.olderBars(K, NEW[0].t)
    f.olderBars = () => p
    expect(w.olderBars(K, NEW[0].t)).toBe(p)
    expect(w.prime()).toBe('primed')
    expect(withSeriesFloor(null, () => null)).toBe(null)
  })
  it('a statement: rows before `from` never leave, the read ends there, and a window before it is the origin\'s', async () => {
    const f = feed()
    const w = withSeriesFloor(f, (sym) => (sym === SYM ? seriesStart(OWN) : null))
    const a = await w.olderBars(K, NEW[0].t)
    expect(a.bars.map((b) => b.t)).toEqual([...MID, NEW[0]].map((b) => b.t))
    expect(a).toMatchObject({ exhausted: false, complete: true })
    const b = await w.olderBars(K, MID[0].t)
    expect(b, 'nothing older than the asked bar is left: the feed\'s own "nothing older"').toMatchObject({ bars: [], exhausted: true, complete: true })
    f.calls.length = 0
    expect(await w.windowBars(`${K}@to=${etUnix('2010-03-02', 720)}`)).toBe(null)
    expect(f.calls, 'a window that ends before the start is not read at all').toEqual([])
    expect(await w.windowBars(`${K}@to=${etUnix('2021-06-29', 720)}`), 'every row of it is before the start').toBe(null)
    // another symbol: untouched
    const o = await w.olderBars(keyOf({ sym: 'OTH', tf: '15' }), NEW[0].t)
    expect(o.bars.length).toBe(OLD.length + MID.length + 1)
  })
})
