// @vitest-environment node
// A SYMBOL'S DAY CAN ARRIVE AFTER ITS NEWEST MINUTES (rollup.js `hold` / `preload`; consumer.js "THE DAY SNAPSHOT"). A
// device that reads the day as a snapshot has the day's gaps and frame ends at once (the chain) and each symbol's rows
// only when its shard lands, while the minutes since keep coming. Whatever the order, the sink must end EXACTLY where
// applying every row in the order it was published does, and a symbol must never be applied (or read) short of its day.
//   H1 random sessions cut at a random point: the part before the cut arrives per GROUP of symbols (a shard) at random
//      times while the part after it is applied as it comes; a group that is in reads exactly as the reference does at
//      that moment, a group that is not is refused; at the end the sink is the reference's
//   H2 a held symbol: `ensure` throws `loading` (by the reader's spelling too), `drain` passes it by, nothing of it
//      reaches the sink, and rows keep queueing after every other queue is drained
//   H3 a gap marked while a symbol is held, with nothing queued for it yet, still marks its buckets (preload puts it in)
//   H4 a proof for a held symbol is not taken (0) and is taken once its day is in
//   H5 preload refuses a symbol already applied; a symbol the reader does not accept is not queued
import { describe, it, expect } from 'vitest'
import { createMinuteRollup } from './rollup'
import { KIND_ONTIME, KIND_LATE, KIND_REPLACE } from './codec'

const TFS = ['1', '5', '15', '30', '60', '60e', 'D']
const M0 = Math.floor(Date.UTC(2026, 10, 18, 14, 20) / 60000)      // 09:20 ET
const GAP_ROW = -1

function sinkOf() {
  const bars = new Map()
  const partial = new Set()
  const staled = new Set()
  const said = []
  return {
    bars, partial, staled, said,
    upsert(sym, tf, bar, final) {
      const k = `${sym}|${tf}|${bar.t}`
      bars.set(k, { ...bar, final: !!final })
      if (bar.partial) partial.add(k)
    },
    stale(sym, tf, t) { staled.add(`${sym}|${tf}|${t}`) },
    gap() {},
    proven(sym, ranges) { said.push([sym, ranges]) },
  }
}
const view = (s, only = null) => {
  const mine = (k) => only === null || only.has(k.split('|')[0])
  return {
    bars: Object.fromEntries([...s.bars].filter(([k]) => mine(k)).sort(([a], [b]) => (a < b ? -1 : 1))),
    partial: [...s.partial].filter(mine).sort(), stale: [...s.staled].filter(mine).sort(),
  }
}

function rng(seed) {
  let x = seed >>> 0 || 1
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 }
}

const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'BRK.B', 'NOPE', 'LATE1']
const GROUP = { AAA: 0, BBB: 0, CCC: 1, DDD: 1, EEE: 2, FFF: 2, 'BRK.B': 0, NOPE: 1, LATE1: 2 }
const groupOf = (sym) => GROUP[String(sym).toUpperCase().replace('-', '.')]

/** One random session: rows, gaps (marked BEFORE the rows of the minute after the hole, or AFTER a minute's own rows:
 *  an incomplete frame) and frame ends. LATE1 only trades late in the session (it has nothing before most cuts). */
function session(seed, minutes = 150) {
  const r = rng(seed)
  const ops = []
  const held = new Map()
  const px = () => Math.round((10 + r() * 5) * 100) / 100
  const rowOf = () => { const o = px(), c = px(); return [o, Math.max(o, c) + 0.05, Math.min(o, c) - 0.05, c, Math.floor(r() * 1000)] }
  const gapMinutes = []
  for (let i = 0; i < minutes; i++) {
    const m = M0 + i
    if (r() < 0.04) {
      ops.push({ op: 'gap', from: m, to: m + (r() < 0.3 ? 1 : 0) })
      gapMinutes.push(m)
      if (ops.at(-1).to > m) { i++; gapMinutes.push(m + 1) }
      ops.push({ op: 'advance', at: (M0 + i + 1) * 60 })
      continue
    }
    for (const sym of SYMS) {
      if (sym === 'LATE1' && i < minutes * 0.6) continue
      const sent = held.get(sym) || new Map()
      held.set(sym, sent)
      if (r() < 0.75) { const row = rowOf(); sent.set(m, row); ops.push({ op: 'row', sym, m, row, kind: KIND_ONTIME }) }
      if (r() < 0.08 && i > 3) {
        const lm = m - 1 - Math.floor(r() * 70)
        if (lm >= M0 && !sent.has(lm) && !gapMinutes.includes(lm)) { const row = rowOf(); sent.set(lm, row); ops.push({ op: 'row', sym, m: lm, row, kind: KIND_LATE }) }
      }
      if (r() < 0.08 && sent.size) {
        const ks = [...sent.keys()]
        const rm = r() < 0.15 ? m - 30 - Math.floor(r() * 30) : ks[Math.floor(r() * ks.length)]
        const row = r() < 0.3 && sent.has(rm) ? sent.get(rm) : rowOf()
        sent.set(rm, row)
        ops.push({ op: 'row', sym, m: rm, row, kind: KIND_REPLACE })
      }
    }
    if (r() < 0.03) { ops.push({ op: 'gap', from: m, to: m }); gapMinutes.push(m) }      // an INCOMPLETE minute: after its rows
    ops.push({ op: 'advance', at: (m + 1) * 60 })
  }
  return ops
}

const rollupOf = (sink) => createMinuteRollup({ sink, tfs: TFS, accept: (s) => s !== 'NOPE', only: { '60e': (s) => s === 'AAA' || s === 'BRK.B' } })

function apply(ro, o) {
  if (o.op === 'row') ro.applyMinute(o.sym, o.m, ...o.row, null, o.kind)
  else if (o.op === 'advance') ro.advanceTo(o.at)
  else if (o.op === 'gap') return ro.markGap(o.from, o.to, { reason: 'not-published' })
  return null
}

/** The rows of `ops[0, cut)` by symbol, as a shard gives them: flat, each gap of that part where it fell. */
function shardRows(ops, cut, gapAt) {
  const by = new Map()
  const seen = new Map()        // sym -> how many gaps are already in its rows
  for (let i = 0; i < cut; i++) {
    const o = ops[i]
    if (o.op !== 'row') continue
    let rows = by.get(o.sym)
    if (!rows) { rows = []; by.set(o.sym, rows); seen.set(o.sym, 0) }
    let g = seen.get(o.sym)
    while (g < gapAt.length && gapAt[g] < i) { rows.push(GAP_ROW, g, 0, 0, 0, 0, 0, 0); g++ }
    seen.set(o.sym, g)
    rows.push(o.m, o.kind, ...o.row, NaN)
  }
  for (const [sym, rows] of by) { let g = seen.get(sym); while (g < gapAt.length) { rows.push(GAP_ROW, g, 0, 0, 0, 0, 0, 0); g++ } }
  return by
}

describe('a day that arrives by symbol ends exactly where one frame at a time does', () => {
  for (let seed = 1; seed <= 40; seed++) {
    it(`H1 seed ${seed}`, () => {
      const ops = session(seed)
      const r = rng(seed * 104729)
      // the cut: a frame end somewhere in the middle half
      let cut = Math.floor(ops.length * (0.25 + r() * 0.5))
      while (ops[cut - 1].op !== 'advance') cut++
      // the reference: one op at a time, its sink seen at every op from the cut on
      const sA = sinkOf()
      const A = rollupOf(sA)
      // B: the chain first (the gaps and frame ends of the part before the cut, no rows), every group held
      const sB = sinkOf()
      const B = rollupOf(sB)
      const loaded = [false, false, false]
      B.lazy()
      B.hold((sym) => !loaded[groupOf(sym)])
      const gapAt = []
      for (let i = 0; i < cut; i++) { apply(A, ops[i]); if (ops[i].op !== 'row') { const gi = apply(B, ops[i]); if (gi != null) { expect(gi).toBe(gapAt.length); gapAt.push(i) } } }
      const marked = gapAt.length
      const rows = shardRows(ops, cut, gapAt)
      const land = (g) => {
        for (const [sym, flat] of rows) if (groupOf(sym) === g) B.preload(sym, flat.slice(), marked)
        loaded[g] = true
      }
      // when each group lands: before anything after the cut, or at a random later op (the last one at the very end)
      const order = [0, 1, 2].sort(() => r() - 0.5)
      const landAt = new Map([[order[0], cut], [order[1], cut + Math.floor(r() * (ops.length - cut))], [order[2], ops.length]])
      let refused = 0, compared = 0
      for (let i = cut; i <= ops.length; i++) {
        for (const [g, at] of landAt) if (at === i && !loaded[g]) land(g)
        if (i === ops.length) break
        apply(A, ops[i])
        apply(B, ops[i])
        if (r() < 0.04) B.drain(() => r() < 0.6)
        if (r() < 0.06) {
          // a reader asks: a group that is in reads as the reference does NOW; one that is not is refused
          const sym = SYMS[Math.floor(r() * SYMS.length)]
          if (!loaded[groupOf(sym)]) { expect(() => B.ensure(sym.toLowerCase())).toThrow(/loading/); refused++; continue }
          B.ensure(sym.replace('.', '-').toLowerCase())
          if (sym === 'NOPE') continue
          expect(view(sB, new Set([sym])), `${sym} at op ${i}`).toEqual(view(sA, new Set([sym])))
          compared++
        }
      }
      expect(loaded).toEqual([true, true, true])
      B.hold(null)
      B.drain()
      expect(B.queued()).toBe(0)
      expect(view(sB)).toEqual(view(sA))
      expect(B.stats().gaps).toEqual(A.stats().gaps)
      expect(sA.partial.size + sA.staled.size, 'NON-VACUITY: the session marked buckets').toBeGreaterThan(0)
      expect(refused + compared, 'NON-VACUITY: readers asked mid-run').toBeGreaterThan(0)
      // ...and rows apply as they come again
      B.applyMinute('AAA', M0 + 400, 1, 2, 0.5, 1.5, 10, null, KIND_ONTIME)
      expect(B.queued()).toBe(0)
    })
  }

  it('H2 a held symbol is never applied: ensure throws loading, drain passes it by, its rows keep queueing', () => {
    const s = sinkOf()
    const ro = rollupOf(s)
    let aIn = false
    ro.hold((sym) => sym.toUpperCase().startsWith('A') && !aIn)
    ro.applyMinute('AAA', M0, 10, 11, 9, 10.5, 100)
    ro.applyMinute('BBB', M0, 20, 21, 19, 20.5, 100)
    ro.advanceTo((M0 + 1) * 60)
    expect(s.bars.size).toBe(0)                                   // (held: lazy is on for everyone)
    expect(ro.drainable()).toBe(1)
    let err = null
    try { ro.ensure('aaa') } catch (e) { err = e }
    expect(err?.loading).toBe(true)
    expect(() => ro.ensure('AAA')).toThrow(/loading/)
    ro.ensure('BBB')
    expect([...s.bars.keys()].every((k) => k.startsWith('BBB|'))).toBe(true)
    expect(ro.drain()).toBe(1)                                    // AAA is still queued, and stays so
    expect(ro.drainable()).toBe(0)
    ro.applyMinute('BBB', M0 + 1, 20, 21, 19, 20.5, 100)          // every queue drained, yet rows still queue (held)
    expect(ro.queued()).toBe(2)
    expect(ro.peek('AAA', '5')).toBeNull()                        // (a peek never applies a held symbol either)
    expect([...s.bars.keys()].some((k) => k.startsWith('AAA|'))).toBe(false)
    // its earlier rows land: now it is applied, earlier rows first
    ro.preload('AAA', [M0 - 1, KIND_ONTIME, 9, 9.5, 8.5, 9.2, 50, NaN], 0)
    aIn = true
    ro.ensure('AAA')
    expect(s.bars.get(`AAA|1|${(M0 - 1) * 60}`)).toMatchObject({ o: 9, c: 9.2 })
    expect(s.bars.get(`AAA|1|${M0 * 60}`)).toMatchObject({ o: 10, c: 10.5 })
    // 09:19 and 09:20 are two 5m buckets (09:15, 09:20): the earlier one closed when the later one began
    expect(s.bars.get(`AAA|5|${(M0 - 5) * 60}`)).toMatchObject({ o: 9, c: 9.2, final: true })
    ro.hold(null)
    expect(ro.drain()).toBe(0)
    ro.applyMinute('AAA', M0 + 2, 1, 1, 1, 1, 1)
    expect(ro.queued()).toBe(0)
  })

  it('H2 every queue drained while a held symbol has nothing queued: its next row still queues', () => {
    const s = sinkOf()
    const ro = rollupOf(s)
    let aIn = false
    ro.hold((sym) => sym.toUpperCase().startsWith('A') && !aIn)
    ro.applyMinute('BBB', M0, 20, 21, 19, 20.5, 100)
    expect(ro.drain()).toBe(0)                                    // nothing is queued at all now, and AAA is still held
    ro.applyMinute('AAA', M0 + 1, 10, 11, 9, 10.5, 100)
    expect(ro.queued()).toBe(1)
    expect([...s.bars.keys()].some((k) => k.startsWith('AAA|'))).toBe(false)
    ro.preload('AAA', [M0, KIND_ONTIME, 9, 9.5, 8.5, 9.2, 50, NaN], 0)      // (not refused: nothing of it was applied)
    aIn = true
    ro.hold(null)
    ro.drain()
    expect(s.bars.get(`AAA|5|${M0 * 60}`)).toMatchObject({ o: 9, c: 10.5, v: 150 })
  })

  it('H3 a gap marked while a symbol is held and has nothing queued still marks its buckets', () => {
    const want = sinkOf()
    const A = rollupOf(want)
    A.applyMinute('AAA', M0, 10, 11, 9, 10.5, 100)
    A.advanceTo((M0 + 1) * 60)
    A.markGap(M0 + 1, M0 + 1, {})
    A.advanceTo((M0 + 3) * 60)
    A.applyMinute('AAA', M0 + 3, 10, 11, 9, 10.5, 100)
    A.advanceTo((M0 + 4) * 60)
    const s = sinkOf()
    const B = rollupOf(s)
    let inn = false
    B.hold(() => !inn)
    B.advanceTo((M0 + 1) * 60)                  // the chain: frame ends only (no gap yet: `marked` 0)
    B.markGap(M0 + 1, M0 + 1, {})               // a gap AFTER the snapshot, AAA has nothing queued
    B.advanceTo((M0 + 3) * 60)
    B.preload('AAA', [M0, KIND_ONTIME, 10, 11, 9, 10.5, 100, NaN], 0)      // its shard, before its next minute
    inn = true
    B.applyMinute('AAA', M0 + 3, 10, 11, 9, 10.5, 100)
    B.advanceTo((M0 + 4) * 60)
    B.hold(null)
    B.drain()
    expect(view(s)).toEqual(view(want))
    expect(want.partial.has(`AAA|5|${M0 * 60}`), 'NON-VACUITY: the gap marked its 5m bucket').toBe(true)
  })

  it('H4 a proof for a held symbol is not taken, and is taken once its day is in', () => {
    const s = sinkOf()
    const ro = rollupOf(s)
    let inn = false
    ro.hold(() => !inn)
    ro.advanceTo((M0 + 1) * 60)
    ro.markGap(M0 + 1, M0 + 1, {})
    ro.advanceTo((M0 + 3) * 60)
    expect(ro.applyProven('AAA', [[M0 + 1, 5, 6, 4, 5.5, 10]], [[M0 + 1, M0 + 1]])).toBe(0)
    expect(s.said).toEqual([])
    expect(ro.provenOf('AAA')).toEqual([])
    ro.preload('AAA', [M0, KIND_ONTIME, 10, 11, 9, 10.5, 100, NaN, GAP_ROW, 0, 0, 0, 0, 0, 0, 0], 1)
    inn = true
    ro.hold(null)
    expect(ro.applyProven('AAA', [[M0 + 1, 5, 6, 4, 5.5, 10]], [[M0 + 1, M0 + 1]])).toBe(1)
    expect(s.said).toEqual([['AAA', [[M0 + 1, M0 + 1]]]])
    expect(s.bars.get(`AAA|5|${M0 * 60}`)).toMatchObject({ o: 10, c: 5.5, v: 110 })
    expect(s.bars.get(`AAA|5|${M0 * 60}`).partial).toBeUndefined()
  })

  it('H5 preload refuses a symbol already applied, and never queues one the reader does not accept', () => {
    const s = sinkOf()
    const ro = rollupOf(s)
    ro.applyMinute('AAA', M0, 10, 11, 9, 10.5, 100)
    expect(() => ro.preload('AAA', [M0 - 1, KIND_ONTIME, 9, 9, 9, 9, 1, NaN], 0)).toThrow(/after AAA was applied/)
    expect(ro.preload('NOPE', [M0 - 1, KIND_ONTIME, 9, 9, 9, 9, 1, NaN], 0)).toBe(false)
    expect(ro.queued()).toBe(0)
    // a new day forgets the hold
    ro.hold(() => true)
    ro.reset()
    ro.applyMinute('AAA', M0, 10, 11, 9, 10.5, 100)
    expect(s.bars.has(`AAA|1|${M0 * 60}`)).toBe(true)
  })
})
