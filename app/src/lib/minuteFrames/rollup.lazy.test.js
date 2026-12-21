// @vitest-environment node
// THE REPLAY IS LAZY (rollup.js header): rows queued by symbol and applied when the symbol is asked for (`ensure`) or
// drained must leave the sink EXACTLY where applying them one frame at a time does, whatever falls among them.
//   Z1 random sessions (on-time, late, replaced and repeated minutes, a correction of a minute no longer held, gaps,
//      proofs, a symbol kept on one timeframe only, one the reader refuses), asked for in random order at random
//      times: at every checkpoint the sink holds the same bars, the same partial and final flags, the same stale marks
//   Z2 a symbol is applied once, when it is asked for, and only it; the others stay queued until drained
//   Z3 ensure finds a symbol by the reader's spelling ('BRK-B' for the feed's 'BRK.B', any case)
//   Z4 a new day drops what is queued; drained, rows are applied as they come again
//   Z6 a timeframe kept for some symbols only is settled at the symbol's first row, as one frame at a time does, not when
//      its queue is applied
//   Z5 a queue that fails half way: every timeframe of that symbol is marked stale (never vouched for again), the error thrown
import { describe, it, expect } from 'vitest'
import { createMinuteRollup } from './rollup'
import { KIND_ONTIME, KIND_LATE, KIND_REPLACE } from './codec'

const TFS = ['1', '5', '15', '30', '60', '60e', 'D']
const M0 = Math.floor(Date.UTC(2026, 10, 18, 14, 20) / 60000)      // 09:20 ET (EST), unix minute: the open inside the run

/** What a reader can see of the sink: each bar's newest value and final flag, whether ANY upsert of it said partial
 *  (the device store's mark sticks), and the stale marks. */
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
const view = (s) => ({
  bars: Object.fromEntries([...s.bars].sort(([a], [b]) => (a < b ? -1 : 1))),
  partial: [...s.partial].sort(), stale: [...s.staled].sort(), proven: s.said.map((p) => JSON.stringify(p)).sort(),
})

function rng(seed) {
  let x = seed >>> 0 || 1
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 }
}

/** One random session as a list of operations, the same for both rollups. */
function session(seed, minutes = 140) {
  const r = rng(seed)
  const syms = ['AAA', 'BBB', 'CCC', 'DDD', 'BRK.B', 'NOPE']
  const ops = []
  const held = new Map()            // sym -> Map(minute -> row) of what was sent
  const px = () => Math.round((10 + r() * 5) * 100) / 100
  const rowOf = () => { const o = px(), c = px(); return [o, Math.max(o, c) + 0.05, Math.min(o, c) - 0.05, c, Math.floor(r() * 1000)] }
  const gapMinutes = []
  for (let i = 0; i < minutes; i++) {
    const m = M0 + i
    if (r() < 0.04) {                                    // a hole: nothing for this minute, the whole universe lacks it
      ops.push({ op: 'gap', from: m, to: m + (r() < 0.3 ? 1 : 0) })
      gapMinutes.push(m)
      if (ops.at(-1).to > m) { i++; gapMinutes.push(m + 1) }
      ops.push({ op: 'advance', at: (M0 + i + 1) * 60 })
      continue
    }
    for (const sym of syms) {
      const sent = held.get(sym) || new Map()
      held.set(sym, sent)
      if (r() < 0.8) { const row = rowOf(); sent.set(m, row); ops.push({ op: 'row', sym, m, row, kind: KIND_ONTIME }) }
      if (r() < 0.08 && i > 3) {                         // a late minute, up to 70 back (older than the held buckets too)
        const lm = m - 1 - Math.floor(r() * 70)
        if (lm >= M0 && !sent.has(lm) && !gapMinutes.includes(lm)) { const row = rowOf(); sent.set(lm, row); ops.push({ op: 'row', sym, m: lm, row, kind: KIND_LATE }) }
      }
      if (r() < 0.08 && sent.size) {                     // a replace (sometimes the same row: a repeat), or of a minute never sent
        const ks = [...sent.keys()]
        const rm = r() < 0.15 ? m - 30 - Math.floor(r() * 30) : ks[Math.floor(r() * ks.length)]
        const row = r() < 0.3 && sent.has(rm) ? sent.get(rm) : rowOf()
        sent.set(rm, row)
        ops.push({ op: 'row', sym, m: rm, row, kind: KIND_REPLACE })
      }
    }
    ops.push({ op: 'advance', at: (m + 1) * 60 })
    if (gapMinutes.length && r() < 0.05) {               // a patch proves one symbol's part of a hole
      const gm = gapMinutes[Math.floor(r() * gapMinutes.length)]
      const sym = syms[Math.floor(r() * syms.length)]
      ops.push({ op: 'proven', sym, rows: r() < 0.7 ? [[gm, ...rowOf()]] : [], ranges: [[gm, gm]] })
    }
  }
  return { ops, syms }
}

function rollupOf(sink) {
  return createMinuteRollup({ sink, tfs: TFS, accept: (s) => s !== 'NOPE', only: { '60e': (s) => s === 'AAA' || s === 'BRK.B' } })
}

function run(ro, ops, onStep = null) {
  ops.forEach((o, i) => {
    if (o.op === 'row') ro.applyMinute(o.sym, o.m, ...o.row, null, o.kind)
    else if (o.op === 'advance') ro.advanceTo(o.at)
    else if (o.op === 'gap') ro.markGap(o.from, o.to, { reason: 'not-published' })
    else if (o.op === 'proven') ro.applyProven(o.sym, o.rows, o.ranges)
    if (onStep) onStep(i)
  })
}

describe('the lazy replay ends exactly where one frame at a time does', () => {
  for (let seed = 1; seed <= 40; seed++) {
    it(`Z1 seed ${seed}`, () => {
      const { ops, syms } = session(seed)
      const r = rng(seed * 7919)
      const checkAt = new Set([Math.floor(ops.length / 3), Math.floor((2 * ops.length) / 3)])
      // one frame at a time, its sink seen at the checkpoints
      const sA = sinkOf()
      const A = rollupOf(sA)
      const seen = new Map()
      run(A, ops, (i) => { if (checkAt.has(i)) seen.set(i, view(sA)) })
      // lazy from the start (and again after each checkpoint drains it), symbols asked for at random times
      const sB = sinkOf()
      const B = rollupOf(sB)
      B.lazy()
      let asked = 0
      run(B, ops, (i) => {
        if (r() < 0.05) { B.ensure(syms[Math.floor(r() * syms.length)].toLowerCase()); asked++ }
        if (r() < 0.02) B.drain(() => r() < 0.5)
        if (checkAt.has(i)) {
          B.drain()
          expect(B.queued()).toBe(0)
          expect(view(sB), `at op ${i}`).toEqual(seen.get(i))
          B.lazy()
        }
      })
      B.drain()
      expect(view(sB)).toEqual(view(sA))
      expect(B.stats().gaps).toEqual(A.stats().gaps)
      expect(asked, 'NON-VACUITY: symbols were asked for mid-run').toBeGreaterThan(0)
      expect(sA.partial.size + sA.staled.size, 'NON-VACUITY: the session marked buckets').toBeGreaterThan(0)
    })
  }

  it('Z1 NON-VACUITY: the sessions hold every kind of event', () => {
    const kinds = new Set()
    for (let seed = 1; seed <= 40; seed++) for (const o of session(seed).ops) kinds.add(o.op === 'row' ? `row${o.kind}` : o.op)
    expect([...kinds].sort()).toEqual(['advance', 'gap', 'proven', `row${KIND_LATE}`, `row${KIND_ONTIME}`, `row${KIND_REPLACE}`].sort())
  })
})

describe('what is applied, and when', () => {
  const T = M0 + 20
  it('Z2 a symbol is applied when it is asked for, and only it', () => {
    const s = sinkOf()
    const ro = rollupOf(s)
    ro.lazy()
    for (let k = 0; k < 6; k++) for (const sym of ['AAA', 'BBB']) ro.applyMinute(sym, T + k, 10, 11, 9, 10.5, 100)
    ro.advanceTo((T + 6) * 60)
    expect(s.bars.size).toBe(0)
    expect(ro.queued()).toBe(2)
    ro.ensure('AAA')
    expect([...s.bars.keys()].every((k) => k.startsWith('AAA|'))).toBe(true)
    expect(s.bars.get(`AAA|1|${(T + 5) * 60}`)).toMatchObject({ o: 10, c: 10.5 })
    expect(s.bars.get(`AAA|5|${(T) * 60}`)).toMatchObject({ v: 500, final: true })    // 09:40-09:45 closed at 09:46
    expect(ro.queued()).toBe(1)
    ro.ensure('AAA')                                   // nothing more to apply
    expect(ro.drain()).toBe(0)
    expect(s.bars.get(`BBB|5|${(T) * 60}`)).toMatchObject({ v: 500, final: true })
    // drained: rows are applied as they come again
    ro.applyMinute('BBB', T + 6, 10, 11, 9, 10.5, 100)
    expect(s.bars.get(`BBB|1|${(T + 6) * 60}`)).toBeTruthy()
  })

  it('Z3 the reader\'s spelling finds the feed\'s symbol', () => {
    const s = sinkOf()
    const ro = rollupOf(s)
    ro.lazy()
    ro.applyMinute('BRK.B', T, 10, 11, 9, 10.5, 100)
    ro.ensure('brk-b')
    expect(s.bars.has(`BRK.B|1|${T * 60}`)).toBe(true)
    expect(ro.queued()).toBe(0)
  })

  it('Z4 a new day drops what is queued, and rows apply at once again', () => {
    const s = sinkOf()
    const ro = rollupOf(s)
    ro.lazy()
    ro.applyMinute('AAA', T, 10, 11, 9, 10.5, 100)
    ro.reset()
    expect(ro.queued()).toBe(0)
    ro.applyMinute('AAA', T + 1440, 10, 11, 9, 10.5, 100)
    expect(s.bars.has(`AAA|1|${(T + 1440) * 60}`)).toBe(true)
  })

  it('Z5 a queue that fails half way marks every timeframe of its symbol stale, and says so', () => {
    const s = sinkOf()
    let n = 0
    const up = s.upsert
    s.upsert = (...a) => { if (a[0] === 'AAA' && ++n === 7) throw new Error('sink'); return up(...a) }
    const ro = rollupOf(s)
    ro.lazy()
    for (let k = 0; k < 6; k++) for (const sym of ['AAA', 'BBB']) ro.applyMinute(sym, T + k, 10, 11, 9, 10.5, 100)
    expect(() => ro.ensure('AAA')).toThrow('sink')
    expect([...s.staled].filter((k) => k.startsWith('AAA|')).map((k) => k.split('|')[1]).sort()).toEqual(['1', '15', '30', '5', '60', '60e', 'D'])
    expect([...s.staled].some((k) => k.startsWith('BBB|'))).toBe(false)
    expect(ro.queued()).toBe(1)
  })

  it('Z6 a symbol\'s timeframes are settled at its first row, not when its queue is applied', () => {
    const keeps = new Set(['AAA'])
    const s = sinkOf()
    const ro = createMinuteRollup({ sink: s, tfs: TFS, only: { '60e': (sym) => keeps.has(sym) } })
    ro.lazy()
    ro.applyMinute('AAA', T, 10, 11, 9, 10.5, 100)
    keeps.delete('AAA')                                  // (the list changes before the queue is applied)
    ro.ensure('AAA')
    expect([...s.bars.keys()].filter((k) => k.startsWith('AAA|60e|')).length).toBe(1)
  })
})
