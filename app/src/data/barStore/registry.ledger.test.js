// ⭐ (2026-12-11, the heap measurement) THE REGISTRY'S BARS BY WHAT HOLDS THEM (registry.ledger, read by the page budget's
// ledger window.__uctBarBudget()). Synthetic symbols and prices only. The store's rows were 214 MB live against a registry
// share of ~96 MB: the bars no budget may drop (a chart, a pin) were invisible in the ledger, which counted only a total.
//   L1 every entry is counted once, in the first class it is in, and the classes add up to the registry's total
//   L2 a subscriber that is only a hidden layer's is `hidden`; with no `seen` reader every subscriber is `shown`
//   L3 the caller's own named holds ('keep', 'live') are theirs; any other name, or none, is `pinned`
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const NOW = etUnix('2026-11-10', 612) * 1000
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

const T0 = etUnix('2026-11-10', 570)
const rows = (n) => Array.from({ length: n }, (_, i) => ({ t: T0 + 300 * i, o: 10, h: 11, l: 9, c: 10, v: 1 }))
const full = (bars) => ({ type: 'rest-full', payload: { bars } })
const K = (sym) => keyOf({ sym, tf: '5' })

/** One entry per class, each with its own row count (10 + its place): A shown, B hidden, C handoff, D keep, E pinned,
 *  F recent, G dwell, H idle, I live. */
function board() {
  const reg = createRegistry({ ctx: () => ({ nowMs: NOW }), idle: () => {}, setTimer: () => 0, clearTimer: () => {} })
  const n = { A: 10, B: 11, C: 12, D: 13, E: 14, F: 15, G: 16, H: 17, I: 18 }
  for (const [sym, c] of Object.entries(n)) reg.dispatch(K(sym), full(rows(c)))
  reg.subscribe(K('A'), () => {})
  reg.subscribe(K('B'), () => {})
  reg.holdUntilShown(K('C'))
  reg.acquire(K('D'))
  reg.acquire(K('E'))
  reg.acquire(K('I'))
  const offF = reg.subscribe(K('F'), () => {})
  offF()
  reg.setDwell(K('G'), true)
  // (each entry's own depth: a row in the bucket still forming is its developing bar, not a held bar)
  const depth = {}
  for (const sym of Object.keys(n)) depth[sym] = reg.peek(K(sym)).depth
  expect(new Set(Object.values(depth)).size, 'the fixture tells the classes apart').toBe(9)
  return { reg, n: depth }
}
const seen = (key) => key !== K('B')
const holds = (key) => (key === K('D') ? 'keep' : key === K('I') ? 'live' : key === K('E') ? 'nonsense' : null)

describe('the registry ledger', () => {
  it('L1 each entry once, in its first class, adding up to the total', () => {
    const { reg, n } = board()
    const got = reg.ledger({ seen, holds })
    expect(got).toEqual({ shown: n.A, hidden: n.B, handoff: n.C, keep: n.D, live: n.I, pinned: n.E, recent: n.F, dwell: n.G, idle: n.H })
    const sum = Object.values(got).reduce((a, b) => a + b, 0)
    expect(sum).toBe(reg.stats().bars)
    // the bars no budget may drop, as stats() counts them
    expect(got.shown + got.hidden + got.handoff + got.keep + got.live + got.pinned).toBe(reg.stats().held)
  })

  it('L2 + L3 with no readers: every subscriber shown, every pin pinned', () => {
    const { reg, n } = board()
    const got = reg.ledger()
    expect(got.shown).toBe(n.A + n.B)
    expect(got.hidden).toBe(0)
    expect(got.pinned).toBe(n.D + n.E + n.I)
    expect(got.handoff).toBe(n.C)
  })
})
