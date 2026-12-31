// ROWS WHOSE SILENCE MEANS SOMETHING (2026-12-10, review of #4626): a chart may say "it did not trade then" only from rows the
// server answered on this page with nothing missing, late or failed. Synthetic entries.
import { describe, it, expect } from 'vitest'
import { createPrefetch, DAYS_ASK_AGAIN_MS } from './prefetch'
import { keyOf, STATUS } from './types'

const BARS = [{ t: '2016-05-11' }, { t: '2025-02-13' }]
const rowsOf = (entry, net = {}, store = {}) => {
  const key = keyOf({ sym: 'GAP', tf: 'D' })
  const pf = createPrefetch({
    store: { peek: (k) => (k === key ? entry : null), network: { filling: () => false, ...net }, deepPending: () => false, deepUnavailable: () => false, ...store },
    tickerMeta: () => {}, extended: () => false,
  })
  return pf.settledRows('GAP', 'D')
}
const ok = { restSeen: true, status: STATUS.CURRENT, bars: BARS, error: null, needsFull: false, pendingHistoryRev: null, localHoleFrom: null, liveGapFrom: null }

// (2026-12-30) the date note's days: LWACU 60m at 6/23/2023, no daily chart on the page
describe('askDays', () => {
  const make = ({ entry = null, answer = ok, fail = false } = {}) => {
    const key = keyOf({ sym: 'GAP', tf: 'D' }), asks = [], primes = []
    let held = entry, t = 1000, due = true
    const pf = createPrefetch({
      store: { peek: (k) => (k === key ? held : null), network: { filling: () => false }, deepPending: () => due, deepUnavailable: () => false,
        registry: { acquire: () => {}, release: () => {} }, persist: { hydrate: async () => null },
        ensure: async (k, o) => { asks.push([k, o.priority]); if (fail) throw new Error('offline'); held = answer; return held },
        deepPrime: async (k, o) => { primes.push([k, o.priority]) }, deepJoined: async () => { due = false; return true } },
      tickerMeta: () => {}, extended: () => false, steady: () => t,
    })
    return { pf, asks, primes, key, tick: (ms) => { t += ms }, joined: () => { due = false } }
  }
  it('asks the days and their history once, in the shared lane\'s places, and they are settled then', async () => {
    const m = make()
    expect(m.pf.settledRows('GAP', 'D'), 'NON-VACUITY').toBe(null)
    await m.pf.askDays('GAP')
    expect(m.asks).toEqual([[m.key, 'grid']])
    expect(m.primes).toEqual([[m.key, 'grid']])
    expect(m.pf.settledRows('GAP', 'D')).toBe(BARS)
  })
  it('ten dates in a row for one ticker: one fetch, one that failed or proved nothing too; again only later', async () => {
    for (const o of [{ fail: true }, { answer: { ...ok, status: STATUS.UPDATING } }]) {
      const m = make(o)
      for (let i = 0; i < 10; i++) { const p = m.pf.askDays('GAP'); if (i % 2) await p; m.tick(500) }
      expect(m.asks.length).toBe(1)
      m.tick(DAYS_ASK_AGAIN_MS)
      await m.pf.askDays('GAP')
      expect(m.asks.length, 'CONTROL a minute later').toBe(2)
    }
  })
  it('days held and settled: nothing is asked', async () => {
    const m = make({ entry: ok }); m.joined()
    await m.pf.askDays('GAP')
    expect(m.asks).toEqual([])
  })
})

describe('settledRows', () => {
  it('CONTROL an answered, current entry: its rows', () => {
    expect(rowsOf(ok)).toBe(BARS)
    expect(rowsOf({ ...ok, status: STATUS.CONTEXT })).toBe(BARS)
  })
  it('nothing held, a saved copy, a failed read, a tail behind, a hole, a re-read owed: null', () => {
    const not = {
      'nothing held': null, 'a saved copy': { ...ok, restSeen: false }, 'a failed read': { ...ok, error: { status: 500 } }, behind: { ...ok, status: STATUS.UPDATING },
      provisional: { ...ok, status: STATUS.PROVISIONAL }, 'a local hole': { ...ok, localHoleFrom: 1 }, 'a live gap': { ...ok, liveGapFrom: 1 },
      'a full read owed': { ...ok, needsFull: true }, 'a correction coming': { ...ok, pendingHistoryRev: 3 },
    }
    for (const [why, e] of Object.entries(not)) expect(rowsOf(e), why).toBe(null)
  })
  it('a window still filling, a deep history due or failed: null', () => {
    expect(rowsOf(ok, { filling: () => true })).toBe(null)
    expect(rowsOf(ok, {}, { deepPending: () => true })).toBe(null)
    expect(rowsOf(ok, {}, { deepUnavailable: () => true })).toBe(null)
  })
  // ⛔ (2026-12-28) a window from the lake or from held rows carries no word of the server on its tail: judged by today's clock it read
  // UPDATING for good, and the chart never said that the symbol did not trade at the date
  it('a window at a past date: its rows, whatever the clock says of its last one; never while something is missing', () => {
    const to = Date.UTC(2015, 8, 11, 12) / 1000
    const at = (entry, w = { to }, net = {}, o = { pastWindow: true }) => {
      const key = keyOf({ sym: 'GAP', tf: '1', window: w })
      const pf = createPrefetch({ store: { peek: (k) => (k === key ? entry : null), network: { filling: () => false, ...net }, deepPending: () => false, deepUnavailable: () => false },
        tickerMeta: () => {}, extended: () => false })
      return pf.settledRows('GAP', '1', { showExtended: false, viewWindow: w, ...o })
    }
    const old = { ...ok, status: STATUS.UPDATING, bars: [{ t: 1186686000 }] }
    expect(at(old), 'the lake, or held rows').toBe(old.bars)
    expect(at(old, { to }, {}, {}), 'a caller that did not ask for it: judged as everywhere else').toBe(null)
    expect(at({ ...old, status: STATUS.CURRENT }, { to }, {}, {}), 'CONTROL').toBe(old.bars)
    const today = { to: Math.floor(Date.now() / 1000) }
    expect(at(old, today), 'a window that ends today: the clock decides').toBe(null)
    expect(at({ ...old, status: STATUS.CURRENT }, today), 'CONTROL').toBe(old.bars)
    const not = { 'not answered': { ...old, restSeen: false }, 'a failed read': { ...old, error: { status: 500 } }, 'a full read owed': { ...old, needsFull: true },
      'a correction coming': { ...old, pendingHistoryRev: 3 }, 'a hole': { ...old, localHoleFrom: 1 }, 'painted without a closed bar': { ...old, awaitingClosed: 5 }, 'rows the answer lacked': { ...old, keptFrom: 5 } }
    for (const [why, e] of Object.entries(not)) expect(at(e), why).toBe(null)
    expect(at(old, { to }, { filling: () => true }), 'still filling').toBe(null)
  })
})
