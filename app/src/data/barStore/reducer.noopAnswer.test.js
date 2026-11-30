// ⚡ (2026-11-30, the flip-preparer diag of run 46489481635) AN ANSWER THAT CHANGES NO ROWS KEEPS THE ROWS' IDENTITY.
// A neighbour row is prepared (its derived caches keyed on its `bars` array), then at the flip a network answer lands
// (a since= tail, the urgent next-row warm, keepTailCurrent) that carries the very rows the store holds: it built a new
// frozen array of equal rows, so every derived cache missed (~6 ms a flip).
//   N1 a since= delta carrying the held newest rows unchanged: the same `bars` array, baseRev unchanged
//   N2 a full answer carrying every held row unchanged: the same `bars` array, baseRev unchanged
//   N3 non-vacuity: a delta that DOES change a row gives a new array and a baseRev bump
import { describe, it, expect } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const DAY = '2026-11-24'
const NOW = etUnix(DAY, 13 * 60 + 5) * 1000 + 20_000
const key = keyOf({ sym: 'NOP', tf: '1' })
const last = etUnix(DAY, 13 * 60 + 4)
const ctx = { nowMs: NOW }
const rows = () => {
  const out = []
  for (let m = 9 * 60 + 30; m < 13 * 60 + 5; m++) out.push({ t: etUnix(DAY, m), o: 10, h: 10.5, l: 9.8, c: 10 + (m % 7) / 100, v: 9 + (m % 5) })
  return out
}
const contract = { complete_through: last + 60, verified_through: last + 60 }
const full = (s, bars) => reduce(s, { type: 'rest-full', key, payload: { bars, ...contract } }, ctx)
const delta = (s, bars) => reduce(s, { type: 'rest-delta', key, since: bars[0].t, payload: { bars, ...contract } }, ctx)

describe('an answer that changes no rows keeps the rows identity', () => {
  it('N1 a since= delta carrying the newest rows unchanged', () => {
    const s0 = full(initialState(key, ctx), rows())
    const s1 = delta(s0, rows().slice(-5))
    expect(s1.bars, 'the same rows array').toBe(s0.bars)
    expect(s1.baseRev).toBe(s0.baseRev)
  })

  it('N2 a full answer carrying every row unchanged', () => {
    const s0 = full(initialState(key, ctx), rows())
    const s1 = full(s0, rows())
    expect(s1.bars).toBe(s0.bars)
    expect(s1.baseRev).toBe(s0.baseRev)
  })

  it('N3 non-vacuity: a delta that adds a row is a new array and a base change', () => {
    const s0 = full(initialState(key, ctx), rows())
    const next = { t: last + 60, o: 10, h: 10.5, l: 9.8, c: 10.2, v: 3 }
    const s1 = reduce(s0, { type: 'rest-delta', key, since: last, payload: { bars: [rows().at(-1), next], complete_through: last + 120, verified_through: last + 120 } }, ctx)
    expect(s1.bars).not.toBe(s0.bars)
    expect(s1.bars.at(-1).t).toBe(next.t)
    expect(s1.baseRev).toBe(s0.baseRev + 1)
  })
})
