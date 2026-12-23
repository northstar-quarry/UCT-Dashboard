// app/src/components/chart/engine/__tests__/collectionCapCount.test.js
//
// ⭐⭐ A LIST'S CAP COUNTS ITS LIVE OBJECTS, AND THE COUNT IS MADE ONLY WHERE THE ANSWER CAN BE YES.
//
// ⚰️ `trend-targets-algoalpha` puts two fills a bar in a list it never empties: every push counted the whole list again,
// 3 of the 3.6 seconds its ten drawings took over 8,509 daily bars. The stop must still come on the very bar it did.
import { describe, expect, it, vi } from 'vitest'
import { evaluateObjects, OBJECT_STATUS } from '../objectRuntime'

const G = (node) => ({ v: 'graph', node })
const program = (cap, front) => ({ programVersion: 1, regs: [], colls: [{ id: 'c', family: 'line', cap }], ops: [
  { k: 'create', family: 'line', site: 'a', into: null, when: G(0), props: { y1: { v: 'bar' } } },
  { k: 'push', coll: 'c', value: { r: 'site', id: 'a' }, when: G(0), ...(front ? { front: true } : {}) },
  { k: 'delete', target: { r: 'coll', id: 'c', index: G(2) }, when: G(1) },
  { k: 'create', family: 'line', site: 'b', into: null, when: G(3), props: {} },
  { k: 'collset', coll: 'c', index: G(2), value: { r: 'site', id: 'b' }, when: G(3) },
  { k: 'collremove', coll: 'c', index: G(2), when: G(4) },
] })
const run = (prog, cols, bars) => evaluateObjects(prog, { barCount: bars, readNode: (n, b) => cols[n][b], readTime: (b) => 1_700_000_000 + b * 86400 })

/** The bar the cap stops the run on, counted in full before every push (null: never). */
function stopBar(cap, front, cols, bars) {
  const list = []
  const alive = new Set()
  let next = 0
  for (let b = 0; b < bars; b++) {
    const at = cols[2][b]
    if (cols[0][b]) {
      const id = next++
      alive.add(id)
      if (list.length >= cap && list.filter((x) => alive.has(x)).length >= cap) return b
      if (front) list.unshift(id); else list.push(id)
    }
    if (cols[1][b] && at < list.length) alive.delete(list[at])
    if (cols[3][b]) { const id = next++; alive.add(id); if (at < list.length) list[at] = id }
    if (cols[4][b] && at < list.length) list.splice(at, 1)
  }
  return null
}

describe('a list\'s cap', () => {
  it('⭐ stops the run on the bar a full count would, whatever was pushed, deleted, replaced or removed', () => {
    let seed = 7
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const seen = { stopped: 0, late: 0, never: 0 }
    for (let k = 0; k < 1200; k++) {
      const cap = 2 + Math.floor(rnd() * 5)
      const bars = 90
      const front = rnd() < 0.5
      const p = [0.25 + rnd() * 0.6, 0.5 + rnd() * 0.5, 0, rnd() * 0.2, rnd() < 0.5 ? rnd() * 0.1 : 0.2 + rnd() * 0.4]
      const near = rnd() < 0.5 ? 1 : cap + 3        // which slot a delete takes: the newest at the front, or any
      const cols = [0, 1, 2, 3, 4].map((n) => Array.from({ length: bars }, () => (n === 2 ? Math.floor(rnd() * near) : rnd() < p[n] ? 1 : 0)))
      const want = stopBar(cap, front, cols, bars)
      const got = run(program(cap, front), cols, bars)
      expect(got.status, `case ${k}`).toBe(want === null ? OBJECT_STATUS.OK : OBJECT_STATUS.LIMIT_EXCEEDED)
      if (want !== null) expect(got.reason, `case ${k}`).toBe(`collection c exceeded its cap of ${cap} (bar ${want})`)
      if (want === null) seen.never += 1; else if (want > 3 * cap) seen.late += 1; else seen.stopped += 1
    }
    // the cases cover all three: a stop at once, one long after the list passed the cap's length, and none
    expect(Math.min(seen.stopped, seen.late, seen.never), JSON.stringify(seen)).toBeGreaterThan(20)
  })

  it('⭐ a list that fell under the cap and filled again with live objects still stops: a full count would', () => {
    //  bars 0-3: pushed and deleted (cap 3: the fourth push finds three dead, room for two more);
    //  bars 4-7: the dead ones removed; bars 8-10: three live; bar 11: a fourth live object, over the cap
    const at = (list, bars = 14) => Array.from({ length: bars }, (_, b) => (list.includes(b) ? 1 : 0))
    const cols = [at([0, 1, 2, 3, 8, 9, 10, 11, 12, 13]), at([0, 1, 2, 3]), new Array(14).fill(0), at([]), at([4, 5, 6, 7])]
    expect(stopBar(3, true, cols, 14)).toBe(11)
    expect(run(program(3, true), cols, 14).reason).toBe('collection c exceeded its cap of 3 (bar 11)')
  })

  it('⭐ a list that is never emptied and holds only dead objects is not counted again on every push', () => {
    const bars = 4000
    const cols = [new Array(bars).fill(1), new Array(bars).fill(1), new Array(bars).fill(0), new Array(bars).fill(0), new Array(bars).fill(0)]
    const has = vi.spyOn(Map.prototype, 'has')
    let asked
    try {
      expect(run(program(500, true), cols, bars).status).toBe(OBJECT_STATUS.OK)
      asked = has.mock.calls.length
    } finally { has.mockRestore() }
    expect(asked / bars).toBeLessThan(60)      // a count on every push asks about 2,000 a bar here
  })
})
