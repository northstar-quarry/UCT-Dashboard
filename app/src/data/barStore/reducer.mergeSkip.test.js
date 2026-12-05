// The merge of incoming rows into the held rows walks only the rows an answer can touch (reducer `_mergeRows`, `skip`).
// M1: over seeded random cases the skipping merge and the walk over every held row return the same rows, the same row
//     OBJECTS, and the same "nothing changed" answer (the held array itself).
// M2: one live row at the end of 20,000 held rows: the result is right and its untouched rows are the held objects.
// M3: older rows prepended (a history piece): the newer held rows are the held objects.
import { describe, it, expect } from 'vitest'
import { initialState, __mergeRowsForTests } from './reducer'
import { keyOf } from './types'

function rng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 } }
const T0 = 1764599400   // a 5m bucket start (09:30 ET, 2025-12-01)
const SRC = ['local', 'tick', 'push', 'final', 'rest']
const bar = (t, r, src) => { const o = 10 + Math.floor(r() * 50) / 10; return Object.freeze({ t, o, h: o + 1, l: o - 1, c: o + 0.5, v: Math.floor(r() * 1000), rev: r() < 0.5 ? null : Math.floor(r() * 5), fin: false, src }) }

function stateOf(r, n, tf = '5') {
  const step = Number(tf) * 60
  const bars = []
  let t = T0
  for (let i = 0; i < n; i++) { t += step * (1 + (r() < 0.1 ? Math.floor(r() * 4) : 0)); bars.push(bar(t, r, SRC[Math.floor(r() * SRC.length)])) }
  const base = initialState(keyOf({ sym: 'TEST', tf, session: 'rth' }))
  // some cases hold a sealed span (the server's region): a non-server row may not add a bucket inside it
  const spans = bars.length > 4 && r() < 0.5 ? Object.freeze([Object.freeze([bars[1].t, bars[Math.floor(bars.length / 2)].t + step])]) : base.sealedSpans
  return { state: { ...base, bars: Object.freeze(bars), sealedSpans: spans }, step, last: t }
}

function incoming(r, st) {
  const { state, step, last } = st
  const held = state.bars
  const rows = []
  const kind = Math.floor(r() * 5)
  const n = 1 + Math.floor(r() * 6)
  const at = held.length ? held[Math.floor(r() * held.length)].t : T0
  let t = kind === 0 ? last + step            // new rows after the newest
    : kind === 1 ? last                       // the newest row again, then after it
      : kind === 2 ? T0 - step * 10           // older than everything
        : at - step                           // somewhere inside
  for (let i = 0; i < n; i++) {
    const same = held.find((h) => h.t === t)
    const src = SRC[Math.floor(r() * SRC.length)]
    const row = same && r() < 0.4 ? { ...same, src } : { ...bar(t, r, src) }
    if (r() < 0.2) row._sealed = true
    rows.push(row)
    t += step * (1 + Math.floor(r() * 2))
  }
  let span = null
  const sk = r()
  if (sk < 0.35) { const a = held.length ? held[Math.floor(r() * held.length)].t : T0; span = [a - step * Math.floor(r() * 3), a + step * Math.floor(r() * 8)] }
  else if (sk < 0.4) span = [-Infinity, last]
  else if (sk < 0.45) span = [T0, NaN]
  if (r() < 0.08) return { rows: [], span: span || [T0, last] }
  return { rows, span }
}

describe('barStore merge: the walk covers only the rows an answer can touch', () => {
  it('M1 the skipping merge equals the walk over every held row (rows, row objects, the unchanged answer)', () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const r = rng(seed * 7919)
      const st = stateOf(r, Math.floor(r() * 40), r() < 0.2 ? '60' : '5')
      const { rows, span } = incoming(r, st)
      const slow = __mergeRowsForTests(st.state, rows, span, false)
      const fast = __mergeRowsForTests(st.state, rows, span, true)
      if ((slow === st.state.bars) !== (fast === st.state.bars)) throw new Error(`[seed ${seed}] unchanged answer differs`)
      if (slow.length !== fast.length) throw new Error(`[seed ${seed}] ${slow.length} rows vs ${fast.length}`)
      for (let i = 0; i < slow.length; i++) {
        const a = slow[i], b = fast[i]
        if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`[seed ${seed}] row ${i} differs: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`)
        if (st.state.bars.includes(a) !== st.state.bars.includes(b)) throw new Error(`[seed ${seed}] row ${i}: one is the held object, the other a copy`)
      }
    }
  })

  it('M2 one live row after 20,000 held rows: placed last, every other row the held object', () => {
    const r = rng(42)
    const st = stateOf(r, 20000)
    const live = { ...bar(st.last + st.step, r, 'push') }
    const out = __mergeRowsForTests(st.state, [live])
    expect(out.length).toBe(20001)
    expect(out[20000].t).toBe(live.t)
    expect(out[0]).toBe(st.state.bars[0])
    expect(out[19999]).toBe(st.state.bars[19999])
    expect(JSON.stringify(out)).toBe(JSON.stringify(__mergeRowsForTests(st.state, [live], null, false)))
  })

  it('M3 older rows in front of the held rows: the held rows are kept as the same objects, in order', () => {
    const r = rng(7)
    const st = stateOf(r, 500)
    const older = [0, 1, 2].map((k) => ({ ...bar(T0 - st.step * (10 - k), r, 'rest') }))
    const out = __mergeRowsForTests(st.state, older)
    expect(out.length).toBe(503)
    expect(out.slice(0, 3).map((b) => b.t)).toEqual(older.map((b) => b.t))
    for (let i = 0; i < 500; i++) expect(out[i + 3]).toBe(st.state.bars[i])
  })
})
